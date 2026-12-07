# pi-subagents-rex-inspector

Forked from [pi-rex-panes](https://github.com/remy90/pi-rex-panes) by remy90; maintained by TxHawks.

A Pi package that registers a `rex` inspector plugin with pi-subagents, so pi-subagents' inspectors for background runs open in Rex.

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

## Placement

The `placement` setting decides where a new inspector opens, for Run inspectors and Child inspectors alike. It applies only to inspectors opened after it changes; existing ones stay where they are.

### The Bottom pane (`"bottom-pane"`, the default)

- The first inspector opens in the **Bottom pane**, a single pane under your Pi's pane that takes `bottomPanePercent` (40%) of its height.
- Each later inspector swaps into the Bottom pane, so your Pi's pane never resizes.
- Asking for an inspector that's already open focuses it where it is if you asked for focus, and otherwise leaves it alone. One you moved elsewhere, for example with Rex's *Move Pane to New Tab*, is never pulled back.

### Waiting inspectors

- The inspector a new one replaces becomes a **Waiting inspector**: it keeps running in a minimized Floating window over your Pi's tab. Restore it from Rex to look at it there.
- Asking for a Waiting inspector again swaps it back into the Bottom pane, and the inspector it replaces waits in its place. This happens under either Placement.
- Closing the Bottom pane's inspector brings back the inspector that waited last. With nothing waiting, the Bottom pane closes.

### Tabs (`"tab"`)

- Each new inspector opens in its own background tab, or a focused one if you asked for focus.
- The tab goes right after your Pi's tab and any inspector tabs already next to it.
- A Child inspector's tab is labelled `<agent> · <step label>`, falling back to `child` and `child <N>`. A Run inspector's tab is labelled `run <first 8 characters of the run id>`.
- Asking for an inspector in a tab, whether it opened there or you moved it there, focuses it there if you asked for focus. It's never pulled into the Bottom pane.

## Closing

- **Linger.** An inspector closes `lingerSeconds` (60 s) after its run, or for a Child inspector its child, is **Finished**: complete, failed, partial, paused, stopped or rejected. The countdown starts from whichever came later, the finish or the last time any Pi asked for the inspector, so asking for a finished run's inspector gives you the full Linger.
- Waiting inspectors and inspectors in tabs close by the same rule. When the Bottom pane's inspector closes, the inspector that waited last swaps back, as with `inspector.close`.
- A run whose run directory or `status.json` was deleted counts as Finished from when your Pi noticed. A run that's resumed drops its countdown.
- A deleted run directory takes the inspector's binding with it, so your Pi then goes by the inspector runner's pid it saved when the inspector opened: it closes the pane only if Rex shows it still runs that runner. A pane Rex restarted, or one whose runner pid Rex couldn't report at open, is left open for you to close.
- **`lingerSeconds: 0`** closes an inspector at the next check, within 2 s of it being Finished. **`"never"`** keeps inspectors open until you close them.
- **Focus rule.** An inspector you're in never closes under you. If it's focused at its deadline, including with `lingerSeconds: 0`, it stays until you've been out of it for 30 s in a row; your Pi checks every 5 s. "Focused" means it's the focused pane of the active tab in its Rex session: an inspector you can see but aren't typing in counts as unfocused. A minimized Waiting inspector can't be focused, so it closes at its deadline. If you restore one by hand, your Pi leaves it in its Floating window, doesn't minimize it again, and doesn't restart its countdown.
- **Ctrl-C or Ctrl-D** in an inspector closes it within 2 s, even with `"never"`, and the inspector that waited last swaps back. **A crashed inspector** stays open so you can read the error, and closes `lingerSeconds` after your Pi noticed the crash, with the focus rule. With `"never"` it stays open.
- Your Pi keeps a few things in memory only: focus postponements, when it noticed a crash, and when it first saw Finished a run with no finish time. After `/reload` they start over, which can only make an inspector stay longer.
- **Quitting Pi** closes every inspector its pane opened, wherever it is now: the Bottom pane, Waiting inspectors and inspectors in tabs. Nothing swaps back while they close. A pane Rex restarted with a shell in place of the inspector is left open, also when the run directory was deleted. This also works when Pi quits because you closed its pane.
- **`/reload`, `/new`, `/resume` and `/fork`** close nothing. The next Pi in the same pane carries on with the same Bottom pane, Waiting inspectors and countdowns.
- Only the Pi in the pane that opened an inspector closes it, after its Linger or on quit. Other Pis never do, and neither do runner children, though they run inside that pane.
- **Orphans,** inspectors whose Pi's pane is gone, are never closed automatically. Close them by hand or with `inspector.close` from any Pi.

## Several Pis

- **Any Pi can report on or close any inspector,** including one another Pi opened, through `inspector.status` and `inspector.close`. That works from a Pi outside Rex too, as long as `rex` can be found.
- **Asking for another Pi's inspector** leaves it where it is: in that Pi's Bottom pane, Waiting or in a tab. With focus requested, it's focused there. Results say `another Pi's` for its spots, and name the Rex session or server when it's not yours.
- **Closing another Pi's Bottom pane inspector** swaps that Pi's previous inspector back, as it would for that Pi.
- **If another Pi's inspector has exited, was closed, or no longer runs,** asking for it opens a fresh one under your own Placement.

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

| Key | Env var | Default | Valid values |
| --- | --- | --- | --- |
| `placement` | `PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT` | `"bottom-pane"` | `"bottom-pane"` or `"tab"` |
| `bottomPanePercent` | `PI_SUBAGENTS_REX_INSPECTOR_BOTTOM_PANE_PERCENT` | `40` | a whole number from 10 to 90 |
| `lingerSeconds` | `PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS` | `60` | whole seconds from 0, or `"never"` |

- **Precedence:** the env var, then the settings value, then the default. A project's settings override the user's key by key, and an untrusted project's settings are ignored.
- **Env values** are the setting's value written as text, such as `tab`, `40` or `never`. They're trimmed, an empty value counts as unset, and matching is case-sensitive.
- **Invalid values** fall back to the next source. An interactive Pi inside Rex shows one warning per session listing every invalid value or unknown key, and the value used instead.
- **Edits** to a `settings.json` apply after `/reload`, `/new`, `/resume`, `/fork` or a restart. Env vars are fixed for the Pi process.
- **Migrating from pi-rex-panes:** `rexPanes.*` settings and `PI_REX_PANES_*` env vars are no longer read.

## Development

```sh
bun install
bun test
bun run typecheck
bun pm pack --dry-run
```
