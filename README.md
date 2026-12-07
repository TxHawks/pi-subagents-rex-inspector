# pi-subagents-rex-inspector

Forked from [pi-rex-panes](https://github.com/remy90/pi-rex-panes) by remy90; maintained by TxHawks.

A Pi package that registers a `rex` inspector plugin with pi-subagents, so pi-subagents' inspectors for background runs open in Rex.

## Requirements

- Pi.
- Requires pi-subagents 0.90.0 or later.
- Rex, with its `rex` executable in `$REX_BIN_DIR` or on `PATH`.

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
