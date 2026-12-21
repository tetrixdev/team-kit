# Working on team-kit

- **Your own worktree, always.** `tools/wt.sh new <name>` (0.5 s), edit there, `tools/wt.sh land <name>` to bring it in. The shared folder (`~/team-kit-plugin`) is what the running plugin and the page on 8765 load: an unchecked edit there breaks every helper's `plugin validate` and the person's page at once. Never edit, `git stash`, `checkout` or `rebase` in the shared folder; it only moves by `wt.sh land` (fast-forward of checked commits, one at a time). Two Builders in two worktrees never touch each other's files; if both change the same file, the second `land` stops at the rebase, names the conflicting files and undoes the rebase, so the worktree (and its page server) never holds conflict markers; rebase and resolve by hand, then land again. A page that goes blank right after a failed land is a mid-rebase worktree, not a code bug: `git -C <worktree> status`.
- **See it:** `tools/wt.sh serve <name>` starts your worktree's own page server (0.3 s, port 8820-8899, never 8765) on the live session; it reloads on every save like the main page. `node tools/shot.mjs <url> out.png --keep` takes a picture in 0.2 s when the page has not changed and about 1.3 s after a save (a daemon keeps the browser and the tab open; cold about 1.5-4 s).
- **Check:** after every save `tools/check.sh --quick` (0.2 s: python compiles, every page script parses). `wt.sh land` runs the full `tools/check.sh` (about 1.5 s, 3 s when a plugin file changed and validate runs: plus the fixture server); `--page` adds screenshots.
- **Small change, the loop:** save, `check.sh --quick`, look (shot or the person's reload), say "saved, look now"; land after. Browser tests and a Breaker round come after, in batches, not between edits.
- **Waiting:** run anything over a few seconds with run_in_background and wait for its notice, or a condition loop with a timeout. A Bash command starting with `sleep` of 10 s or more is refused by the plugin's hook.
- Live tests: `claude -p --plugin-dir <your worktree>` in the foreground with a timeout (about 8-14 s). Interactive tests: `tools/tui.sh`.
- The repo is public: no personal names, hosts or project names.
- Usage of the tools: `tools/README.md`.

## Where the org chart page lives

- `orgchart.py`: the page server (one per session). It serves `orgchart.html` (with the write token filled in), `static/` (only `static/orgchart.css` and `static/js/<name>.js`), the Font Awesome fonts and the `/api/*` endpoints. It restarts itself when `orgchart.py` changes; an open page reloads itself when `orgchart.py`, `orgchart.html` or anything in `static/` changes.
- `orgchart.html`: structure only: the header, the views, the Setup panel, the drawer, and `<template>`s for the repeated markup (chart cards, role columns, resource cards and meters, popups, the timeline legend). A template is filled by `fill(id, data)` in `static/js/core.js`: `data-text` (text, escaped), `data-html` / `data-swap` (HTML the page made), `data-attr="attr:key"`, `data-if`.
- `static/orgchart.css`: all the styles, light and dark.
- `static/js/`: classic scripts that share one global scope, loaded in this order: `core` (helpers, `fill`, logos), `chart` (chart view, refresh, live connection), `resources` (cards), `markdown`, `drawer` (conversation, role instructions), `setup` (Setup panel, additions), `timeline` (the Timeline view, drawn on a canvas), `main` (start-up). No build step: edit and reload. `tools/check.sh` parses each file and all of them together (a name declared twice fails).

