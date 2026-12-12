# pi-subagents-rex-inspector

Forked from [pi-rex-panes](https://github.com/remy90/pi-rex-panes) by remy90.

A Pi package that registers a `rex` inspector plugin with pi-subagents.

## Requirements

- Pi.
- Requires pi-subagents 0.90.0 or later.
- Rex, with its `rex` executable in `$REX_BIN_DIR` or on `PATH`.

## Install

```sh
pi install npm:pi-subagents
pi install npm:pi-subagents-rex-inspector
```

Add `-l` to install it for the current project only. Without pi-subagents 0.90.0 or later, the package registers nothing and does nothing.

## Usage

1. **Start a background run.** Ask your agent to run a subagent or a workflow in the background, as usual. Nothing opens on screen.
2. **Open its inspector.** Open `/subagents-fleet`, select the run, or one of its children, and press `Enter` or `H`. The inspector opens in a pane under your Pi that takes 40% of its height, and your cursor moves into it. You can also ask your agent to open it; it then appears without pulling you away from what you're typing.
3. **Watch and steer.** In the inspector you can follow the run, type guidance, steer it or stop it. Go back to your Pi whenever you like; the inspector keeps running.
4. **Open another.** A second inspector opens in the same pane, so your Pi doesn't resize. The first one is tucked away, still running, in a minimized floating window. Ask for the first one again and the two swap back.
5. **Move on.** When a run finishes, its inspector stays open for another 60 seconds so you can read the result, then closes by itself. If you're in it at that moment, it waits until you've been away from it for 30 seconds. To close one sooner, press `Ctrl-C` or `Ctrl-D` in it, or ask your agent to close it. When the inspector under your Pi closes, the one you tucked away most recently comes back; when none are left, the pane goes away and your Pi gets its full height back.
6. **Reload or quit.** `/reload`, `/new`, `/resume` and `/fork` leave your inspectors as they are, and your Pi carries on where it left off. Quitting Pi closes every inspector it opened.

Prefer tabs? Set `placement` to `"tab"` and each inspector opens in its own tab next to your Pi's tab instead of under it. [Settings](#settings) also covers the pane's size and the 60 seconds.

## Opening inspectors

Inspectors can be opened in two ways:

- **From an `/subagents-fleet` panel:** select a background run or one of its children and press `Enter` or `H`, which will open and focus the inspector, though not in another tab (see [Limitations](#limitations)).
- **From the `subagent` tool:** an agent can call `inspector.open`:

  ```js
  subagent({ action: "inspector.open", id: "<run id>" });
  subagent({
    action: "inspector.open",
    id: "<run id>",
    options: { index: 0, focus: true },
  });
  ```

  Without `options.index` you get the run's **Run inspector**; with it, the **Child inspector** for that zero-based child. The inspector opens in the background unless you pass `focus: true`.

- **`inspector.status` and `inspector.close`** take the same `id` and `options.index`. Closing an inspector never stops its run.
- **Asking again** for an inspector that's already open reuses it; [Placement](#placement) says where it then shows.
- **Results.** Every `open`, `status` and `close` result says where the inspector is, in words like `in the Bottom pane` or `in tab "<label>"`, and reports any Rex problem. The plugin shows no notices of its own, apart from one warning about invalid settings.
- **Controls.** Opening a new inspector lists the controls inside it. Steering, typed guidance included, needs pi-subagents' `authorityPolicy.steerRun` to be `"auto"`, and `stop` needs `stopRun` to be `"auto"`. With neither, the result says the inspector is read-only, and `status` is its only control. Typed guidance steers one child, so it's offered in a Child inspector, and in a Run inspector only for a single-agent run.
- **Outside Rex** this plugin doesn't offer to open inspectors. `inspector.status` and `inspector.close` still work as long as `rex` can be found, and otherwise return a `REX_UNAVAILABLE` error.

### Control by multiple Pi instances

- **Any Pi can report on or close any inspector,** including one another Pi opened, through `inspector.status` and `inspector.close`, also from a Pi outside Rex.
- **Asking for another Pi's inspector** leaves it where it is: in that Pi's Bottom pane, Waiting or in a tab. With focus requested, Rex is asked to focus it there, which doesn't bring you to another tab (see [Limitations](#limitations)). Results say `another Pi's` for its spots, and name the Rex session or server when it's not yours.
- **Closing another Pi's Bottom pane inspector** swaps that Pi's previous inspector back.
- **If another Pi's inspector has exited, was closed, or no longer runs,** asking for it opens a fresh one under your own Placement.

## Placement

The `placement` setting decides where a new inspector opens, for Run inspectors and Child inspectors alike. It applies only to inspectors opened after it changes; existing ones stay where they are.

Wherever it opens, an inspector's pane is labelled with its name followed by ` · pi-inspector`, such as `worker · sleep 1500 a · pi-inspector` or `run 450bc1a1 · pi-inspector`:

- A Child inspector's name is `<agent> · <step label>`, falling back to `child` and `child <N>`.
- A Run inspector's name is `run <first 8 characters of the run id>`.
- Inspectors for runs with the same agent and step label share a name. Results give each one's full run id.

### The Bottom pane (`"bottom-pane"`, the default)

- The first inspector opens in the **Bottom pane**, a single pane under your Pi's pane that takes `bottomPanePercent` (40%) of its height.
- **Autobalance splits.** With the Rex app's _autobalance splits_ setting on, the app resizes every new split to 50%, so the Bottom pane ignores `bottomPanePercent`. Turn that setting off to get the height you set.
- Each later inspector swaps into the Bottom pane, so your Pi's pane never resizes.
- Asking for an inspector that's already open focuses it where it is if you asked for focus, and otherwise leaves it alone. For one in another tab, Rex is only asked to focus it (see [Limitations](#limitations)). One you moved elsewhere, for example with Rex's _Move Pane to New Tab_, is never pulled back.

### Waiting inspectors

- The inspector a new one replaces becomes a **Waiting inspector**: it keeps running in a minimized Floating window over your Pi's tab. Restore it from Rex to look at it there.
- Asking for a Waiting inspector again swaps it back into the Bottom pane, and the inspector it replaces waits in its place. This happens under either Placement.
- Closing the Bottom pane's inspector brings back the inspector that waited last. With nothing waiting, the Bottom pane closes.

### Tabs (`"tab"`)

- Each new inspector opens in its own background tab. If you asked for focus, Rex is asked to focus the tab, but you stay on yours (see [Limitations](#limitations)).
- The tab goes right after your Pi's tab and any inspector tabs already next to it: tabs holding a pane whose label contains `pi-inspector`.
- The tab is labelled with the inspector's name, without ` · pi-inspector`.
- Asking for an inspector in a tab, whether it opened there or you moved it there, asks Rex to focus it there if you asked for focus. It's never pulled into the Bottom pane.

## Closing

- **Linger.** An inspector closes `lingerSeconds` (60 s) after its run, or for a Child inspector its child, is **Finished**: complete, failed, partial, paused, stopped or rejected. The countdown starts from whichever came later, the finish or the last time any Pi asked for the inspector, so asking for a finished run's inspector gives you the full Linger.
- Waiting inspectors and inspectors in tabs close by the same rule. When the Bottom pane's inspector closes, the inspector that waited last swaps back, as with `inspector.close`.
- A run whose run directory or `status.json` was deleted counts as Finished from when your Pi noticed. A run that's resumed drops its countdown.
- A deleted run directory takes the inspector's binding with it, so your Pi then goes by the inspector runner's pid it saved when the inspector opened: it closes the pane only if Rex shows it still runs that runner. A pane Rex restarted, or one whose runner pid Rex couldn't report at open, is left open for you to close.
- **`lingerSeconds: 0`** closes an inspector at the next check, within 2 s of it being Finished. **`"never"`** keeps inspectors open until you close them.
- **Focus rule.** An inspector you're in never closes under you. If it's focused at its deadline, including with `lingerSeconds: 0`, it stays until you've been out of it for 30 s in a row; your Pi checks every 5 s. "Focused" means it's the focused pane of the active tab in its Rex session: an inspector you can see but aren't typing in counts as unfocused. A minimized Waiting inspector can't be focused, so it closes at its deadline. If you restore one by hand, your Pi leaves it in its Floating window, doesn't minimize it again, and doesn't restart its countdown.
- **Ctrl-C or Ctrl-D** in an inspector closes it within 2 s, even with `"never"`, and the inspector that waited last swaps back. **A crashed inspector**, one whose runner exited any other way, such as being killed, stays open so you can read the error, and closes `lingerSeconds` after your Pi noticed the crash, with the focus rule. With `"never"` it stays open.
- Your Pi keeps a few things in memory only: focus postponements, when it noticed a crash, and when it first saw Finished a run with no finish time. After `/reload` they start over, which can only make an inspector stay longer.
- **Quitting Pi** closes every inspector its pane opened, wherever it is now: the Bottom pane, Waiting inspectors and inspectors in tabs. Nothing swaps back while they close. A pane Rex restarted with a shell in place of the inspector is left open, also when the run directory was deleted. This also works when Pi quits because you closed its pane. Rex then kills Pi about 0.9 s after hanging up its pane, so Pi checks all its inspectors at once, then closes them all at once.
- **Rex's undo period.** Closing Pi's pane with Rex's close button doesn't quit Pi straight away: Rex keeps the pane alive for its undo period, 60 s in our testing, so its inspectors close only after that. `/quit` closes them at once.
- **`/reload`, `/new`, `/resume` and `/fork`** close nothing. The next Pi in the same pane carries on with the same Bottom pane, Waiting inspectors and countdowns.
- Only the Pi in the pane that opened an inspector closes it, after its Linger or on quit. Other Pis never do, and neither do runner children, though they run inside that pane.
- **Orphans,** inspectors whose Pi's pane is gone, are never closed automatically. Close them by hand or with `inspector.close` from any Pi.

## Settings

Put the options under `piSubagentsRexInspector` in your user `settings.json` or in a project's `.pi/settings.json`:

```json
{
  "piSubagentsRexInspector": {
    "placement": "bottom-pane",
    "bottomPanePercent": 40,
    "lingerSeconds": 60
  }
}
```

| Key                 | Env var                                          | Default         | Valid values                       |
| ------------------- | ------------------------------------------------ | --------------- | ---------------------------------- |
| `placement`         | `PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT`           | `"bottom-pane"` | `"bottom-pane"` or `"tab"`         |
| `bottomPanePercent` | `PI_SUBAGENTS_REX_INSPECTOR_BOTTOM_PANE_PERCENT` | `40`            | a whole number from 10 to 90       |
| `lingerSeconds`     | `PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS`      | `60`            | whole seconds from 0, or `"never"` |

- **Precedence:** the env var, then the settings value, then the default. A project's settings override the user's key by key, and an untrusted project's settings are ignored.
- **Env values** are the setting's value written as text, such as `tab`, `40` or `never`. They're trimmed, an empty value counts as unset, and matching is case-sensitive.
- **Invalid values** fall back to the next source. An interactive Pi inside Rex shows one warning per session listing every invalid value or unknown key, and the value used instead.
- **Edits** to a `settings.json` apply after `/reload`, `/new`, `/resume`, `/fork` or a restart. Env vars are fixed for the Pi process.

## Limitations

- **tmux and Herdr inside Rex win.** pi-subagents tries its built-in inspector plugins first, so a Pi running in tmux (`TMUX` set) or in a Herdr pane (`HERDR_ENV=1` with `HERDR_PANE_ID`) inside a Rex pane opens inspectors through tmux or Herdr, not Rex.
- **No extra Fleet keys.** Fleet binds only Enter and `H`, and extensions can't add keys, so there's no Fleet key to close one inspector, close them all, or open or move one to a tab. Use `inspector.close`, the `placement` setting, or Rex itself.
- **No focus in another tab.** Rex's app doesn't follow focus changes to another tab or session, so Fleet Enter and `focus: true` can't bring you to an inspector there. Switch to its tab yourself. The plugin still asks Rex to focus it, and the result says `asked Rex to focus it in tab "<label>" (the Rex app may stay on the current tab)`.
- **No status display.** The plugin adds no run status, such as a count of runs or agent names, to Rex. Rex already shows the status pi-subagents reports, but per tab, not per run.

## Development

```sh
bun install
bun test
bun run typecheck
bun pm pack --dry-run
```
