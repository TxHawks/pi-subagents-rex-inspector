# Changelog

## [0.1.0]

First release as pi-subagents-rex-inspector. Earlier history is in [pi-rex-panes 0.2.0](https://github.com/remy90/pi-rex-panes)'s changelog.

### Added

- Register the `rex` inspector plugin with pi-subagents 0.90.0 or later on every session start, without notices.
- Open a Run or Child inspector from Fleet Enter/`H` or `inspector.open` in the Parent Pi's Bottom pane, a split under Pi's own pane. An Inspector binding next to the run (`inspectors/rex.json` or `rex-<N>.json`) lets `inspector.status` and `inspector.close` find it after a reload or from another Pi.
- Configure `placement`, `bottomPanePercent` and `lingerSeconds` under `piSubagentsRexInspector` in user or project `settings.json`, or with `PI_SUBAGENTS_REX_INSPECTOR_*` env vars. An interactive Pi in Rex warns once per session about invalid values.

### Removed

- The `subagent` tool, its Rex child panes and the `--rex-panes-report` flag.
- Standing down for another `subagent` owner, and opening inspectors automatically for new background runs.
- `rexPanes.*` settings and `PI_REX_PANES_*` env vars.
