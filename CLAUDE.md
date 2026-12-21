# Working on team-kit

- After every edit: `tools/check.sh` (about 2 s). Before reporting a page change: `tools/check.sh --page` (about 7 s, with screenshots).
- Screenshots: `node tools/shot.mjs` (about 2 s) or the `chart_screenshot` tool when the person's tab is open. Never headless Edge with `--virtual-time-budget`: the page's live connection keeps it running until the timeout.
- Live tests: `claude -p --plugin-dir .` in the foreground with a timeout (about 14 s with one helper). Never a fixed `sleep`. Interactive tests: `tools/tui.sh`.
- The repo is public: no personal names, hosts or project names.
- Usage of the tools: `tools/README.md`.
