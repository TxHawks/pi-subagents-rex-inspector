# Does Rex already show pi-subagents' background-run status?

Research for [#3](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/3), part of the [map](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/1).

**Verdict: partly displayed.** The gap: Rex shows status per tab, not per run. Nothing in Rex renders a count of active runs or a list of them.

Versions checked: pi-subagents 0.90.0 (`main/.pi/npm/node_modules/pi-subagents`), Pi 1.8.0 (`pi-coding-agent` and `pi-tui` under `~/dotfiles/master/pi/agent/install/releases/1.8.0/node_modules/@earendil-works/`), Rex server `1.0.0-preview.2` (API revision 31, from `rex api call server.version`), and the Rex docs as published on 2026-12-05.

Paths below are relative to those package roots. "Rex docs" means `https://www.superlogical.com/rex/docs/…`.

## 1. What pi-subagents sends, and from which process

- **Protocol.** pi-subagents reports each background run with OSC 7501, the Program Status Protocol. The `programStatus` setting defaults to `true` (pi-subagents `docs/configuration.md` §`programStatus`, l.390–408; `docs/observability.md` l.36).
- **Process.** The reporter writes with `process.stdout.write`, in-process in the extension (`src/integrations/program-status.js` l.97). The extension runs inside the **parent Pi** process, which registers the reporter in `src/extension/index.js` l.424–428. So every report reaches the parent Pi's own pane (Rex block).
  - Background children never write OSC 7501 to the terminal. The async runner is spawned with `stdio: ["ignore", <log file fd> | "ignore", …]` (`src/runs/background/async-execution.js` l.523–560), so its stdout is a log file and not the TTY.
  - Live check (read-only `program_status` call on the user's current session): every pi-subagents record had `owner: {pid: 63714, name: "node"}`, the same pid as the root `app=pi` record and the block's foreground process.
- **When it is active.** Reports go out only when all of these hold (`program-status.js` l.158):
  - `programStatus !== false`
  - the session has a UI and `mode === "tui"`
  - stdout is a TTY
  - `TERM !== "dumb"`
  - `PI_PROGRAM_STATUS !== "0"`

  Unlike Pi, it does not wait for the terminal to answer the feature query. The spec allows sending without detection (Rex docs `build/program-status` §Feature detection).
- **Records.** pi-subagents never writes the root record (no `id`). It writes:
  - one record per background run: `id=subagents/<first 12 hex chars of run id>`
  - one sibling record per background workflow child: `subagents/<workflow-run>.<key>`

  Children are siblings of the workflow record, not nested under it, so that clearing a finished workflow does not clear a running child (`program-status.js` l.17–32; `configuration.md` l.398).
- **Fields per record** (`program-status.js` l.33–95):
  - `app=pi-subagents`
  - `title` = the workflow key, `"workflow"`, or the agent names (up to 3, then `+N`)
  - `msg` = `Running` / `Running <tool>` / `Waiting for a reply` / `Finished` / `Finished with failures` / `Rejected` / `Failed` / `Paused` / `Stopped`
  - Task text is never included.
- **State mapping** (`program-status.js` l.33–48; `configuration.md` l.400–406):

  | Run state | Reported state |
  |---|---|
  | queued or running | `working` |
  | running, with a `contact_supervisor` question left unanswered after the parent's turn settled | `blocked` + `kind=question` |
  | complete | `done` |
  | failed, partial, or rejected | `error` |
  | stopped or paused | `idle` |

- **Lifecycle.**
  - Records are recomputed from the tracked jobs, including Fleet's recent history of the last 20 finished runs, on every job change and on the parent's `agent_start` / `agent_settled`. Only the differences are written (`program-status.js` l.114–155; `src/extension/index.js` l.427, 441, 1127, 1137, 1217).
  - At most 64 records, active runs first (`program-status.js` l.4, l.135–142).
  - All records are cleared on reload or session replacement, but not on quit (`program-status.js` l.175–179).
  - After Ctrl+Z, `SIGCONT` re-sends them (l.105–112, 159–161).
  - Foreground runs are not reported (`configuration.md` l.408).

## 2. Does it conflict with the parent Pi's own program status?

Mostly no, because they use different records. There are two real interactions.

- **Pi owns the root record.** Pi's `ProgramStatusReporter` writes only the root record: `app=pi`, no `id`. pi-tui's encoder has no `id` support at all ("Only the root record is supported", `pi-tui/dist/program-status.js` l.1–6, l.32–41).
  - Pi reports `working` during a turn or compaction, `blocked` for dialogs, `done` / `error` / `idle` when the turn settles (`pi-coding-agent/dist/modes/interactive/program-status-reporter.js` l.15–112; `docs/terminal-setup.md` §Program status l.250–262).
  - Pi sends reports only after the terminal answers the `OSC 7501 ; ?` query, unless `PI_PROGRAM_STATUS=1` is set (`pi-tui/dist/terminal.js` l.212–217, 484–491).
- **No overwrite.** Under the spec, each `id` is its own record, and root and child records coexist. The spec's example has a root that stays `working` while a child is `blocked`, and the terminal decides which to show (Rex docs `build/program-status` §Records and ids, §Examples "Several records"). pi-subagents never writes the root (`configuration.md` l.398). Live state confirmed this: the root was `done` (`app=pi`) while `subagents/a93f7633b341` (workflow) and `.task-1` … `.task-4` were `working` (`app=pi-subagents`).
- **Interaction 1: Pi's clear removes the run records too.** A `clear` with no `id` removes every record on the terminal (spec §States). Pi sends that when it stops the terminal (`pi-tui/dist/terminal.js` l.377–378), that is, on quit, Ctrl+Z, or opening an external editor.
  - After Ctrl+Z, pi-subagents re-sends its records.
  - After an external editor, each record comes back only the next time it changes (`configuration.md` l.408).
- **Interaction 2: record cap (found by experiment, not documented together anywhere).**
  - Rex keeps at most 64 records per terminal and evicts the least recently updated one (removal reason `evicted`, "the terminal already held 64 records": `program_status_removed` event schema from `rex api call session.describe_block`). The spec allows a cap anywhere from 64 to 256 (§Limits).
  - pi-subagents may hold up to 64 records, plus Pi's root, which makes 65.
  - In a scratch session (`wf-research-status`, now killed), I sent a root `app=pi` record and then 64 `subagents/runNN` records. `program_status` then returned 64 records and **no root**.
  - Pi re-reports the root only when its status changes, because it dedupes on `lastReport` (`program-status-reporter.js` l.94–101). The root therefore stays missing until the next change, and re-adding it evicts a run record.
  - This only happens with 64 or more tracked runs, counting the 20 finished runs kept in history, so in practice it is an edge case.

## 3. What Rex renders, and where

These are client-side (Rex.app) presentations, as documented. The server API exposes only the raw records.

- **Tabs.** Unfocused tabs show an in-progress spinner and symbols for blocked states (Rex docs `build/program-status` §In Rex). The Mac setting "Show activity in tabs" describes "working dots, progress pies, and needs-attention dots and messages on tabs when a program in them reports its status" (Rex docs `reference/mac-settings` §Program Activity). "Animate blocked tabs" bounces the icon and scrolls the message for blocked or failed tabs (same page).
- **Session picker.** Sessions with completed or blocked tasks get an indicator (`build/program-status` §In Rex; `what-is-rex`: "Rex shows it on the program's tab and in the session picker").
- **Sidebar Activity filter and "View Activity…" popup.** These list and group **tabs** by activity, either by session or by priority (blocked / failed / done / working / idle). "Include idle processes in activity" keeps tabs whose programs are idle (Rex docs `reference/mac-actions`: `client.sidebar.activity.toggle` ⌘., `client.sidebar.activity.by_priority`, `pane.view_activity`; `reference/mac-settings` §Program Activity).
- **System notifications, Dock badge, and sounds.** Configurable per state (working / blocked / error / done). The Dock badge counts **tabs** with an unseen blocked, failed, or finished program (`reference/mac-settings` §Program Activity; `reference/mac-actions` `client.setting.notifications.activity.*`).
- **Experimental "New quick switcher".** Lists "every session, block, and reporting process" from Go to Anything (`reference/mac-settings` §Experimental features). It is process-level, and the parent Pi is a single process.
- **Pane borders.** Nothing is documented.
- **Scripts and API.**
  - `program_status` returns every record (`id`, `state`, `kind`, `app`, `effective_app`, `title`, `msg`, `updated_at`, `owner`).
  - The `terminal.program_status_changed` and `terminal.program_status_removed` events stream changes (`rex api call help.all`; Rex docs `reference/events` §Terminal Events; `build/program-status` §In Rex).
  - `session.view` block entries carry **no** status fields: its output schema has only `block_id`, `label`, `flavor`, `creator_name`, `host_id`, `owner`.

## 4. Is an active-run count, or a list of active runs, visible anywhere?

- **Count: no.** No documented Rex surface counts records. The documented aggregates are per tab (tab indicator), per session (session picker), and a number of tabs (Dock badge). Nothing matches the Herdr bridge's `⏳N` title suffix or its `⏳ N subagents (a, b, c) · K panes · <task> ⚠` summary label (`src/integrations/herdr-status.js` l.106–128, 150–185).
- **List: only through the API.** The per-run records (title = agent names or workflow key, msg = state text) exist in Rex and can be read with `program_status` or Lua events. No documented Rex UI lists them per run.
- **Outside Rex.** pi-subagents' own under-editor async widget, inside the Pi TUI, has a count line (`configuration.md` §`asyncWidgetLayout`, l.385–388). It is not a Rex surface.

### Comparison with the Herdr status bridge

| | Herdr bridge (`herdr-status.js`) | Rex (OSC 7501) |
|---|---|---|
| Count of active subagents | `⏳N` title suffix (plus `⚠`) | none documented |
| Agent names / task label | summary label: first 3 agent names, project pane count, latest task label | per-run `title`/`msg` stored. Whether any UI shows child-record text is undocumented |
| "Busy" while runs are active | `herdr:busy` event on Pi's event bus, `--state-label working=…` | a `working` child record exists. Whether the tab spinner reflects child records while root is `done` is undocumented |
| Waiting on you | `⚠` (attention only, never Herdr's human-blocked state, l.92–94) | `blocked` + `kind=question` record, eligible for blocked tab badge, sound, and notification (docs cover "a program" blocked, not child records specifically) |
| Finished / failed runs | dropped from count | `done` / `error` records kept while in Fleet history, which can drive the done/failed tab, Dock, and sound activity |

## What I could not establish

- **Whether Rex.app's tab, session-picker, and Activity indicators read child records at all, or only the root.** Two cases matter:
  - While Pi's root is `done` or `idle` and a subagent record is `working` or `blocked`, does the tab show a spinner or blocked badge?
  - Does any UI show a child record's `title` or `msg`?

  The docs say only "a program in them reports its status" and "the terminal decides which to show". The spec allows grouping by id hierarchy (MAY) but does not require it. I did not inspect Rex.app's UI or binary.
- **How Rex.app chooses between conflicting records in one tab** (priority order, newest-wins, and so on).
- **Linux, Windows, and iOS clients.** I checked only the Mac/iOS settings and actions pages.
- **What a hand-check would settle.** Look at an unfocused Rex tab while a pi-subagents background run is `working` and the parent Pi is idle. If it shows a spinner, run activity is visible as a busy/blocked bit per tab, but still without a count.

## Verdict

**Partly displayed.** pi-subagents already reports every background run to Rex, from the parent Pi process, on records separate from Pi's root. Rex stores them and exposes them through `program_status` and events.

The gap: Rex's documented UI is per tab, per session, or a tab count. Nothing shows the number of active runs (Herdr's `⏳N`) or which runs are active (Herdr's agent-name and task summary). Even the per-tab working/blocked indicator for child records, while Pi's root is idle, is unverified.

A Rex counterpart of the Herdr status bridge would cover the count and the list. This part is inference, not checked against Rex: I found no Rex counterpart of `herdr pane report-metadata` title-suffix or summary tokens, only plain labels (`session.set_window_label`, `session.set_block_label`), so a bridge would have to build its own surface, for example a tab label or a Lua script over `program_status`.
