# What Rex's API offers for inspector placement

Research for [#2](https://github.com/TxHawks/pi-subagents-rex-inspector/issues/2). It covers how Rex can open an **Inspector** in each **Placement** (Pane, Floating pane, Tab) and how to track it afterwards.

- **Rex version checked:** `rex 1.0.0-preview.2`, commit `538cc2db9cb4`, built 2026-12-03, `api: revision 31 (supports 0 to 31)` (from `rex version` / `server.version`).
- **Date:** 2026-12-05.
- **Sources:**
  - `rex <cmd> --help`
  - `rex api list`, `rex api describe <method> --json` (the live server's own schema and `validation_notes`)
  - `rex block types --json`, `rex skill show`
  - Rex docs: [reference/api.md](https://www.superlogical.com/rex/docs/reference/api.md), [reference/cli.md](https://www.superlogical.com/rex/docs/reference/cli.md), [reference/events.md](https://www.superlogical.com/rex/docs/reference/events.md), [reference/lua.md](https://www.superlogical.com/rex/docs/reference/lua.md), fetched 2026-12-05
  - Experiments in a throwaway session `wf-research-placement` (`session:01a24800-…`), created with `rex new wf-research-placement --shell=none -- sleep 600` and removed afterwards with `rex kill`. No other session was touched.

Citation tags used below:
- **[describe]**: `rex api describe <method> --json`
- **[help]**: `rex <cmd> --help`
- **[docs]**: the docs page named
- **[exp]**: an experiment in the scratch session, with the exact call and the result I saw

## TL;DR

| | Pane | Floating pane | Tab |
|---|---|---|---|
| Create | CLI `rex split` / API `session.new_split` | **API only**: `session.new_layer` (or `session.float_block` on an existing pane) | CLI `rex run` / `rex window new`; API `session.new_window` |
| Open without focus | CLI `--focus=false` (CLI default is true); API `focus` defaults to **false** | `focus` defaults to **false** | CLI `--focus=false`; API `focus` defaults to **true** |
| Geometry | `direction` horizontal/vertical, `side` before/after, `ratio` = share of the *before* part; anchor can be a block **or a split** | `bounds` `[x,y,w,h]` as fractions of the window, top-left origin, must fit in the unit square. No pixels, cells, or named anchors | n/a. New windows always go to the **end** of the tab order; reorder with `session.move_window` / `rex window move` |
| Extra controls | `session.resize_pane` | `session.resize_layer`, `session.set_layer_state` (`normal`/`minimized`, optional `focus`), `session.raise_layer`, `session.lower_layer` | `session.set_window_label`, `session.focus_window` |
| Close | `block.close` (`rex block close`) | `session.close_layer`, or `block.close`. Either way the layer goes when its last block goes | `block.close` on its only block closes the window; or `session.close_window` |
| Focused? | `session.view` → window whose `window_id == active_window_id` → `focused_block_id` | Same field. It becomes the floating block's ID while that block has focus | Same. An inactive window still reports **its own** `focused_block_id`, so only read the active window |

## Floating pane

### Create: `session.new_layer`

There is **no CLI command** for floating panes. `rex --help`, `rex block --help` and the CLI reference list nothing for float or layer [help], [docs cli.md]. Use `rex api call -s SESSION session.new_layer ARGS` or Lua `rex.session.new_layer{…}` [docs lua.md "rex.session.<method>"].

Input [describe `session.new_layer`]:

| Field | Required | Notes |
|---|---|---|
| `session_id` | yes | `rex api call -s` fills it in |
| `bounds` | yes | `[x, y, w, h]`, or the object `{x,y,w,h}` ("the form that earlier clients send"). Each value is a **fraction** of the window's width or height, measured from the window's top-left. It must fit inside the window, and `w`, `h` > 0 |
| `layout` | yes | A layout tree: `{block:{flavor, label?, options?}}` or `{split:{direction, before, after, ratio?}}` |
| `window_id` | no | Defaults to the **active** window. Pass the Pi tab's window to float over it even when another tab is active |
| `focus` | no | "Whether to make the window active and focus the first new block. **Defaults to false.**" |
| `idempotency_key` | no | ≤128 bytes. A retry with the same key "creates nothing and returns the earlier response" |

Output: `{layer_id, block_ids, revision}`.

- **Position and size are fractions only.** There are no absolute (cell or pixel) sizes and no anchored or named positions such as "bottom-right". A bad rectangle fails with: `bounds must be a finite normalized rectangle with positive size contained within the unit square (status=400 code=bad_request)` [exp: `session.resize_layer` with `[0.8,0.1,0.4,0.5]`]. To anchor, compute the fractions yourself, e.g. right edge = `[1-w, y, w, h]`.
- **Opens without taking focus.** [exp] `new_layer` with `focus:false` and `window_id` set to the active window: `focused_block_id` and `active_window_id` did not change. [exp] `new_layer` with `focus:false` into a **non-active** window: the active window did not change.
- **Stacking.** The new layer starts in front of every other floating layer in its window [describe]. [exp] A second layer was appended last in `layers`, and `layers` is ordered back to front.
- **Zoom.** A zoomed block of the window's layout stays zoomed behind the new layer [describe].

Terminal options for the `block` node come from `rex block types --json` (flavor `com.superlogical.terminal.shell`): `shell` (`"none"` starts `command` directly), `command` (argv array), `cwd`, `env`, `path_prepend`, `login`, `interactive`, `size`, `theme`, `initial_input`, and `exit: {on_completion (default true), quick_exit_threshold_ms (default 250)}`. The CLI's `--keep-open` corresponds to `exit.on_completion:false`. [exp] A floating block with `options:{shell:"none", command:["sleep","2"], exit:{on_completion:false}}` stayed open after the program exited, with `process.last_exit = {"exit_code":0}`.

Example used in the experiment:
```sh
rex api call -s "$S" session.new_layer '{"window_id":"window:…","bounds":[0.55,0.05,0.4,0.6],"focus":false,
  "layout":{"block":{"flavor":"com.superlogical.terminal.shell","label":"float-1",
    "options":{"shell":"none","command":["sleep","600"],"exit":{"on_completion":false}}}}}'
# → {"layer_id":"layer:…","block_ids":["block:…"],"revision":8}
```

### Float an existing pane: `session.float_block`

Input: `session_id`, `block_id`, `bounds` (same form as above). Output: `{layer_id, revision}` [describe].
- The block must be in its window's layout, not already floating. Floating an already-floating block fails with `bad_request`.
- "Focus and the active window don't change." [describe]
- [exp] Floating a tiled pane moved it into a new floating layer. `focused_block_id` stayed the same.

The reverse (floating back into the layout) is `session.move_block` with `anchor_block_id`, `direction`, `side`, `ratio`. "If the move empties a floating layer, the server removes it." [describe `session.move_block`].

### Move, resize, minimize, raise, lower

| Method | Args | Behaviour |
|---|---|---|
| `session.resize_layer` | `layer_id`, `bounds` | Moves and/or resizes. "Focus and the order of floating layers don't change." [describe]. [exp] Object-form bounds were accepted, and the view showed `[0.5,0.1,0.45,0.8]` |
| `session.set_layer_state` | `layer_id`, `state` (`"normal"`/`"minimized"`), `focus?` | A minimized layer stays in `session.view` with `state:"minimized"`, and its blocks keep running. Minimizing the focused layer moves focus to "the layer used before it, or to the nearest visible pane". `focus:true` (with `normal` only) raises the layer, focuses it and activates its window in one revision. A window's last visible panes can't be minimized [describe] |
| `session.raise_layer` | `layer_id`, `relative_layer_id?` | Moves to the front, or just above another layer. Focus and bounds don't change [describe] |
| `session.lower_layer` | `layer_id`, `relative_layer_id?` | Moves to the back, never behind the tiled layout [describe] |

Experiments [exp]:
- Minimizing the focused layer moved `focused_block_id` back to the tiled block that had focus before, and `state` read `"minimized"`.
- `state:"normal"` left focus where it was.
- `state:"normal", focus:true` moved focus to the floating block.
- `lower_layer` / `raise_layer` reordered `layers` as described.
- **Undocumented:** `session.focus_block` on a block in a **minimized** layer succeeded, focused the block and set the layer back to normal (`state` disappeared from the view).

### Close a floating pane

Two methods work:
- **`session.close_layer`** (`session_id`, `layer_id`) closes the layer and every block in it, which ends their programs. "The call returns once the blocks have closed. If the layer had focus, focus returns to the layer that had it before … If the layer held the window's last blocks, the server closes the window too." Calling it on the tiled layer fails with `bad_request` [describe]. [exp] Closing the focused layer sent focus back to the tiled block. Calling `close_layer` on a layer that was already gone failed with `layer … not found (status=404 code=not_found)`, exit 3.
- **`block.close`** (`rex block close BLOCK -s SESSION`) on the layer's only block. [exp] The layer disappeared from `session.view` together with the block.

So closing by block ID is enough for a one-block floating pane, and the existing `closePane` code path works unchanged.

### What happens when the floating block's program exits

- **Default exit policy** (`exit.on_completion` true, no `--keep-open`). [exp] `sleep 3` in a floating layer: `rex wait` returned `{"exit_code":0}`. The block then closed, and the **layer was removed automatically**: it was no longer in `session.view.windows[].layers`. `rex block call … process` then failed with `block target … not found`, exit 3.
- **Keep-open.** [exp] The block and its layer stayed. `process.last_exit` went from `null` to `{"exit_code":0}`.

This matches the documented rules: "If it was the only block in a floating layer, the layer closes" [docs `session.detach_block`], and "If the move empties a floating layer, the server removes it" [describe `session.move_block`]. I saw the exit case only in the experiment above; no doc states it for exits.

## Pane

### CLI: `rex split` (also `rex run --split`)

Flags [help `rex split`]:
- `--split DIRECTION`: `right` (default), `left`, `above`, or `below`
- `--ratio PCT`: "give the new block PCT percent of the split" (default 50). The skill says it accepts 1–99 [`rex skill show`]
- `-b BLOCK`: anchor. Defaults to the focused block
- `-s`, `-w`, `-c`, `--keep-open`, `--shell`, `--interactive`, `--env`, `--label`, `--focus` (**default true**), `--json`, `--wait`

`--json` output: `{anchor_id, block_ids, split_ids, revision}` [exp].

[exp] This repo's current call (`src/rex/client.ts` `openPane`): `rex split -s S -b PARENT --split=right --ratio 40 --focus=false --label … --shell=none --keep-open --json -- …`. It produced a horizontal split with **API `ratio: 0.6`**: parent before, at `[0,0,0.6,1]`; inspector after, at `[0.6,0,0.4,1]`. The CLI percentage is the **new** block's share. The API `ratio` is the **before** side's share. For `right`/`below` placements, API ratio = 1 − PCT/100. The second pane, `-b FIRST_INSPECTOR --split=below --ratio 50`, gave a vertical split of the inspector column at 0.5. Focus stayed on the parent throughout. This matches `src/rex/placement.ts`: first pane right at 40%, later ones below the newest.

The CLI `-b` accepts only a **block**. A split ID as anchor is API-only.

### API: `session.new_split`

Input [describe `session.new_split`]:
- `session_id`
- `anchor_id`: a **block ID or a split ID**. Optional; leave it out to split the focused block of `window_id` or of the active window
- `window_id`: only when `anchor_id` is left out
- `direction`: `horizontal` or `vertical` (required)
- `side`: `before` (left/top) or `after` (right/bottom) (required)
- `ratio`: share of the *before* part, 0 < r < 1, default 0.5
- `layout` (required)
- `focus`: **defaults to false**
- `idempotency_key`

Output: `{anchor_id, block_ids, split_ids, revision}`.

- "The server picks the block to split before it starts the new blocks, so a focus change while they start doesn't move the split." [describe]
- **Anchoring a split ID** "puts the new blocks beside that split and everything under it … Anchoring a layer's top split makes the new blocks span the whole layer." [describe]. [exp] Anchoring the inspector column's vertical split (`split_ids[0]` from the second `rex split`) with `direction:"vertical", side:"after", ratio:0.667` added a third pane spanning the column's full width, at the bottom third. The existing splits kept their IDs. This is a way to stack under the *whole* inspector column instead of halving the last pane.
- There is **no "equalize" or "distribute evenly" option**. Every split has its own ratio, so N stacked panes produced by halving the last one get sizes 1/2, 1/4, …. To rebalance, use `session.resize_pane` (not explored further), or pick ratios when creating each pane.
- Without `focus`, a zoomed block stays zoomed, and the new blocks are hidden behind it [describe].
- `anchor_id` can also be a block **inside a floating layer**. The validation notes say a one-block layer "has no split, so anchor its block instead" [describe]. I did not test this.

## Tab

### CLI

- `rex run [flags] -- CMD`: "By default, Rex places the block in a new window … Use `--focus=false` to preserve the active window." `--label` labels the **block**. There is no window-label flag, so the window gets the default label "Window 8e572929" [help, exp].
- `rex window new [-s SESSION] [LABEL] [-- CMD]`: LABEL is the **window** label. `--focus=false` "leave[s] the current window active". It has no block-label flag [help, exp].
- `--json` output for both: `{window_id, block_ids, revision}` [exp].

### API: `session.new_window`

Input [describe]:
- `session_id`
- `window_label`: ≤128 characters. The default is "Window <id suffix>"
- `layout`: required in practice; the schema lists it as optional but the description says "Required"
- `focus`: nullable boolean, **defaults to true**. "A session with no active window always makes the new one active."
- `idempotency_key`

Output: `{window_id, block_ids, revision}`. "In the new window, the first block in `block_ids` has focus", meaning the new window's **own** focused block.

- **Background open works.** [exp] `rex run --focus=false`, `rex window new … --focus=false` and `session.new_window` with `focus:false` each left `active_window_id` unchanged.
- **Tab order:** no doc states where a new window goes. [exp] New windows were always **appended at the end** of `windows` (= tab order in Rex.app [describe `session.view`]). This held both when the active window was first of four and with `focus:true`. To place a tab next to Pi's tab, follow up with `session.move_window {window_id, before_window_id?}` (omit `before_window_id` → end) or `rex window move W --after PI_WINDOW` / `--index N` [describe, help]. There is no "after" field in the API method; to place after X, pass the window that follows X as `before_window_id`. "The active window, focus, and the windows' blocks don't change" on a move [describe]. [exp] `move_window` with `before_window_id` reordered as expected.
- **Displayed tab title:** the skill says "Rex names a tab after the program running in it" [`rex skill show`, "Build commands"]. I could not establish from the API whether Rex.app shows `window_label` or the program title when both exist (I didn't check the UI).
- **Closing:** [exp] `rex block close` on a window's only block closed the window. It disappeared from `windows` [describe `block.close`: "If it was the last block in its window, the window closes too"]. `session.close_window {window_id}` also exists.

## Across all three

### Is the inspector focused?

`session.view` returns `active_window_id` and, per window, `focused_block_id`: "The window's focused block, which receives typing while the window is active" [describe `session.view`].

- **Floating panes:** [exp] After `session.focus_block` on a floating block, the active window's `focused_block_id` was the floating block's ID. After the layer was minimized or closed, it moved back to a tiled block. **The current check works for floating panes.**
- **Tabs that aren't active:** [exp] Every inactive window kept reporting **its own** focused block. Background tabs created by `run`/`window new`/`new_window` with `focus:false` each reported their inspector block as `focused_block_id`. A check that scanned all windows would therefore get false positives. The current code (`src/rex/client.ts` `focusedBlockId`) reads only the window matching `active_window_id`, so **it is correct for tabs too**: an inspector in an inactive tab reads as unfocused.
- **Caveats I could not resolve:**
  - `active_window_id` and `focused_block_id` are **session** state, not "what the person is looking at". [exp] The Rex Mac app (`client.list`: kind `app`) attaches to **every** session (its `session_ids` count went from 3 to 4 when the scratch session was created). I found no method or field that says which session a given client is currently displaying, or whether the app is frontmost. An inspector can read as "focused" while the user is looking at a different session.
  - Docs suggest focus is shared by all clients rather than kept per client ("Focus moves to what came back, for every client attached to the session" [describe `client.undo_close`]).
  - Alternatives to polling: the `session_view_changed` event (`revision` only, then re-read `session.view`) and `active_window_changed` [docs events.md]. There is no per-block "focus changed" event in the events reference. `focus_history.reverse` exists, but I did not explore it.

### Can block IDs be reused?

- IDs look like `block:<UUIDv7>`; the version nibble is `7`, e.g. `block:01a24800-a50b-7318-…`, and new IDs are time-ordered [exp]. I found no doc that says a *new* block can get an old block's ID.
- **But a closed block can come back with the same ID.** `block.close`, `session.close_window` and `session.destroy` take an undo flag. With it, "the server keeps the blocks running, out of every window, … and sends `block_closed` only once it frees a block". `client.undo_close` then brings them back "with the same block, split, layer, and window IDs" and focuses them [describe `client.undo_close`].
  - [exp] Via `rex do` (Lua), `block.close {undoable:true}` on a pane made the ID **vanish** from `session.list_blocks`. `client.undo_close` then put it back as `placed` with the **same ID**, its `sleep` still running (`last_exit: null`), and focused.
  - So "absent from `rex block ls`" does not mean "gone for good" for about a minute after an undoable close.
  - The hold only applies to a client attached to the session, and ends when that client leaves the session [describe]. Rex.app is such a client. I could not confirm whether Rex.app sends the undo flag when a person closes a pane; the docs say clients should ("Send it when a person closed the block").
  - Our own `rex block close` CLI calls can't be undone. The CLI has no undo flag, and each CLI connection is short-lived.
- Server restart keeps IDs; that is what session restore is for [docs features/session-restore]. A restored session's `revision` "jumps ahead" [describe `session.view`].

### Is the block still alive, or has its program exited?

| Check | What it tells you | Source |
|---|---|---|
| `rex block ls -s S -q --short=false` / `session.list_blocks` | Whether the block exists (`placement`: `placed`/`detached`). Not listed while held for undo | [describe], [exp] |
| `session.view` | Placed blocks only, with layer and window | [describe] |
| `rex block call -s S -b B process` (`com.superlogical.terminal.process`) | `last_exit` is `null` while running, `{exit_code, error?}` after exit (keep-open blocks). For a closed block, the call fails with `block target … not found`, exit 3 | [describe], [exp] |
| `rex wait B -s S --json` | Returns the child's exit payload, e.g. `{"exit_code":0}`, even if the program had already exited before the call (keep-open). A block that was already closed gives "not found", exit 3. A terminal that closes before reporting an exit gives 1 | [help `rex wait`], [exp] |
| `session.describe_block` | Fails with `block not found … code=not_found` once closed | [exp] |
| Events (`rex events -s S --json`, Lua `rex.on`) | `block_closed {block_id}`; `block_event` with `name:"child_exited", payload:{exit_code}` for the terminal program; `block_created` | [docs events.md], [exp] |

The current client's approach (`rex wait`, then `process`, then `block ls`) matches these semantics.

## Docs vs live server disagreements

| Item | Docs (reference/api.md, 2026-12-05) | Live server (preview.2, API rev 31) |
|---|---|---|
| Undo flag on `block.close`, `session.close_window`, `session.destroy` | `undoable_for_secs` (seconds, max 600) | `undoable` (boolean, about a minute) [describe] |
| `session.list_blocks` output | Placed blocks carry `layer_id`, "Pass `layer_id` to `session.set_layer_state` to hide or show a floating pane. … Older servers leave `layer_id` out." | No `layer_id` in the output schema or the actual output [describe, exp]. To find a block's floating layer, search `session.view` → `windows[].layers[].blocks[]` |
| `block_closed` event | `block.close` notes say it carries `reason: "request"` | [exp] The payload was only `{"block_id": …}` |
| `session.new_window` `layout` | Table: not required; description: "Required" | Same inconsistency in the schema (`required: ["session_id"]`), with "Required" in the field description |

Every other input field of the methods compared matched exactly: `new_layer`, `float_block`, `close_layer`, `resize_layer`, `set_layer_state`, `raise_layer`, `lower_layer`, `new_split`, `new_window`, `view`, `focus_block`, `focus_window`, `list_blocks`, `describe_block`, `move_window`, `create`. I compared the docs' field tables with `input_schema.properties`. None of these methods is tagged Snapshot in the docs.

## Not established

- Whether Rex.app sends the undo flag when a person closes a pane or tab; this decides whether the ID-comes-back case happens in practice.
- Which session or tab a given Rex.app client is *displaying*, and whether the app is frontmost. No API for this was found.
- Whether Rex.app's tab title shows `window_label` or the running program's title.
- `session.resize_pane` and `focus_history.reverse` were listed but not explored.
- Splitting inside a floating layer was not tested.
