# How Pi's user and project settings reach an extension

Research for [#4](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/4). Sources are Pi 1.8.0 (`@earendil-works/pi-coding-agent`, docs and shipped `dist/`) and pi-subagents 0.90.0 (docs and shipped `src/*.js`). Paths are given relative to each package root:

- **Pi** = `@earendil-works/pi-coding-agent@1.8.0` (local copy: `~/dotfiles/master/pi/agent/install/releases/1.8.0/node_modules/@earendil-works/pi-coding-agent`)
- **pi-subagents** = `pi-subagents@0.90.0` (local copy: `main/.pi/npm/node_modules/pi-subagents`)

The empirical checks in [§6](#6-empirical-confirmation) ran Pi 1.8.0 with a throwaway `PI_CODING_AGENT_DIR` and project under `/tmp`. They did not touch any real settings file.

## Short answer

- `pi.getSettings()` returns a **deep merge** of user settings and project settings. Objects merge key by key, recursively. Arrays, scalars, and `null` from the project **replace** the user value. A project `{ "rexInspector": { "b": 2 } }` therefore keeps the user's `rexInspector.a`.
- **Untrusted projects contribute nothing.** Pi loads project settings as `{}` when the project is untrusted, so `getSettings()` returns user settings only. `ctx.isProjectTrusted()` reports the trust state. `defaultProjectTrust` is read only from user settings.
- "Project" means `<session cwd>/.pi/settings.json` **only**. Pi does not look in ancestor directories, so a Pi session started in `repo/sub/` does not see `repo/.pi/settings.json`.
- `getSettings()` reads an **in-memory snapshot**. It returns a `structuredClone` and does no disk I/O, and a call took about 0.9 µs in testing. Edits to a settings file show up only after **`/reload`** (or `ctx.reload()`), a session replacement (`/new`, `/resume`, `/fork`), or a restart. Pi has no settings-change event. Reading the snapshot on every inspector open costs almost nothing, and that is the pattern Pi's built-in `codemode` extension uses.
- **pi-subagents has no single convention, and it does not use `pi.getSettings()`.** It reads `settings.json` files from disk itself, with several project-root resolvers and two merge styles: per key, project wins outright (`project ?? user`), or a deep merge (watchdog). Trust gating varies by feature. It rejects a Rex SSH host in project settings with a hard error. Env vars override config in some places and act only as a fallback in others. Pi itself is inconsistent about env vars too.

## 1. How settings reach an extension

### 1.1 Files and loading

- User settings live at `<agentDir>/settings.json`. `agentDir` defaults to `~/.pi/agent` and is overridden by `PI_CODING_AGENT_DIR` (Pi `docs/configuration.md` §"Agent directory"). Project settings live at `.pi/settings.json` (`docs/configuration.md` §"Project `.pi` directory").
- Pi builds the paths as `join(agentDir, "settings.json")` and `join(cwd, CONFIG_DIR_NAME, "settings.json")` (Pi `dist/core/settings-manager.js:120-125`, `FileSettingsStorage`). `CONFIG_DIR_NAME` is `.pi` unless a rebranded distribution sets `piConfig.configDir` (`dist/config.js:492`). There is **no ancestor walk**: the project file comes from the runtime cwd only. §6 confirms this.
- The runtime `cwd` is the session's cwd. `main.js` creates `SettingsManager.create(cwd, agentDir, { projectTrusted })` inside `createRuntime` (Pi `dist/main.js:672`), and the same factory runs again on `/new`, `/resume`, and `/fork` (comment at `dist/main.js:739-740`; callers in `dist/core/agent-session-runtime.js:156-315`).
- Pi parses settings files with `JSON.parse` and migrates a few legacy keys (`dist/core/settings-manager.js:257-340`). It does not validate unknown keys. The published JSON schema has `"additionalProperties": true` (Pi `schemas/settings.schema.json:806`), so a `rexInspector` namespace passes editor validation. The TypeScript `Settings` type has no index signature (`dist/core/settings-schema.d.ts:240`), so extensions must cast. This repo already does that at `src/index.ts:650-652`.

### 1.2 `pi.getSettings()`

- The docs say it returns "a copy of the effective settings, with global and project settings merged and overrides applied" (Pi `docs/extensions.md` §"pi.getSettings()", line 2151; type comment in `dist/core/extensions/types.d.ts:1343-1344`).
- How the call is wired: `pi.getSettings()` checks that the extension instance is not stale, then calls `runtime.getSettings()` (`dist/core/extensions/loader.js:354-357`). `ExtensionRunner.bindCore` installs the real handler (`dist/core/extensions/runner.js:225`), which is `() => this.settingsManager.getSettings()` (`dist/core/agent-session.js:2941`). That returns `structuredClone(this.settings)` (`dist/core/settings-manager.js:342-344`).
- **It cannot be called while the extension factory runs.** Until `bindCore`, the handler is a stub that throws `"Extension runtime not initialized. Action methods cannot be called during extension loading."` (`dist/core/extensions/loader.js:111-132`). Read settings lazily, from event handlers, tools, or commands. §6 confirms this. This repo already reads lazily, with a `try/catch` fallback to defaults (`src/interop/inspector.ts:184-185`, `src/pane-transport.ts:71-72`).
- **After a reload, the old `pi` throws.** A `pi` captured before `ctx.reload()` or a session replacement throws "This extension ctx is stale…" (`loader.js` `assertActive`, lines 115-120; Pi `docs/extensions.md` §"ctx.reload()", lines 1514-1536). The factory runs again with a fresh `pi`. §6 confirms this.

## 2. Deep merge or wholesale replace?

**Deep merge for plain objects.** The merge is `deepMergeObjects` in Pi `dist/core/settings-manager.js:16-33`:

```js
function isMergeableObject(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }
// for each key in overrides: skip undefined; if both sides are plain objects recurse, else the override wins
```

`deepMergeSettings(global, project)` (`settings-manager.js:95-99`) applies it. The only special case is `defaultTools`, which has its own `+name`/`-name` logic (`settings-manager.js:78-85`). The merged result is computed in the constructor, in `reload()`, and in `setProjectTrusted()` (`settings-manager.js:220, 364, 373, 399`).

What this means for `{ "rexInspector": { … } }`:

| User | Project | `getSettings().rexInspector` |
|---|---|---|
| `{a:"u", b:"u"}` | `{b:"p", c:"p"}` | `{a:"u", b:"p", c:"p"}`: keys merge |
| `{nested:{x:1,y:1}}` | `{nested:{y:2}}` | `{nested:{x:1,y:2}}`: recursive |
| `{list:[1,2]}` | `{list:[9]}` | `{list:[9]}`: arrays replace |
| `{a:"u"}` | `{a:null}` | `{a:null}`: `null` replaces (only `undefined` is skipped, and JSON cannot express `undefined`) |
| `{…object…}` | `false` / a string | the project scalar replaces the whole namespace (types are not checked) |

The docs state the precedence ("Project settings override agent-directory settings. Resource lists are combined.", Pi `docs/settings.md` line 3) and give an object example ("Project and user objects merge before model lookup", `docs/settings.md` §Compaction, line 83). §6 confirms every row except the type-mismatch row, which follows directly from the code above.

Consequences for the design:

- A project can override one option without restating the others.
- A project can always override any user key. The only exceptions are a few settings Pi itself reads through `getGlobalSettings()`, such as `defaultProjectTrust` (`settings-manager.js:794-797`) and `httpProxy` (`dist/main.js:525`). An extension that wants a **user-only** option (for example anything that picks a host or runs a command) cannot get that from `getSettings()`, because the merged view hides which file a value came from. Pi gives extensions no `getGlobalSettings()`. `SettingsManager.getGlobalSettings()` exists (`settings-manager.js:345-347`), but `ExtensionAPI` does not expose it (`dist/core/extensions/types.d.ts:1338-1346`). User-only options need their own read of `<agentDir>/settings.json`. That is what pi-subagents does (§5.3).
- `null` cannot mean "unset" or "fall back to the user value". Treat a `null` or invalid value as "use the default", or document that it does not inherit.

## 3. Does project trust hide project settings from extensions?

**Yes, completely.** When the project is untrusted, `getSettings()` returns user settings only:

- `SettingsManager.loadFromStorage` returns `{}` for the project scope when `!projectTrusted` (Pi `dist/core/settings-manager.js:257-260`). `setProjectTrusted(false)` drops project settings and merges again (`settings-manager.js:354-366`).
- Docs: project configuration "loads after project trust is granted. The only exception is `sessionDir`" (Pi `docs/configuration.md` line 3). "Declining project trust skips those protected resources" (`docs/security.md` §"Understand project trust", lines 27-55).
- An extension can tell which case it is in through `ctx.isProjectTrusted()`. The docs say "Use this before reading project-local extension configuration that should only be honored for trusted projects" (Pi `docs/extensions.md` §"ctx.isProjectTrusted()", line 1197; `dist/core/extensions/types.d.ts:262-263`).

How trust gets decided (Pi `docs/security.md` §"How Pi chooses a trust decision"; code in `dist/core/project-trust.js` `resolveProjectTrusted` and `dist/main.js:664-701`):

1. `--approve` / `--no-approve` decides first.
2. If the cwd has no trust-requiring resources, the project counts as trusted (`main.js:668`: `?? !hasTrustRequiringResources`). Trust-requiring resources are `.pi/settings.json`, `.pi/mcp.json`, `.pi/{extensions,skills,prompts,themes}`, `.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, or `.agents/skills` in the cwd **or any ancestor** (`dist/core/trust-manager.js:150-178`; `docs/security.md` §"Resources protected by project trust"). This repo has `.agents/skills`, so every Pi session inside it goes through trust resolution.
3. Next come `project_trust` handlers in user-level or CLI extensions. The first yes/no answer wins (`docs/extensions.md` §"project_trust", line 444).
4. Then the closest saved decision in `<agentDir>/trust.json`.
5. Then **`defaultProjectTrust`**, read from **user settings only** (`settings-manager.js:794-797`, `getGlobalSettings`-backed; `docs/settings.md` line 39: "Can only be set in agent-directory settings"). With `"ask"`, interactive mode prompts. Print, JSON, and RPC modes treat `"ask"` and `"never"` as untrusted (`docs/security.md` lines 77-80; `project-trust.js` `if (!options.projectTrustContext.hasUI) return false`).

Timing: when trust must be resolved, Pi loads user-level and CLI extensions first, with project settings forced untrusted (`dist/core/resource-loader.js:365-371`). It then applies the decision and reloads settings before binding the extension runtime (`resource-loader.js:376-384`). Those preloaded extension instances are reused, not re-created (`resource-loader.js:570-597`). Because `getSettings()` cannot be called before `bindCore`, the first value an extension can read already includes the trust decision. §6 confirms this.

One more consequence: if the inspector is installed as a **project** package (in project `settings.json` `packages`), it does not load at all in an untrusted project ("Granting project trust allows Pi to load … project-local and project-package extensions", `docs/security.md` lines 47-53).

## 4. Live, on `/reload`, or on restart? Cost per call?

- **File edits do not take effect live.** `SettingsManager` holds the merged object in memory (`this.settings`). Nothing watches the files, and the docs and types expose no settings-change event (searched `docs/extensions.md`, `dist/core/extensions/types.d.ts`, `dist/core/settings-manager.js`).
- **`/reload` applies them.** `AgentSession.reload()` emits `session_shutdown`, calls `settingsManager.reload()`, reloads resources, rebuilds the extension runtime, and emits `session_start` with `reason: "reload"` (Pi `dist/core/agent-session.js:3138-3171`). `SettingsManager.reload()` reads both files again under the current trust state (`settings-manager.js:375-400`). The docs agree: "Run `/reload` after manually changing settings" (`docs/configuration.md` line 5). RPC and extension commands can trigger the same path (`dist/modes/rpc/rpc-mode.js:271-273`, `ctx.reload()`).
- **Session replacement also applies them.** `/new`, `/resume`, and `/fork` run `createRuntime`, which builds a fresh `SettingsManager` from disk (`dist/main.js:664-672`, `:739-740`).
- **Pi's own `/settings` writes** update the in-memory merge at once (`save()` merges again before persisting, `settings-manager.js:487-497`). `/settings` cannot edit extension namespaces, though. When Pi persists its own keys, it rewrites only the fields it changed (`persistScopedSettings`, `settings-manager.js:462-486`), so a `rexInspector` block survives Pi's writes.
- **Cost:** each call is a `structuredClone` of the whole merged settings object, with no I/O (`settings-manager.js:342-344`). Measured: **about 0.9 µs per call** over 10 000 calls with a small settings file (§6). Cost grows with total settings size but stays negligible next to opening a pane. Calling `getSettings()` on every inspector open is fine. It is also the first-party pattern: the built-in `codemode` extension calls `pi.getSettings().codemode?.…` in getters that run each time the tool needs the value, validates each field, and falls back to `SETTINGS_DEFAULTS` (Pi `dist/extensions/codemode/index.js:10-27`).

## 5. Conventions among Pi packages, and pi-subagents in particular

### 5.1 Pi's own guidance

- Pi docs show one convention for extension settings: read `pi.getSettings()` (§1.2). For project-local extension config files, build paths with `CONFIG_DIR_NAME` and `ctx.cwd`, not a hard-coded `.pi` (`docs/extensions.md` §"ctx.cwd", lines 1179-1195), and gate them on `ctx.isProjectTrusted()` (line 1197).
- Pi documents no naming rule for extension namespaces. The built-in extension uses a top-level key named after itself (`codemode.*`, `docs/settings.md` §Tools). pi-subagents uses `subagents.*`. This repo uses `rexPanes.*` today (`src/index.ts:650-652`).
- **Pi has no consistent env-versus-settings rule:**
  - `PI_CODING_AGENT_SESSION_DIR` and `--session-dir` override `sessionDir` (`docs/settings.md` line 69).
  - `PI_SELF_UPDATE_COMMAND` overrides `selfUpdateCommand` (`docs/settings.md` line 148).
  - For `terminal.clearOnShrink`, the setting wins and `PI_CLEAR_ON_SHRINK=1` applies only "when unset" (`docs/settings.md` line 111).

### 5.2 How pi-subagents reads `subagents.*`

- **It reads the files itself and never calls `pi.getSettings()`.** No `getSettings()` call appears in pi-subagents `src/` or `bundle/`. Readers open `<agentDir>/settings.json` and a project `settings.json` with `fs.readFileSync` + `JSON.parse`, for example `readSettingsFileStrict` and `readSubagentSettings` (pi-subagents `src/agents/agents.js:670-692, 950-…`), `src/watchdog/settings.js:300-…`, and `src/runs/shared/herdr-machine.js:156-166`. `getAgentDir()` honours `PI_CODING_AGENT_DIR`, and `getProjectConfigDir()` uses the configured dir name (`src/shared/utils.js:80-90`).
- Because it reads from disk, pi-subagents sees edits **without** `/reload`. Agent discovery caches by a fingerprint of watched settings paths, and "Settings changes invalidate cached discovery" (`docs/configuration.md` line 49; `src/agents/agents.js:2396-2411, 2460-2466, 2527-2545`). The watchdog re-reads files on every `resolveWatchdogConfig(cwd)` call (`src/watchdog/settings.js:446-480`).
- **Project-root resolution walks up, unlike Pi.** Docs: "project settings resolve from the nearest parent directory that contains `.pi` or `.agents`… Discovery stops at the user home directory". `subagents.projectRootResolution: "git-root"` anchors to the git worktree root (`docs/configuration.md` §"Project root resolution (settings)", lines 7-19). In code: `findProjectRootCandidates` / `findConfiguredProjectRoot` (`src/agents/agents.js:583-662`). Other readers resolve the root differently:
  - The watchdog takes the nearest ancestor with `.pi` or `.agents` and ignores `projectRootResolution` (`src/watchdog/settings.js:338-349`).
  - Machine settings take the nearest ancestor with `.pi/settings.json` (`src/runs/shared/herdr-machine.js:172-181`).

  So pi-subagents can read a project `settings.json` that Pi's own `getSettings()` ignores (cwd only, §1.1).
- **Merge style depends on the key:**
  - Most `subagents.*` defaults: a project value beats the user value **outright** (`projectSettings.X !== undefined ? project : user`), for example `resolveSubagentDefaultProvider` and `resolveSubagentDefaultModel` (`src/agents/agents.js:1106-1118`), and `modelScope = projectSettings.modelScope ?? userSettings.modelScope` (`agents.js:2738`).
  - Watchdog: a **deep merge** user → project → session (`src/watchdog/settings.js:353-386`).
  - `machines.<name>`: a shallow `{ ...user, ...project }` per entry (`herdr-machine.js:155-166`, comment "Project settings beat user settings, field by field").
  - `agentExcludeDirs`: user and project lists combined (`docs/configuration.md` line 49).
- **Validation is strict.** Wrong types throw errors that name the file and field, for example `Subagent settings in '<path>' have invalid 'defaultModel'; expected a non-empty string.` (`src/agents/agents.js:950-1010`; `src/watchdog/settings.js:82-130`).
- **Trust gating is partial.** Agent discovery follows the session's `ctx.isProjectTrusted()` (`src/extension/index.js:376`; `src/runs/foreground/subagent-executor.js:332-336`). An untrusted project contributes no settings or directories (`src/agents/agents.js:2433-2440`, comment "an untrusted project contributes no directories or settings at all"; `trustedDiscoveryScope`, `agents.js:2713-2721`). The watchdog reader and the machine-settings reader do not check trust: `src/watchdog/*.js` never mentions trust, and `herdr-machine.js` `readMachineSettings` reads the project file unconditionally.
- **The separate user-only config file** is `~/.pi/agent/extensions/subagent/config.json`, which holds most behavioural options. Some keys there are explicitly user-only, for example `runnerLaunchers`: "read only from this user config file. Project settings, agent files, and tool calls cannot define a launcher command" (`docs/configuration.md` lines 3, 287).

### 5.3 The "project settings may not name a Rex host" rule

- Docs: "Only user settings may name a Rex host: a `rex` entry in a project's `.pi/settings.json` fails the launch, so a cloned repo cannot choose where a task runs." `cwd` may come from either file (pi-subagents `docs/agents.md` §"Running a Pi child in a Rex pane on another Mac", lines 303-319).
- Code (`src/runs/shared/herdr-machine.js:155-170`):
  - `readMachineSettings` parses user and project `subagents.machines.<name>` separately and throws `Project settings '<path>' set a Rex SSH host in 'machines'. Move the rex entry to your user settings…` if the project entry has `rex`.
  - `userRexMachine(name)` decides Rex placement from **user settings only**.
  - Enforcing this needs the unmerged per-file view, so it cannot be built on `pi.getSettings()` (§2).

### 5.4 How pi-subagents layers env vars over config

There is no single rule. From `docs/configuration.md`:

- **Env overrides config:**
  - `PI_SUBAGENT_WAIT_TOOL_ENABLED` "to override config for one process" (line 424).
  - `PI_SUBAGENT_MAX_SPAWNS_PER_SESSION` "overrides the config for a process" (line 504).
  - `PI_SUBAGENT_MAX_SPAWNS_PER_RUN` "overrides the config when it is a positive integer" (line 514).
  - `PI_SUBAGENT_MAX_DEPTH` sits above this setting (line 595).
- **Env as fallback only:**
  - `PI_SUBAGENTS_WORKTREE_DIR` "is used when config is unset" (line 655).
  - `PI_SUBAGENT_TOOL_TIMEOUT_MS` comes last: "call value, then agent frontmatter, then this config value, then `PI_SUBAGENT_TOOL_TIMEOUT_MS`" (line 472).
- **Env-only, no config key:** `PI_SUBAGENT_CACHE_RETENTION` and `PI_SUBAGENT_FS_RETRY_MAX_TOTAL_MS` (lines 780-805), plus `PI_SUBAGENT_PI_BINARY` (line 597).
- **Env adds to settings:** `PI_SUBAGENT_EXTRA_AGENT_DIRS` adds read-only agent roots alongside settings `agentScanDirs` (`src/agents/agents.js:2239-2241`).
- **Invalid values fail.** "Invalid config or environment values fail instead of being coerced" (line 424, `waitTool`).

The common thread: env vars set **per process** (launchers, tests, child runtimes), and the most common direction is env overriding config for that process. Nothing documents a project-settings-versus-env rule, because pi-subagents mostly keeps env-sensitive options in the user-only `config.json`.

## 6. Empirical confirmation

Setup: Pi 1.8.0 (`pi --version` → `1.8.0`), `PI_CODING_AGENT_DIR=/tmp/pi-settings-probe.*/agent`, project `/tmp/…/proj/.pi/settings.json`, and a CLI extension (`-e probe.ts`) that logs from `session_start`. Runs used `pi -p --no-session …`. With no model configured, the prompt itself fails, but `session_start` fires first.

User `{"rexInspector":{"a":"user","b":"user","nested":{"x":1,"y":1},"list":[1,2]}}`, project `{"rexInspector":{"b":"project","c":"project","nested":{"y":2},"list":[9]}}`:

| Run | `isProjectTrusted()` | `getSettings().rexInspector` |
|---|---|---|
| `--approve` | true | `{"a":"user","b":"project","nested":{"x":1,"y":2},"list":[9],"c":"project"}` |
| `--no-approve` | false | user object unchanged |
| no flag, print mode, default `ask` | false | user object unchanged |
| user `defaultProjectTrust: "always"` | true | merged (as `--approve`) |
| `defaultProjectTrust: "always"` in **project** only | false | user object unchanged (ignored) |
| `--approve`, project `"a": null` | true | `{"a":null,…}`: null replaces |
| `--approve`, cwd = `proj/sub` (no `.pi` there) | true | user object unchanged: no ancestor lookup |

Other observations:

- `pi.getSettings()` called in the factory threw `Extension runtime not initialized. Action methods cannot be called during extension loading.`
- 10 000 calls: about 0.87 to 0.93 µs each.
- Reload probe (RPC mode, an extension command that rewrites user `settings.json` and then calls `ctx.reload()`):
  - `session_start(startup)` saw `b:"user-original"`.
  - After the file edit, before reload, it still saw `b:"user-original"` (**not live**).
  - `session_start(reload)` saw `b:"user-edited"`.
  - The old captured `pi` threw "This extension ctx is stale after session replacement or reload…".

## 7. What this means for `rexInspector` settings (input to the map, not a decision)

- Reading `pi.getSettings().rexInspector` lazily, as the package already does for `rexPanes`, gives user-plus-project deep merge, trust gating, and `/reload` pickup without extra work. Calling it on every inspector open is cheap.
- Options a cloned repo must not control need a separate read of `<agentDir>/settings.json`, as pi-subagents does for Rex hosts. That includes host, command, and socket choices, and anything else that picks where code runs. The merged view cannot say which file a value came from. Whether any inspector option falls in this class is a design decision for a later ticket.
- Pi offers no env precedence to copy, and pi-subagents mostly lets env override config per process. A precedence order needs an explicit decision. One candidate is env > project > user > default, with any user-only keys excluded from the project layer.
- Pi reads project settings only from the session cwd. pi-subagents may read an ancestor's `.pi/settings.json`. If the inspector also reads files itself, it should match one of the two on purpose.

## 8. Not established

- How `getSettings()` cost scales with a large real-world settings file. It was measured only on a tiny temp file, and the user's real file was deliberately not touched. The code path (one `structuredClone`) suggests it stays in the microseconds.
- Interactive-mode trust prompt behaviour was traced in source only (`project-trust.js`) and not exercised, because it needs a TTY.
- Whether Pi plans an extension-facing settings-change event or a `getGlobalSettings()` on `ExtensionAPI`. Neither exists in 1.8.0, and no roadmap source was consulted.
- Why pi-subagents' watchdog and machine-settings readers skip the trust check that its agent discovery applies. The code shows the gap, but no doc says whether it is intentional.
