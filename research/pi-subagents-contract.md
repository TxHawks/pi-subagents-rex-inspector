# pi-subagents contract: dependency shape, lifecycle signals, opening paths

Research for [#5](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/5).
The sources are pi-subagents **0.90.0** (installed at `main/.pi/npm/node_modules/pi-subagents`, shortened to `PS/` below) and Pi **1.8.0** (`…/releases/1.8.0/node_modules/@earendil-works/pi-coding-agent`, shortened to `PI/`).
Every claim cites a file and line, or a doc and section. The pi-subagents bundle that actually runs (`PS/bundle/*.js`) was checked against the `PS/src/*.js` files cited here. For example, `PS/bundle/chunk-WHHRG32M.js:659-716` matches `PS/src/inspectors/plugins.js` line for line, and `PS/bundle/chunk-62OCY2S4.js` matches `PS/src/api/inspectors.js`.

## Short answer

- **Dependency:** don't declare pi-subagents as a runtime dependency or a `peerDependency`. Register over the event bus by emitting `pi-subagents:inspector-register:v1` from `session_start`. If we want the types instead of copying them, import them with `import type … from "pi-subagents/inspectors"` and add pi-subagents as a `devDependency`. pi-subagents' docs prescribe this setup. `registerInspector` only emits that same event, so importing it brings no "same instance" benefit and adds a module-resolution failure mode.
- **Runner and version:** the plugin doesn't need to find `inspector-runner.mjs`. pi-subagents passes the absolute runner path and a Node executable in `launch.executable` and `launch.argv` on every `open`. Nothing in the contract reports pi-subagents' version. Registration itself works as the capability probe.
- **Missing, late or old pi-subagents:** in all three cases `request.result` stays `undefined`. The cases are: pi-subagents is not installed, is older than 0.72.0, is in a child or runner process, or its factory threw. Load order doesn't matter as long as we emit in `session_start`, because pi-subagents attaches its listener in its factory and every factory runs before `session_start`.
- **Lifecycle:** Pi emits `session_shutdown` (with reason `quit|reload|new|resume|fork`) and then, if the runtime is being replaced, `session_start` (with reason `startup|reload|new|resume|fork`). `/reload` keeps the same event bus. `/new`, `/resume` and `/fork` build a new one. Each pi-subagents runtime clears its inspector registry on shutdown, so the plugin must re-register on every `session_start`.
- **`subagent:async-complete`:** it is process-local, fires once per run, and fires only in the session that owns delivery of the result, after the completion notice has been accepted. It doesn't fire for runs owned by another process or session. It can fire in a *successor* session after `/new` or `/resume`. It describes whole runs, not single children. Use the run's `status.json` (`state`, and `steps[i].status` for children) as the authoritative completion signal.
- **Opening paths:** Fleet Enter/H and `subagent({action:"inspector.open"})` both call `handleInspectorAction("inspector.open", …)`. That function takes a cross-process directory lease per run and child, then calls `open` on the first plugin whose `available()` is true, in the order Herdr, Ghostty, tmux, then registered plugins in registration order. A failure is not retried with the next plugin. Fleet always passes `focus: true`. The tool passes whatever `options.focus` the caller set (true, false or undefined).
- **When Rex loses to a built-in:** whenever Pi's process environment has `HERDR_ENV=1` with a non-empty `HERDR_PANE_ID` (Herdr wins), or `TMUX` set (tmux wins), or on macOS `TERM_PROGRAM=ghostty` together with `__CFBundleIdentifier=com.mitchellh.ghostty` (Ghostty wins). Inside a plain Rex block, `TERM_PROGRAM=rex`, so Ghostty can't win there.

---

## 1. Dependency shape

### 1.1 What pi-subagents publishes

- `PS/package.json:82-85` exports `./inspectors` with `types: ./src/api/inspectors.d.ts` and `default: ./bundle/inspectors.js`.
- `PS/src/api/inspectors.d.ts:3-20` exports the types `InspectorContext`, `InspectorLaunch`, `InspectorParams`, `InspectorPlugin`, `InspectorTarget`, `InspectorRegistration` and `InspectorRegistrationRequest`, the constant `INSPECTOR_REGISTER_EVENT = "pi-subagents:inspector-register:v1"`, and `registerInspector(pi: Pick<ExtensionAPI,"events">, plugin)`.
- `registerInspector` does only this (`PS/src/api/inspectors.js:3-11`): it builds `{ version: 1, plugin }`, calls `pi.events.emit(INSPECTOR_REGISTER_EVENT, request)`, throws `"pi-subagents is not installed, not ready, or does not support inspector registration."` if `request.result` is unset, throws `request.result.error` if `ok` is false, and otherwise returns the registration. Its doc comment reads: "Register with the installed owner, even when each extension has its own module root."
- The registry doesn't live in that module. It lives in the pi-subagents extension's own module (`PS/src/inspectors/plugins.js:7`, `const registries = new WeakMap()`, keyed by `pi.events`). So a second copy of `pi-subagents/inspectors` loaded by our package would still talk to the user's pi-subagents through the shared bus. Module instance identity doesn't matter.
- The docs state the intended setup (`PS/docs/extension-api.md` § "Register an external inspector", lines 562-568): "When pi-subagents is a resolvable dependency, `registerInspector(pi, plugin)` emits the same request … Independently installed extensions can use the event directly; type-only imports need only a development dependency and create no runtime module dependency."

### 1.2 How Pi installs and resolves packages

- npm packages install into one shared project per scope: `~/.pi/agent/npm` (user) or `<cwd>/.pi/npm` (project, after trust), each with a generated `package.json` named `pi-extensions` (`PI/dist/core/package-manager.js:1877-1888, 1898-1907, 1937-1946`). The user's layout matches: `main/.pi/npm/package.json` lists only `pi-subagents ^0.90.0`, and `~/.pi/agent/npm/package.json` lists `pi-claude-bridge` and `pi-vimmode`. Project settings declare `npm:pi-subagents` (`main/.pi/settings.json`). User settings don't.
- Git packages are cloned to `~/.pi/agent/git/<host>/<path>` (or `.pi/git/…`), and each gets its own `npm install --omit=dev --legacy-peer-deps` (`package-manager.js:1624-1640, 1694-1720, 1963-1983`). Local paths load in place, with no install (`PI/docs/packages.md:44, 112`).
- Peer dependencies are never installed for managed packages: npm runs with `--legacy-peer-deps`, bun with `--omit=peer`, and pnpm with `auto-install-peers=false` (`package-manager.js:1646-1669`; `PI/docs/packages.md:112`). **Declaring `pi-subagents` as a `peerDependency` therefore installs nothing and checks nothing.** It would be documentation only.
- `PI/docs/packages.md:114`: "Other Pi packages used as dependencies must be included in the published tarball and referenced through their `node_modules` resource paths." `:116`: "Installed packages load with separate module roots. Do not rely on two packages sharing one dependency instance or one package resolving another package's undeclared dependency."
- The loader imports each extension with a fresh `jiti` instance (`moduleCache: false`) and aliases or virtual modules only for Pi's own packages (`PI/dist/core/extensions/loader.js:491-517`, and the aliases at `:37-89`). `pi-subagents` is resolved with plain Node resolution from our file's location.

### 1.3 Consequences of each option

| Option | Runtime effect |
|---|---|
| No declaration; event bus only (+ `devDependency` for types) | No runtime resolution. Works with any install scope or source. Recommended by `extension-api.md:566-568`. |
| `peerDependency` | Nothing is installed (peers are suppressed). A runtime `import` resolves only when our package and pi-subagents happen to be siblings in the same scope's `node_modules`. That holds for the user's project scope today, but not for user versus project scope, git or local installs. `packages.md:116` says not to rely on it. An unresolved top-level import makes our whole extension fail to load (`loader.js:555-571` returns `Failed to load extension: …`). |
| Regular `dependency` | `npm install --prefix <scope>` adds a second pi-subagents copy to the scope's `node_modules`, which can collide with or pin the user's own `npm:pi-subagents` in that scope. The copy isn't loaded as an extension, since only declared packages load. The only thing we'd gain is the 9-line `registerInspector`. |

- **Type-only import, verified:** in a scratch project, `import type { InspectorPlugin, InspectorRegistrationRequest, InspectorContext } from "pi-subagents/inspectors"` compiled under this repo's `tsconfig` settings with TypeScript 5.9.3. With `--preserveSymlinks`, which mimics a real `devDependency` install where the Pi peer packages resolve next to it, the types were enforced: a `version: 2` request and a plugin whose `open` returned `42` both failed. **Caveat:** if the `@earendil-works/*` types are not resolvable from pi-subagents' real path, `skipLibCheck: true` silently turns `AgentToolResult<Details>` into `any`. The devDependency setup must therefore include the Pi peer packages too (this repo already lists them as `peerDependencies` and imports their types).
- `import type` is erased under `verbatimModuleSyntax` and creates no runtime import.

### 1.4 Finding the runner and the version

- On every `open`, `launch` is built by `launchFor` (`PS/src/inspectors/actions.js:106-123`):
  - `argv[0]` is the absolute `inspector-runner.mjs` path, resolved from pi-subagents' own module URL. The bundled build resolves it at `PS/bundle/chunk-DNJ2GHSI.js:1002` to the package root.
  - `executable` is `resolveNodeExecutable()`, which returns `process.execPath` only if that file is called `node`, and otherwise plain `node` (`PS/src/shared/node-executable.js:16-20`).
  - The remaining arguments are `--async-dir`, `--run-id`, `--allow-steer`, `--allow-stop`, `--session-roots <base64>`, then `--index` and `--mission-path` when they apply.
  - The docs require plugins to "Preserve these arguments and respect `params.focus`" (`extension-api.md:574`).
  - So we no longer need the current `autoinspect.ts` heuristic, which derives the runner path from `subagent` tool `sourceInfo` and uses `process.execPath`.
- Version: the inspector contract carries no pi-subagents version, and the RPC `ping` doesn't either (`PS/src/extension/rpc.js:315-336` advertises a protocol version and capabilities only). If we ever needed the version, `path.join(path.dirname(launch.argv[0]), "package.json")` points at the installed package's manifest. The runner sits at the package root (`PS/package.json` lists `inspector-runner.mjs` at the root, and `PS/inspector-runner.mjs` exists). That last step is an inference from the layout, not a documented contract.

### 1.5 Registration outcomes

The listener (`PS/src/inspectors/plugins.js:13-82`) is installed in the pi-subagents **factory**, as one of `eventUnsubscribes` (`PS/src/extension/index.js:835-847`). The bus emits synchronously: Node's `EventEmitter.emit` runs each handler's synchronous part before returning (`PI/dist/core/event-bus.js:2-19`, and the per-extension wrapper at `PI/dist/core/extensions/loader.js:433-460`). So `request.result` is set when `emit` returns.

| Situation | `request.result` | Source |
|---|---|---|
| pi-subagents 0.90 loaded, valid plugin | `{ ok: true, registration }` | `plugins.js:50-62` |
| Name is invalid, is `herdr`/`ghostty`/`tmux`, or is already registered on this bus | `{ ok: false, error }` | `plugins.js:36-41` |
| `available`, `owns` or `open` missing, or `status`/`close` present but not functions | `{ ok: false, error }` | `plugins.js:42-49` |
| `version !== 1` (a hypothetical future pi-subagents that drops v1) | `{ ok: false, error: "Unsupported inspector registration version …" }` | `plugins.js:31-32` |
| pi-subagents not installed, or not loaded in this runtime | `undefined` (no listener) | event-bus semantics |
| pi-subagents **< 0.72.0** | `undefined`. Registration first shipped in 0.72.0 | `PS/CHANGELOG.md:857` |
| Background runner process (`PI_SUBAGENT_CHILD=1`) | `undefined`: pi-subagents' factory returns early | `PS/index.js` (top), `PS/src/extension/index.js:217-219`, `PS/src/runs/background/subagent-runner.js:92` |
| pi-subagents' factory threw, for example the "installed X but loaded Y, restart Pi" check | `undefined` | `PS/index.js:9-13` |
| pi-subagents **loads after us** | Same as loading first, **if we emit in `session_start`**. Every factory, including async ones, finishes before `session_start` | `PI/docs/extensions.md:213`; `PI/dist/core/agent-session.js:2816` (`bindExtensions` emits `session_start` after load) |
| We emit inside our factory instead | Depends on load order, which is unsupported: "Handlers run in extension load order" | `PI/docs/extensions.md:414` |

Notes:
- Versions 0.72 to 0.76 accept the registration, but they have no tmux built-in (added in 0.77.0, `CHANGELOG.md:591`) and no open/close lease (added in 0.77.0, `CHANGELOG.md:641`). Only 0.90.0 source was available, so the behaviour of older versions comes from the CHANGELOG alone.
- The docs' own example throws from `session_start` when `result` is missing (`extension-api.md:554-555`). Pi catches a throwing handler and reports it as an extension error (`PI/dist/core/extensions/runner.js:828-855`). For a package whose dependency is optional, the facts favour a quiet no-op when `result` is undefined, and a one-time warning only when `ok` is false.
- `dispose()` is idempotent and only removes the plugin. It never closes panes, and it applies even while Fleet is open, because plugins are resolved per action (`plugins.js:51-61`; `extension-api.md:588-590`).

---

## 2. Lifecycle signals

### 2.1 Pi session events (Pi 1.8.0)

Sources: `PI/docs/extensions.md` § "Lifecycle Overview" (lines 370-393), § session_before_switch (512), § session_before_fork (529), § session_shutdown (601-608), § ctx.reload (1514-1531); `PI/dist/core/agent-session-runtime.js:121-132, 146-190, 329-338`; `PI/dist/core/agent-session.js:3138-3173`.

| Trigger | Sequence | Event bus |
|---|---|---|
| Process start | (`project_trust`) → factories → `session_start{reason:"startup"}` → `resources_discover` | new |
| Quit: Ctrl+C, Ctrl+D, `/quit`, `ctx.shutdown()` | TUI stops → `session_shutdown{reason:"quit"}` → `process.exit(0)` | — |
| SIGTERM or SIGHUP (for example the Rex block is closed) | `session_shutdown{reason:"quit"}` **before** terminal teardown → exit | — |
| Terminal lost | `session_shutdown{reason:"quit"}`, with a forced exit after 5 s | — |
| `/reload` | `session_shutdown{reason:"reload"}` → old runtime invalidated (its bus subscriptions removed) → extension cache cleared, factories re-run → `session_start{reason:"reload"}` → `resources_discover{reason:"reload"}` | **same** bus (`resource-loader.js:262, 372-376`) |
| `/new` | `session_before_switch{reason:"new"}` (can cancel) → `session_shutdown{reason:"new", targetSessionFile}` → new services and resource loader → factories → `session_start{reason:"new", previousSessionFile}` | **new** bus (`agent-session-services.js:63-69` builds a new `DefaultResourceLoader`, which calls `createEventBus()` at `resource-loader.js:262`) |
| `/resume` and session switch | `session_before_switch{reason:"resume", targetSessionFile}` → `session_shutdown{reason:"resume"}` → … → `session_start{reason:"resume", previousSessionFile}` | new bus |
| `/fork` and `/clone` | `session_before_fork` → `session_shutdown{reason:"fork"}` → … → `session_start{reason:"fork"}` | new bus |
| SIGKILL or crash | nothing | — |

- Handlers for one event run one after another, each awaited, in extension load order. A throw is caught and reported, and the next handler still runs (`runner.js:828-855`). So an async `session_shutdown` handler that closes panes finishes before Pi exits or replaces the runtime. The exceptions are the 5 s cap on terminal loss (`interactive-mode.js:154, 3741-3757`) and SIGKILL.
- Quit paths and their order come from `PI/dist/modes/interactive/interactive-mode.js:3684-3727`.
- `/compact`, `/tree`, `/name` and `/model` don't replace the runtime and emit no session start or stop events (`extensions.md:395-408`).
- After `session_shutdown`, a captured `pi` or `ctx` is stale and throws (`loader.js:147-157`; `extensions.md:1471-1480`). Event-bus subscriptions made through the old `pi.events` are removed automatically on invalidation (`loader.js:147-157`).

### 2.2 pi-subagents registry across those events

- pi-subagents' `session_shutdown` handler calls `runtimeEntry.cleanup()` (`PS/src/extension/index.js:1222-1237`). That runs every entry in `eventUnsubscribes`, including the registry listener's disposer (`index.js:1050-1057`). When the last owner on a bus goes away, the disposer runs `plugins.clear()` and drops the registry (`plugins.js:69-81`).
- **After `/reload`:** the bus is the same object, but the old pi-subagents runtime has cleared the registry, and the new runtime's factory creates an empty one. We must re-register in `session_start{reason:"reload"}`.
- **After `/new`, `/resume` or `/fork`:** the bus is new, so the registry is new and empty. Same requirement.
- The docs agree: registrations "are cleared when the last owner shuts down or reloads … dispose before re-registering on session changes" (`extension-api.md:585-593`).
- Our own `dispose()` in `session_shutdown` is harmless whichever extension shuts down first: it calls `plugins.delete` on a map that may already be cleared.
- Several pi-subagents runtimes on one bus share a single registry through an owner count, and the first listener to fill `result` handles the request (`plugins.js:5-20, 28-29`). Pi identifies npm packages by name, so a project entry replaces a user entry rather than loading twice (`PI/docs/packages.md:149-151`).

### 2.3 `subagent:async-started` and `subagent:async-complete`

Both are emitted on `pi.events`, which is in-process only: "It does not reach separate Pi processes or child subagents; use the file lifecycle artifacts" (`PS/docs/observability.md:358`; `extension-api.md` § Scope).

`subagent:async-started` is emitted by the launching runtime when it launches the run:
- single runs: `PS/src/runs/background/async-execution.js:2158`
- chain and parallel runs: `PS/src/runs/background/async-execution.js:1546`
- workflow roots: `PS/src/runs/foreground/subagent-executor.js:5514`

Each payload carries `id`, `asyncDir`, `cwd`, `sessionId`, `mode`, `pid`, `completionOwnerId`, and optionally `sessionRoot`. Workflow children are announced through `subagent:child-status` instead (`observability.md:343`).

`subagent:async-complete` emitters:
1. **Result watcher** (`PS/src/runs/background/result-watcher.js:555-575`), the normal path for top-level async runs. It fires only after all of these:
   - The result passes `ownsCompletion` (`:136-141, 378`). That means the payload's `sessionId` is the current session or one of its predecessors, *and* its `completionOwnerId` matches this Pi process. The process id is stable across reloads (`PS/src/shared/completion-owner.js:8-13`). There's one fallback: `"owning-session"`, used once the recorded owner process is dead (`PS/src/runs/background/result-delivery-ownership.js:12-31`).
   - The completion notice has been handed to the notifier and accepted (`:528-531`).
   - The run hasn't already been delivered. An `alreadyDelivered` result is cleaned up without emitting (`:466-481`), and each run is deduplicated with `completionSeen` (`:553`).
   - On `session_start`, the watcher scans results that already exist (`PS/src/extension/index.js:980-983`). So the event can fire right after start for runs that finished while no session was watching.
2. **Workflow-awaited child** (`subagent-executor.js:3075-3090`): fires with `awaitedByWorkflow: true` and `triggerTurn: false`.
3. **Detached workflow reconcile** (`PS/src/runs/foreground/workflow-detach-reconcile.js:260-275`): fires for the workflow root.

Answers:
- **Runs started by another process:** no event. The bus is process-local, and ownership requires a matching `completionOwnerId`, unless that owner process is dead and the current session owns the run.
- **Runs started by another session in the same process:** yes, sometimes. `/new` or `/resume` record a succession, so the new session inherits the old session's runs (`PS/src/shared/session-succession.js:33-43`, `run-ownership.js:3-8`) unless the user chose to leave the work there (`keepSessionWork`, `session-succession.js:22-27`). The event then fires on the *new* runtime's bus, with the *old* `sessionId` in the payload. The current `autoinspect.ts` filter `payload.sessionId !== sessionId` would drop it.
- **Children:** the event is per run. Nothing equivalent exists per child index.
- **Fleet can show runs this process didn't start**, namely current-session runs from another Pi process (`CHANGELOG.md:2135`). Their completion may never reach this bus.

### 2.4 Other completion signals

- **`<asyncDir>/status.json`** is authoritative. The docs say: "Status snapshots remain authoritative for recovery and final state" (`observability.md:242`), and "Read run state from the status files under the async run directory rather than from event traffic" (`extension-api.md:684`).
  - `state` is one of `queued | running | complete | failed | partial | paused | stopped | rejected` (`PS/src/shared/types.d.ts:1921`).
  - Active means `queued` or `running`. pi-subagents treats everything except `queued`, `running` and `paused` as terminal (`PS/src/runs/background/active-run-index.js:34-39`). `paused` is "finalized" for an interrupted run, but a workflow paused on `contact_supervisor` still has a live child (`extension-api.md:685`).
  - The bundled inspector runner stops refreshing once `state` is neither `queued` nor `running`, so `paused` counts as finished there. The runner process stays alive with readline on stdin, so the pane doesn't exit on its own (`PS/src/inspectors/inspector-runner.js:75-77, 125-151`).
  - Per-child status lives in `steps[i].status`: `pending | running | complete | completed | failed | partial | paused | stopped | rejected` (`types.d.ts:2010`).
  - The plugin receives `context.target.asyncDir`, `index` and `status.state` at open time (`actions.js:83-91`).
  - Caveat from `extension-api.md:686`: `lastUpdate` is not a heartbeat, because the file is rewritten only when the activity classification changes. State transitions are what matter for linger.
- **`events.jsonl`** records `subagent.run.completed`/`stopped` and `subagent.step.completed`/`failed`/`paused`/`stopped` (`observability.md:266`).
- **`subagent:jobs-changed`** carries `{version:1}` and nothing else. It fires on start, step change, activity, finish and clear, only in sessions with a UI, and step changes arrive with a delay of up to about 5 s on macOS (`extension-api.md:153`). It's a hint to re-read `status.json`, not a completion signal. The same applies to `subagent:process-terminal` (`observability.md:268-276`).
- Rex pane state (the current code's `paneProcess(id) === "exited"`) won't help, because the runner doesn't exit when the run finishes (see above).

---

## 3. Opening paths

### 3.1 Fleet (lobby Enter/H)

- Keys: `inspect: ["return", "H"]` (`PS/src/tui/fleet.js:48`).
- `selectedInspectAction` (`fleet.js:917-934`) allows only:
  - async items whose run and child are `queued` or `running` (with `index` set for a child row);
  - live in-process workflow children whose parent workflow is still active. These open the **parent** run with no index.
  External jobs are refused.
- The action (`fleet.js:1454-1467`) calls `handleInspectorAction("inspector.open", { id, dir: asyncDir, focus: true, index? }, { state, sessionRoots, cwd: state.baseCwd, authorityPolicy?, missions?, plugins: options.inspectorPlugins?.(), env? })`. There's no `signal`. `inspectorEnv` is never set anywhere in 0.90, so `env` falls back to `process.env` (`actions.js:131`).
- `inspectorPlugins` is `() => getInspectorPlugins(pi)`, read again on every action (`PS/src/extension/index.js:318`; `PS/src/slash/slash-commands.js:593`).
- `authorityPolicy.inspectorOpen` and `disabledFeatures: ["panes"]` apply only to the tool, not to Fleet (`PS/docs/configuration.md:734`; the tool-side checks are at `subagent-executor.js:6727-6758`).

### 3.2 `subagent({ action: "inspector.open" })`

- `options.*` fields are flattened onto the params, and `focus` is a declared option ("Focus inspector.open/project.open pane.", `PS/src/extension/schemas.js:177, 266-274`).
- The executor checks the authority policy (`inspectorOpen` defaults to `auto`, `PS/src/policy/authority.js:18`) and child-safe mode. It then calls `handleInspectorAction(action, paramsWithResolvedCwd, { state, cwd: requestCwd, missions?, authorityPolicy?, plugins: getInspectorPlugins(deps.pi), signal })` (`subagent-executor.js:6727-6765`).
- So the `params` our plugin receives is the **whole flattened tool request** (`action`, `id`, `focus`, `index`, …), and `params.focus` is whatever the caller passed: `true`, `false` or `undefined`.
- The tool path doesn't check run state. `resolveTarget` only needs a status file (`actions.js:52-92`). So `inspector.open` can open an inspector for a run that has already finished, unlike Fleet.

### 3.3 What `params.focus` carries

`params.focus` is a boolean or `undefined`. Fleet always sends `true`. The tool sends the caller's `options.focus`, documented as default `false`: "Panes open in the background unless you set `focus: true`" (`PS/docs/tool-reference.md:95`). The built-in tmux plugin treats only `params.focus === true` as focus (`PS/src/inspectors/tmux/plugin.js:10`).

### 3.4 `handleInspectorAction` and the lease (`PS/src/inspectors/actions.js:124-182`)

1. Resolve the target (`runId`, `asyncDir`, `index`, a status snapshot). Build `context = { cwd, signal, env, target }`.
2. `inspector.command` returns `launch.displayCommand`. No plugin is involved.
3. `inspector.status` runs **without** the lease, on the first plugin whose `owns(context)` is true.
4. `open` and `close` take a **cross-process lease**. It's a directory lock at `<realpath(asyncDir)>/inspector-<index|root>.lock` (`:147-150`), taken with `tryLease`, which uses `mkdir` plus an `owner.json` that records pid, hostname and process start. A lock is evicted only when its owner process is provably dead, never because it's old (`PS/src/shared/file-lease.js:41-79`).
   - Waiters poll every 50 ms for up to `INSPECTOR_LEASE_WAIT_MS = 30_000` (`:15-16, 151-160`). After that they get "Another inspector open or close … is still in progress". If `signal` is aborted they get "cancelled".
   - The lease covers the whole selection loop and the selected plugin's `open` or `close`. It's released in `finally` (`:161-181`).
   - Open and close for the same run and child are therefore serialized across Fleet, tool calls and other Pi processes. Different children of the same run, and the run root, use separate locks.
5. **Open:** `for (plugin of plugins) if (await plugin.available(context)) return await plugin.open(context, launchFor(target, deps), params)`. If nothing is available, the result is "No inspector plugin is available …" (`:165-171`). `owns()` is **not** consulted on open, so a re-open goes to the first available plugin even if another plugin holds a binding.
6. **Close:** the first plugin whose `owns(context)` is true. If it has no `close`, the result is an explicit error (`:172-177`).

Implications for the plugin:
- `owns()` must be synchronous (`PS/src/inspectors/types.d.ts:44`).
- `open` should finish well within 30 s, or concurrent callers time out.
- The plugin's **own** closes (linger, session shutdown) don't go through this lease. Its internal state has to serialize them against a concurrent `open` from pi-subagents. The current `createInspector` does this with its `opening` and `closing` maps.

### 3.5 Plugin order: when Rex loses to a built-in

`getInspectorPlugins` returns `[herdr, ghostty, tmux, ...registered in insertion order]` and builds new built-ins on every call (`PS/src/inspectors/plugins.js:9-11`; `extension-api.md:578-583`). The first `available()` wins, and "A selected provider's failure is not retried through another provider." Every check reads the env of the **Pi process**: `context.env`, which is `process.env` (`actions.js:131`).

| Built-in | `available()` | Source |
|---|---|---|
| herdr | `env.HERDR_ENV === "1" && env.HERDR_PANE_ID?.trim()` (async) | `PS/src/inspectors/herdr/plugin.js:7-8` |
| ghostty | `process.platform === "darwin" && env.TERM_PROGRAM?.toLowerCase() === "ghostty" && env.__CFBundleIdentifier?.trim() === "com.mitchellh.ghostty"` | `PS/src/inspectors/ghostty/plugin.js:22-33` |
| tmux | `process.platform !== "win32" && Boolean(env.TMUX)` | `PS/src/inspectors/tmux/plugin.js:8` |

A registered Rex plugin is reached only when all three are false. Concretely:
- **Herdr inside Rex** (Pi running in a Herdr pane, with Herdr running in a Rex block): Herdr sets `HERDR_ENV`/`HERDR_PANE_ID`, so **Herdr wins**. Its `available()` doesn't check that the `herdr` binary works, so a failing Herdr open is not retried with Rex either.
- **tmux inside Rex** (Pi in a tmux pane whose client runs in a Rex block), including a Rex server that inherited `TMUX`: `TMUX` is set, so **tmux wins**, even when `REX_SESSION`/`REX_BLOCK` are also present.
- **Rex inside tmux:** whatever Pi's own env contains decides it. If `TMUX` is in the env, tmux wins.
- **Ghostty:** inside a Rex block, Rex sets `TERM_PROGRAM=rex`. This was observed in this research session's Rex pane, which also had no `__CFBundleIdentifier` and no `TMUX`. So Ghostty can't win in a plain Rex block. Ghostty would win only if Pi's env carried both Ghostty markers, for example a Pi started in Ghostty that also somehow had `REX_*` set.
- **Status and close** go to the first plugin whose `owns()` is true. Herdr's and tmux's `owns()` read their binding files under `asyncDir` (`herdr/plugin.js:9`, `tmux/plugin.js:9` → `tmux/actions.js:31-43`). Suppose a run was opened earlier through tmux and later through Rex. `inspector.close` then picks **tmux**, because built-ins come first, and the Rex pane stays open.
- No pi-subagents setting disables or reorders the built-ins in 0.90. The only switch is `disabledFeatures: ["panes"]`, which removes all `inspector.*` *tool* actions (`PS/src/shared/disabled-features.js:16-19`; `configuration.md:141`) and doesn't affect Fleet.
- Plugin names: our name must not be `herdr`, `ghostty` or `tmux`, and must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`. The name `rex-panes` used today is valid (`plugins.js:36-41`).

---

## 4. Implications for the planned package (facts only; the decisions belong to the map)

- **Register in `session_start` and dispose in `session_shutdown`**, for every reason, and treat a missing `result` as "pi-subagents not present". This matches `extension-api.md:548-559` and avoids load-order dependence. It also keeps background-runner children quiet.
- **Close on `session_shutdown`** is the only point Pi guarantees for every replacement and quit path. A replaced runtime's in-memory pane map is gone afterwards: factories re-run, and after `/reload` the module cache is cleared too (`resource-loader.js:372-376`). So `owns()` in the new runtime can't see panes left open by the old one unless they are persisted.
- **Linger trigger:** `subagent:async-complete` is incomplete: it misses runs owned by other processes and per-child completion, and it uses inherited session ids after a switch. A `status.json` check on the inspected target (`state`, and `steps[index].status` for a child inspector) covers every opening path. Pick the poll interval with `jobs-changed`'s ~5 s precedent in mind. Which signal to use is a design decision.
- **No auto-open:** `subagent:async-started` is no longer needed. The inspector opens only through `open()`, and the runner path comes from `launch`.

## 5. What could not be established

- Behaviour of pi-subagents versions other than 0.90.0. Only 0.90.0 was available, so claims about 0.72 to 0.77 come from `CHANGELOG.md`.
- Whether the Rex server or new Rex blocks strip or inherit `TMUX`, `HERDR_*` or `__CFBundleIdentifier` from the environment Rex was launched in. Only one Rex block's env was observed. Likewise, whether tmux panes started inside Rex keep a stale `REX_BLOCK`. That is tmux behaviour, not covered by these sources.
- Exactly when the notifier accepts a completion notice while the parent is busy. `result-watcher.js:528` waits for it, but the timing in `notify.js` wasn't traced.
- Whether in-process (foreground) child sessions that load ambient extensions also load pi-subagents' listener on their own bus. pi-subagents states that child runtimes use their own bus (`plugins.js:12`; `extension-api.md:585-587`), and that the runner process skips the extension (`extension/index.js:217-219`). The in-process foreground case wasn't traced.
- Whether a type-only import compiles cleanly in this repo's real dev setup. It was verified in a scratch project with symlinked packages (§1.3), not with this repo's lockfile.
