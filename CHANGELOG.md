# Changelog

## [0.1.0] - Unreleased

First release as pi-subagents-rex-inspector, a fork of pi-rex-panes. Earlier history is in [pi-rex-panes 0.2.0](https://github.com/remy90/pi-rex-panes)'s changelog.

### Added

- Register the `rex` inspector plugin with pi-subagents 0.90.0 or later on every session start, without notices. pi-subagents' built-in tmux and Herdr plugins still come first.
- Open a Run or Child inspector from Fleet Enter/`H` or `inspector.open`, only when asked.
- Placement `"bottom-pane"` (the default): inspectors open in the Parent Pi's Bottom pane, which takes `bottomPanePercent` (40%) of Pi's pane. A newly opened inspector swaps in, and the one it replaces becomes a Waiting inspector in a minimized Floating window. Asking for a Waiting inspector swaps it back, and closing the Bottom pane's inspector brings back the inspector that waited last, so Pi's pane never resizes.
- Placement `"tab"`: each inspector opens in its own background tab, next to the Parent Pi's tab.
- Readable inspector names. An inspector's pane is labelled `<agent> · <step label> · pi-inspector` for a Child inspector, or `run <first 8 characters of the run id> · pi-inspector` for a Run inspector, wherever it opens. Its tab, under Placement `"tab"`, gets the same name without ` · pi-inspector`.
- An Inspector binding next to the run (`inspectors/rex.json` or `rex-<N>.json`), and a state file per Parent Pi, so `inspector.status`, `inspector.close` and reuse work after `/reload`, `/new`, `/resume` or `/fork`, from another Pi, and from a Pi outside Rex.
- Inspectors Linger for `lingerSeconds` (60 s) after their run or child is Finished, counted from the finish or the last request, whichever came later. A focused inspector stays until it has been unfocused for 30 s. Ctrl-C or Ctrl-D closes an inspector at once; a crashed one stays for its Linger. Quitting Pi closes all its inspectors; `/reload`, `/new`, `/resume` and `/fork` close none. Orphans are left for you to close.
- `open`, `status` and `close` results that say where the inspector is and report Rex problems.
- Configure `placement`, `bottomPanePercent` and `lingerSeconds` under `piSubagentsRexInspector` in user or project `settings.json`, or with `PI_SUBAGENTS_REX_INSPECTOR_*` env vars. An interactive Pi in Rex warns once per session about invalid values.

### Removed

- The `subagent` tool, its Rex child panes and the `--rex-panes-report` flag. Use pi-subagents' `subagent` tool.
- Standing down for another `subagent` owner, and opening inspectors automatically for new background runs.
- The `rex-panes` plugin name, `rexPanes.*` settings and `PI_REX_PANES_*` env vars, with no aliases.
