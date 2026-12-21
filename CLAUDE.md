# Working on team-kit

- After every edit: `tools/check.sh` (about 2 s). Before reporting a page change: `tools/check.sh --page` (about 7 s, with screenshots).
- Screenshots: `node tools/shot.mjs` (about 2 s) or the `chart_screenshot` tool when the person's tab is open. Never headless Edge with `--virtual-time-budget`: the page's live connection keeps it running until the timeout.
- Live tests: `claude -p --plugin-dir .` in the foreground with a timeout (about 14 s with one helper). Never a fixed `sleep`. Interactive tests: `tools/tui.sh`.
- The repo is public: no personal names, hosts or project names.
- Usage of the tools: `tools/README.md`.

## Where the org chart page lives

- `orgchart.py`: the page server (one per session). It serves `orgchart.html` (with the write token filled in), `static/` (only `static/orgchart.css` and `static/js/<name>.js`), the Font Awesome fonts and the `/api/*` endpoints. It restarts itself when `orgchart.py` changes; an open page reloads itself when `orgchart.py`, `orgchart.html` or anything in `static/` changes.
- `orgchart.html`: structure only: the header, the views, the Setup panel, the drawer, and `<template>`s for the repeated markup (chart cards, role columns, resource cards and meters, popups, the timeline legend). A template is filled by `fill(id, data)` in `static/js/core.js`: `data-text` (text, escaped), `data-html` / `data-swap` (HTML the page made), `data-attr="attr:key"`, `data-if`.
- `static/orgchart.css`: all the styles, light and dark.
- `static/js/`: classic scripts that share one global scope, loaded in this order: `core` (helpers, `fill`, logos), `chart` (chart view, refresh, live connection), `resources` (cards), `markdown`, `drawer` (conversation, role instructions), `setup` (Setup panel, additions), `timeline` (the Timeline view, drawn on a canvas), `main` (start-up). No build step: edit and reload. `tools/check.sh` parses each file and all of them together (a name declared twice fails).

