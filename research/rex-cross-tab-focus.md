# Can a program make Rex.app show a block in another tab or session?

Research for [#24](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/24). It asks whether a program in a Rex pane can make the Rex Mac app show and focus a block in another tab (a Rex "window") of the same session, or in another session.

- **Rex server checked:** `rex 1.0.2-preview.3`, commit `b74a3a36ea94`, built 2026-12-10, `api: revision 41 (supports 0 to 41)` (from `rex version`).
- **Rex app checked:** Rex for Mac `1.0.1-snapshot.2383`. `client.list` / `client.inspect` report `info.version` `1.0.1-snapshot.2383`, and `/Applications/Rex.app/Contents/Info.plist` has `CFBundleVersion` 2383, `RexVersion` `1.0.1-snapshot.2383`, `RexSourceCommit` `ede81594fa02…`. Client `client:01a26ba7-29c6-…`, with no label. Remote Control was **on**, because the app accepted `client.perform` calls (see [exp 2]).
- **Date:** 2026-12-12.
- **Sources:**
  - `rex <cmd> --help`, `rex api list`, `rex api describe <method> --json`, `rex skill show`, `rex client inspect --json`
  - Rex docs, fetched 2026-12-12: [reference/api.md](https://www.superlogical.com/rex/docs/reference/api.md), [reference/cli.md](https://www.superlogical.com/rex/docs/reference/cli.md), [reference/events.md](https://www.superlogical.com/rex/docs/reference/events.md), [reference/lua.md](https://www.superlogical.com/rex/docs/reference/lua.md), [reference/mac-actions.md](https://www.superlogical.com/rex/docs/reference/mac-actions.md), [reference/mac-settings.md](https://www.superlogical.com/rex/docs/reference/mac-settings.md), [reference/ios-actions.md](https://www.superlogical.com/rex/docs/reference/ios-actions.md), [automate/agent-skill.md](https://www.superlogical.com/rex/docs/automate/agent-skill.md), [automate/shell-scripting.md](https://www.superlogical.com/rex/docs/automate/shell-scripting.md), [customize/actions.md](https://www.superlogical.com/rex/docs/customize/actions.md), [customize/keyboard-shortcuts.md](https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts.md)
  - Rex changelog: <https://www.superlogical.com/rex/changelog>, fetched 2026-12-12
  - Installed bundles: `/Applications/Rex.app` (Info.plist, `Resources/Rex.sdef`, `Resources/Metadata.appintents/extract.actionsdata`) and `~/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app` (Info.plist; it holds no Lua, `.sdef` or App Intents files)
  - **Rex's source isn't public.** The GitHub org [`superlogical`](https://github.com/superlogical) reports `public_repos: 0` (`gh api users/superlogical`). `gh search repos` finds only third-party projects.
  - Experiments in a throwaway session `research-focus-scratch` (`session:01a26bb4-3a36-…`), created with `rex new research-focus-scratch --window TabA --shell=none -- sleep 1800`. Tabs TabB and TabC were added with `rex window new … --focus=false`, and TabD in exp 5. The session was removed afterwards with `rex kill`. On the app I called only `session.select` aimed at the scratch session, plus two `open rex://tab/<scratch window>` URLs. No other session was changed, and no setting or config file was changed.

Citation tags used below:
- **[describe]**: `rex api describe <method> --json` on the live server
- **[help]**: `rex <cmd> --help`
- **[skill]**: `rex skill show`
- **[inspect]**: `rex client inspect <app> --json` (the actions the app declares, with argument schemas)
- **[docs]**: the docs page named
- **[changelog]**: the Rex changelog page
- **[bundle]**: a file in the installed app bundle, read as a file (plist, sdef, JSON)
- **[strings]**: `strings` on `/Applications/Rex.app/Contents/MacOS/Rex`. **Last resort**: absence there proves nothing, because Swift stores short string literals inline.
- **[exp N]**: an experiment in the scratch session. The call and the result I saw are listed under "Experiments".
- **Inference:** my own conclusion, labeled where it appears.

## TL;DR

**Yes, through the app, not through the server.** The Mac app declares a client action **`session.select`** ("Go to Session") with a required `session_id` and an optional **`window_id`**: "A window in the session to show" [inspect], [docs mac-actions.md]. Sent to the app's client ID with **`client.perform`**, it switched the app to the requested tab. This worked across sessions and between tabs of the same session [exp 2, 4, 6].

```sh
rex api call client.perform '{"client_id":"<app client id>","action":"session.select",
  "args":{"session_id":"<inspector session id>","window_id":"<inspector window id>"}}'
# → {"performed_by":"<app client id>"}
# same thing: rex -C <app client id> do session.select session_id=… window_id=…
```

The **server-side** focus calls don't move the app, as #24 found. These calls change only the session's shared `active_window_id`, and the app keeps its own selected tab per session [exp 1, 3, 5, 9]:
- `session.focus_block`
- `session.focus_window`
- `session.new_window` with `focus: true`

The same holds on API revision 41.

The caveats:
- **Remote Control must be on.** The setting is off by default [skill], [docs agent-skill.md], [docs mac-settings.md].
- **A success reply doesn't prove the app switched.** A `window_id` that doesn't exist also returned success [exp 8].
- **`session.select` doesn't touch `active_window_id`.** Keep calling `session.focus_block` too [exp 2].
- **Nothing reports which tab the app is showing.** Only indirect signals exist (see "Can a program tell what the app is showing?").

**Since revision 37:** I found no change in Rex. The server changelog for 1.0.2-preview.2 and preview.3 lists nothing about focus, the active window or client actions [changelog]. The server-side calls behave as #24 describes [exp 1, 3, 5]. `session.select` + `window_id` is a different mechanism, and #24's QA didn't try it. It isn't new: inference from the docs, below.

## What controls what the app shows

### The server's active window is per session and shared

- `session.view.active_window_id` is "The window the session shows" [describe `session.view`]. It is one field per session, and nothing in it is per client.
- Focus changes apply to every client: "Focus moves to what came back, for every client attached to the session" [describe `client.undo_close`], [docs api.md].
- `focus_history.reverse` returns a `session_id` that "may not be the session the client is showing" [describe]. The server itself says that its focus and the client's view can differ.
- The skill says the same: "A client may be attached to several sessions, so an attachment alone doesn't identify the session currently visible in the app" [skill, "Control Rex apps"].

### The app keeps its own selected tab per session

Direct evidence [exp]:
- The app made no size request for any terminal in the scratch session in each of these cases:
  - after `session.focus_block` on a block in another tab [exp 1, 3]
  - after `session.focus_window` [exp 5]
  - after `session.new_window {focus:true}` [exp 5]

  The app did size each tab's terminal within a second of `session.select` showing it [exp 2, 4, 6].
- `session.select` with `window_id` didn't change `active_window_id` [exp 2]. Afterwards the server said TabB while the app had just sized TabC.
- `session.select` **without** `window_id`, sent after the server's active window was set to TabC, made the app size TabA. TabA was the tab the app had shown last in that session [exp 9]. TabC wasn't sized. "If omitted, the session opens as usual" [inspect] therefore means the app's own remembered tab, not `active_window_id`.

Inference: the app keeps a selected tab per session and only reads the server's per-window `focused_block_id` when it shows a tab. That fits #24's finding that focus within the tab already on screen works. Once, an `active_window_changed` arrived that I didn't cause, naming the tab the app was showing [exp 7]. So the app probably writes its selection back to the server at some moments, for example when it activates. It didn't do so for `session.select` [exp 2, 4].

### Events

The app's handlers aren't public, because the source is closed. The documented session events are `active_window_changed {window_id}`, `session_view_changed {revision}`, `block_owner_changed`, `client_connected`, and so on [docs events.md]. The app received `active_window_changed` for each server-side focus call [exp 1, 3, 5] and didn't switch tabs for it. Inference: the app doesn't follow `active_window_changed`. `client.perform` emits `client_performed {client_id, action, requester, outcome}` to `attach_all` listeners with `event_scope: all` [describe `client.perform`]. I saw `"outcome":"performed"` for each `session.select` [exp 2, 6, 8].

## Every mechanism checked

| Mechanism | Shows another tab in the app? | Evidence |
|---|---|---|
| `session.focus_block` on a block in another tab | **No.** Changes `active_window_id` only | [exp 1, 3], #24 |
| `session.focus_window` | **No** | [exp 5] |
| `session.new_window` with `focus: true` | **No.** The app didn't size the new tab's terminal | [exp 5], #24 |
| `session.focus_next_window` / `focus_previous_window` | Not tested. They also change only `active_window_id` [describe]. Inference: no | [describe] |
| `session.set_layer_state` with `focus: true` | Not tested. It "make[s] its window active", the same server state as `focus_block` [describe]. Inference: no | [describe] |
| `focus_history.reverse` | Server focus only. It returns a session that "may not be the session the client is showing" | [describe] |
| **`client.perform` → app action `session.select {session_id, window_id}`** | **Yes**, across sessions and within a session | [exp 2, 4, 6], [inspect], [docs mac-actions.md], [skill] |
| `session.select {session_id}` without `window_id` | Shows the session, but at the app's own last tab for it, not `active_window_id` | [exp 9] |
| `client.perform` → `client.tab.goto {index}` | Addresses a tab only by its position (1-based, -1 = last) in the app's **current** session [inspect]. It can't name a session. Not tested, because it isn't aimed at the scratch session. Why #24's QA saw no movement isn't established | [inspect], #24 |
| `client.navigate.back` / `forward` | Steps through the app's history ("in any tab or session") and can't be aimed at a block | [inspect] |
| `client.action` | Runs init.lua or block actions *as the calling client*. "The client's own actions, such as `pane.split`, run in the client and can't be sent here … fails with `not_found`" | [describe] |
| `client.key`, `client.set_script`, `client.keymap` | Lua key handling and scripts for the **calling** client. `set_script` "applies in every session it's attached to", for that client only | [describe] |
| Lua `rex.client.queue(name, args)` | "Asks the client to perform one of its own actions". In an init.lua action that is the client that ran it, and from `rex do` it raises an error with no client. It isn't a route for a background program. Lua `rex.client.perform{…}` equals `client.perform` | [docs lua.md], [docs actions.md] |
| Config key bindings (`rex.bind(key, "session.select", {…})`) | Static arguments, triggered by the user's key. No help for a program | [docs mac-actions.md], [docs keyboard-shortcuts.md] |
| URL scheme `rex://` | Mac registers the `rex` scheme (`CFBundleURLTypes` → `CFBundleURLSchemes: ["rex"]`) [bundle]. The Mac changelog documents only `rex://settings/…` (Rex for Mac 0.1.0-preview.28). **`rex://tab/<window id>` is documented for Windows only** (Rex for Windows 0.1.1-preview.53) [changelog]. On Mac 2383, `open rex://tab/<scratch window>` didn't show that tab [exp 7]. [strings] found only `rex://settings/server` and a `RexURLRouter` type | [bundle], [changelog], [exp 7], [strings] |
| AppleScript (`Rex.sdef`) | `show <session>`: "Bring Rex to the front showing a session". It takes a session, **no tab**. `perform <action>` runs actions "that take no arguments", "in the window you used last", so not `session.select`. Not tested | [bundle] `Rex.sdef` |
| App Intents / Shortcuts | `OpenRexSessionIntent` ("Brings Rex to the front showing a session", parameter `session`, no tab). `RunRexActionIntent` (actions with no extra input). `GetRexSessionsIntent` | [bundle] `extract.actionsdata`, [changelog] Rex for Mac 0.1.0-preview.26 |
| `open -a Rex …` | Info.plist declares a document type for `public.item`, and the sdef's `open` command opens "folders in Rex, one tab per folder". It doesn't select a session or tab | [bundle] |
| `NSUserActivity` `com.superlogical.rex.handoff.pane` | Handoff between the user's devices, not reachable from a CLI | [bundle], [changelog] |

## Can a program tell what the app is showing?

- **Through the API: no direct field.** `client.list` / `client.inspect` give `session_ids` (attached sessions; the app is attached to every session) but no shown session or tab [describe `client.list`], [skill].
- **AppleScript and App Intents can read the shown session, not the tab:**
  - The sdef property `current session` is "The session the window you used last shows, or missing value when it shows none" [bundle].
  - `GetRexSessionsIntent` with `onlyCurrent` "Returns … only the one Rex is showing" [bundle].
  - I didn't run either. A program in a Rex pane runs under Rex Server for macOS privacy: `server.apple.privacy_status` reports `responsible_path` = `…/Rex Server.app/Contents/MacOS/rex`. Automation isn't among the services it lists. Inference: an `osascript` call from a pane would make macOS ask the user for Automation permission.
- **An indirect signal through the API (inference, but consistent in every run):** when the app displays a terminal, it sends a size request. The terminal's `com.superlogical.terminal.size` result then gets a `desired[]` entry for the app's client ID with a fresh `updated_at`, and a `size_changed` block event fires with `owner` = the app. The app sent this on first display [exp 2, 4, 6] and again on every revisit [exp 4b, 9]. It sent nothing for tabs made active only on the server [exp 1, 3, 5]. Limits:
  - It says when a block was *shown*, not that it is still shown. Leaving a tab sends nothing.
  - A window resize would also send a request (inference).
  - Block ownership is a weaker signal. The app claimed TabB's block on entering the session without ever sizing it [exp 2].

## Experiments

Scratch session `session:01a26bb4-3a36-…`, tabs TabA (`window:…3a4d…`, block `…f4f37b49e4cd`), TabB (`window:…3fda…`, block `…62bd0b6b0e51`) and TabC (`window:…400b…`, block `…960890966a95`). App client `client:01a26ba7-29c6-…`. Events were recorded with `rex events -s <scratch> --json` and `rex events --all --json`, and terminal sizes were read with `rex api call -s <scratch> com.superlogical.terminal.size '{"block_id":…}'`. Times are UTC.

0. **Baseline.** `rex client ls -s <scratch>` listed the app, so it attaches to new sessions. All three terminals had `"owner":null,"desired":[]`: the app had sized none of them.
1. **#24 repro** (19:22:05): `rex api call -s <TabB block> session.focus_block '{"block_id":"<TabB block>"}'` → `{"revision":6}`. Events: `active_window_changed {TabB}`, `session_view_changed 6`. No size request on any terminal.
2. **`session.select` into another session** (19:22:13): `rex -C <app> do session.select session_id=<scratch> window_id=<TabC> --json` → `null`, exit 0. Events, in this order:
   - `block_owner_changed` TabB block → app (`reason: request`)
   - `block_owner_changed` TabC block → app
   - `size_changed` on the TabC block, 237×55, `owner` = app

   `size` on the TabC block: `desired: [{client_id: <app>, columns: 237, rows: 55, updated_at: …21:22:13}]`. TabA and TabB had no `desired`. **`active_window_id` stayed TabB** (rev 8). The app had not sized any scratch terminal before, so this was also a switch from another session.
3. **Server focus while the app shows the session** (19:22:26): `session.focus_block` on the TabA block → `active_window_changed {TabA}`, rev 9. The TabA block got no owner and no size request.
4. **`session.select` within the session** (19:22:36): `session.select session_id=<scratch> window_id=<TabA>` → `null`. The app claimed the TabA block and sized it, 237×55, at `…21:22:37`. `active_window_id` was unchanged.
   - 4b. **Revisit** (19:23:20): `session.select … window_id=<TabC>`. The TabC block's `desired[].updated_at` went from `…21:22:13` to `…21:23:20`, and a new `size_changed` fired. The app re-sends sizes each time it shows a tab.
5. **Other server-side calls** (19:22:48 and 19:22:52):
   - `session.focus_window {TabB}` → `active_window_changed {TabB}`. The TabB block got no size request.
   - `session.new_window {"window_label":"TabD","focus":true,…}` → `active_window_changed {TabD}`. The TabD block reported `owner: null, desired: []`.
6. **Raw `client.perform`** (19:23:06): `rex api call client.perform '{"client_id":"<app>","action":"session.select","args":{"session_id":"<scratch>","window_id":"<TabD>"}}'` → `{"performed_by":"client:01a26ba7-29c6-…"}`. The TabD block was claimed and sized within a second. `--all` showed `client_performed {action: "session.select", outcome: "performed"}`.
7. **`rex://tab/<window id>` on Mac** (19:24:32 and 19:25:12): first `session.select` put the app on TabA (TabA block sized, `…21:25:09`). Then I ran `open "rex://tab/<TabB>"` and, later, `open "rex://tab/<TabC>"`; each `open` exited 0.
   - Neither target was sized. TabB's `desired` stayed `[]`, and TabC's `updated_at` stayed `…21:23:20`.
   - After the first URL, an `active_window_changed {TabA}` arrived that I didn't cause.
   - After each URL, the app sent `size_changed` for two blocks in session `rex-cross-tab-focus`. Later it sized TabA again (`…21:25:20`). I saw this only passively in the `--all` stream.

   I can't tell whether the URL caused those session switches or the user did. Treat Mac `rex://tab/…` as **not working** and the side effects as unknown.
8. **Nonexistent `window_id`** (19:23:28): `session.select session_id=<scratch> window_id=window:01a26bb4-0000-7000-8000-000000000000` → `null`, exit 0, `client_performed … "outcome":"performed"`. **Success doesn't verify the switch.**
9. **`session.select` without `window_id`** (19:25:45): first `session.focus_window {TabC}` (rev 16), then `session.select session_id=<scratch>` → `null`. The TabA block was re-sized at `…21:25:45`. The TabC block was not (still `…21:23:20`). `active_window_id` stayed TabC.

Cleanup: `rex kill session:01a26bb4-3a36-…`, exit 0. `rex ls` then listed only `wayfinder-issue-116`, `󰒓 ׃ zsh · master` and `rex-cross-tab-focus`. **Side effect:** the experiments moved the app's view to the scratch session several times. I didn't navigate back, because that would have meant an app action aimed at another session. What the Mac app shows after the session it shows is killed isn't documented for Mac. The Windows app "now switches to another session" [changelog, Rex for Windows 0.1.1-preview.36].

## Changes since revision 37

- **Server** 1.0.2-preview.1 (API 37, 4 Dec) → 1.0.2-preview.3 (API 41, 10 Dec). The changelog entries for preview.2 (7 Dec) and preview.3 (10 Dec) cover:
  - preview.2: device policy, `rex.block` options, Lua speed, WSL
  - preview.3: Windows input, `rex open` port forwarding, Program Resume, Tailscale

  Nothing about focus, the active window or client actions [changelog]. `rex api describe` carries no per-method revision, so I couldn't diff the schemas against revision 37. The server-side behaviour on revision 41 matches #24 [exp 1, 3, 5].
- **App** 1.0.1-snapshot.2357 → 1.0.1-snapshot.2383. Snapshot builds have no public notes. The newest Mac changelog entry is 1.0.1-preview.2, Build 2338, 8 Dec [changelog].
- **`session.select` with `window_id` isn't new (inference).** The Mac actions page lists it with no "Bleeding Edge" tag [docs mac-actions.md]. That page says "Anything tagged Bleeding Edge is on that update channel and not yet in Preview", so the action is already in a Preview build, which predates snapshot 2357. Related entries:
  - Windows got the fix "Selecting a session with a window_id from rex do or the rex CLI now switches to that tab" in 0.1.1-preview.49 [changelog].
  - The skill already recommends `session.select session_id=SESSION, optionally with window_id=` [skill].

  #24's QA tried `client.tab.goto`, not `session.select`. The Remote Control state at that time is unknown.

## What this means for #24

**The plugin can bring the user to an inspector in another tab or session**, if Remote Control is on. Without it, the current honest wording is the right fallback.

Recommended sequence for a focused open, or Fleet Enter, on an inspector in a tab other than the caller's current one:

1. Keep the existing server call, `rex block focus <inspector block> -s <session>` (= `session.focus_block`). It sets the inspector window's `focused_block_id` and `active_window_id`, and keeps `focusedBlockId()` (which reads `active_window_id`) consistent. `session.select` alone leaves `active_window_id` behind [exp 2].
2. Find the app client:
   - Preferred: the `owner` of the Pi (caller) block, from `session.view` → `windows[].layers[].blocks[].owner` [describe `session.view`]. The skill says the owning app is the one the user works from [skill, "Know which app the user is on"].
   - Otherwise: `rex client ls -s <session> --json`, keeping `info.kind == "app"`. With several apps, use none, or ask the user, as the skill advises [skill].
3. Ask the app to show the inspector's tab:
   ```sh
   rex api call client.perform '{"client_id":"<app>","action":"session.select",
     "args":{"session_id":"<inspector session>","window_id":"<inspector window>"},"timeout_ms":5000}'
   ```
   Always pass `window_id`. Without it the app opens its own last tab of that session [exp 9]. For a session on another host, the client must be looked up on that host (`rex -S HOST client ls`), because "Clients connect to each host separately, and their IDs change when they reconnect" [skill].
4. Map errors to the honest fallback wording [describe `client.perform`]:

   | Error | Meaning |
   |---|---|
   | `refused` | "A client that declines answers `refused`". Inference: this is what Remote Control off returns |
   | `not_supported` | An app that doesn't declare `session.select` |
   | `client_unavailable` | The app is reconnecting or disconnected |
   | `timeout` | The app didn't answer in time |
   | `not_found` | No such client |

   For `refused`, the message can say how to turn the setting on: Settings → General → Client Info → **Remote Control** [docs mac-settings.md]. The plugin must not change it itself [skill].
5. Optional verification (inference, based on the indirect signal): after the call, wait about 1–2 s for a `size_changed` block event on the inspector block with `owner` = the app. Or check that `com.superlogical.terminal.size` has a `desired[]` entry for the app with `updated_at` after the call. A `{"performed_by":…}` reply alone isn't proof [exp 8].

Caveats:
- `session.select` moves the user's whole view to that session and tab. Use it only on an explicit focus request (`focus: true`, Fleet Enter). It's the behaviour the user asked for, but it is a jump.
- Wording: say "switched Rex to tab "<label>"" only after the call succeeds, ideally with the size signal. Otherwise keep #24's wording.
- Not established; see "Needs a manual check" below:
  - which pane gets keyboard focus in a multi-pane tab
  - whether `session.select` brings Rex to the front when another app is frontmost
  - which macOS window switches when Rex has several open
- Tests: the fake Rex needs a `client.perform` path (and the `client ls` / owner lookup) to cover success, `refused` and `not_supported`.

## Needs a manual check

I can't see the screen. These checks need a person watching the Rex app. Every command creates and removes its own `focus-check` session. Run them from a Rex pane or any terminal.

**1. `session.select` switches the visible tab, and server focus doesn't.**
```sh
S=$(rex new focus-check --window One --shell=none --json -- sleep 900 | jq -r .session_id)
W2=$(rex window new Two -s "$S" --focus=false --shell=none --json -- sleep 900 | jq -r .window_id)
B2=$(rex api call -s "$S" session.view '{}' | jq -r --arg w "$W2" '.windows[]|select(.window_id==$w)|.focused_block_id')
APP=$(rex client ls --json | jq -r '[.clients[]|select(.info.kind=="app")][0].client_id')
rex api call -s "$S" session.focus_block "{\"block_id\":\"$B2\"}"
# Look: the app should NOT move. You stay where you were.
rex api call client.perform "$(jq -nc --arg c "$APP" --arg s "$S" --arg w "$W2" \
  '{client_id:$c, action:"session.select", args:{session_id:$s, window_id:$w}}')"
# Look: the app should now show session "focus-check", tab "Two".
```
Then switch the app back to tab "One" yourself and repeat the `client.perform` line. That checks a same-session tab switch. Clean up with `rex kill "$S"`.

**2. Which pane gets keyboard focus in a multi-pane tab.** After check 1's setup, before `rex kill`:
```sh
R=$(rex split -s "$S" -b "$B2" --split=right --ratio 50 --focus=false --label right --shell=none --json -- sleep 900 | jq -r '.block_ids[0]')
rex api call -s "$S" session.focus_block "{\"block_id\":\"$R\"}"
# In the app, go to another tab, then:
rex api call client.perform "$(jq -nc --arg c "$APP" --arg s "$S" --arg w "$W2" \
  '{client_id:$c, action:"session.select", args:{session_id:$s, window_id:$w}}')"
# Look: is the focus highlight on the right pane ("right")?
```
The expected answer is yes, by inference from #24's same-tab result.

**3. Rex in the background and several macOS windows.**
- Bring another app to the front and run the `client.perform` line. Does Rex come to the front, or switch while staying behind?
- With two Rex windows open (⇧⌘N), which one switches? The AppleScript dictionary says app actions run "in the window you used last" [bundle].

**4. Remote Control off.** Turn off Settings → General → Client Info → Remote Control, run the `client.perform` line, and note the error code and message. I expect `refused`. Then turn Remote Control back on.

**5. `rex://tab/<window id>` on Mac.** Run `open "rex://tab/$W2"` while the app shows another tab. Does anything happen? Look for an alert, Settings opening, or a session change. My run didn't show the tab [exp 7].

**6. Reading the shown session with AppleScript.** Run `osascript -e 'tell application "Rex" to get id of current session'`, first from Terminal.app and then from a Rex pane. Does macOS ask for Automation permission? Does the ID match the session on screen?

## Not established

- Why #24's `client.perform` → `client.tab.goto` didn't move the view (Remote Control state at the time, or index semantics).
- Whether the Mac app handles any `rex://` path other than `settings`.
- Exactly when the app writes its selected tab back to `active_window_id` [exp 7].
- Whether `session.select` exists, with the same `window_id` behaviour, in the iOS app. The [iOS actions page](https://www.superlogical.com/rex/docs/reference/ios-actions.md) lists it with the same arguments. It wasn't tested.
