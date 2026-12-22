# tools: fast checks for working on team-kit

| Command | What | Time |
|---|---|---|
| `tools/wt.sh new/serve/land/rm/ls <name>` | One git worktree per helper (`../team-kit-wt/<name>`, branch `wt/<name>`). `serve`: its own page server on the newest (or given) session, port 8820-8899, reloads on save. `land`: full check.sh while it fetches, rebase on origin/dev (check again only if that changed the tree), fast-forward dev in the shared folder, push; a lock lets one land at a time; stops with the reason and lands nothing on a conflict or a failed check. `rm`: stops its server, removes the worktree and the branch if landed. | new 0.5 s, serve 0.3 s, land about 6 s |
| `tools/wt.sh release [--yes]` | Only after the person's yes. Work lands on `dev`; people install from `main`. Alone it lists the commits that would go from `dev` to `main` and changes nothing. `--yes` runs the full check on origin/dev (a skipped validate counts as failed), then fast-forwards `main` and pushes it; it refuses anything that is no fast-forward and leaves the shared folder's checkout alone. | list 1 s, `--yes` about 6 s (the full check) |
| `tools/check.sh --quick` | Only: orgchart.py compiles, page scripts parse (one node for all scripts). After each save. | 0.2 s |
| `tools/check.sh [plugin-dir] [--page]` | orgchart.py compiles, the page's script parses, `claude plugin validate`, and orgchart.py serving a frozen copy of a real session (every endpoint; helper and row counts match the log files). `--page` adds screenshots of chart and timeline and fails if the page throws or does not draw one card/row per agent. Exit 0 = pass. | 2.7-3 s (1.4 s with `TK_SKIP_VALIDATE=<reason>`, which `wt.sh land` sets when no hook, agent, skill, command, manifest or lead.md changed), 7 s with `--page` |
| `node tools/shot.mjs <url> <out.png> [--wait CSS] [--eval JS] [--expect JS] [--js FILE] [--scheme dark] [--full] [--keep]` | Screenshot of any page (out `-`: none), and with `--js` a probe evaluated in the page whose value is printed as JSON (hover sweeps and readings in one round trip: 3200 hovers in 3.3 s warm) with headless Chrome/Chromium/Edge (also Windows Edge from WSL), taken once the page has loaded its data. | 1.2-1.8 s; with `--keep` 0.2 s when the page is unchanged, 1.0-1.4 s after a code change (a daemon, shared by all worktrees with the same shot.mjs, keeps the browser, the connection and the tab; it quits after 10 idle minutes or when its file is gone or changed) |
| `node tools/loadtime.mjs <url> [<url> ...] [--runs 15] [--cached] [--list]` | How long the page takes to open, in the headless browser of `shot.mjs`: first paint, first drawn timeline, last request; medians of runs that alternate between the addresses, so two versions are compared under the same load. `--list`: each request, mark and long task of the last run. A page of one word gives the floor (paint 36 ms, two frames later 48 ms here). | 0.6 s per run |
| `python3 tools/test-net.py <projects folder>`, `python3 tools/speedserver.py [--mbps N] [--tls DIR] [--mode ...]` | The speed test's checks (part of check.sh), and the local stand-in for the outside service they use: a set speed, refusals, broken or silent connections. By hand: `TEAM_KIT_SPEEDTEST_URL=<its address> python3 speedtest.py`. The real service is never used by a check. | 3 s |
| `node tools/test-stop.mjs` | The page server's life: when the hooks stop it and start it again (end of a session, continued, `/team-chart stop`, plugin reload), and the reason it logs each time it stops (part of check.sh). Needs no Claude Code; its servers have their own home folder and stand-ins for `nvidia-smi` and the browser. | 1 s |
| `python3 tools/test-open.py` | Only the person's real server opens their browser; one in a worktree, with another home or projects folder, or with `TK_NO_OPEN=1` never does, so a test needs no care for it (part of check.sh, `--quick` too). The opening command is a stand-in. | 0.3 s |
| `python3 tools/test-say.py` | Writing to Claude on the page, the server's side: who may send, each message at most once, restarts, what arrived, nothing in a log (part of check.sh). Own home folder. |
| `python3 tools/test-say-live.py` | The same with a real Claude Code in tmux and the page in a browser (about 30 s): own home folder and config, `tools/fake/api.mjs` in place of the Claude API, so no login and no cost. Not part of check.sh. |
| `node tools/browser/tabs.mjs` | Tabs that stay open, driven by JSON lines (open, run, reload, real typing), for a test in any language; `shot.mjs` drops a tab after a probe. Needs the warm browser. |
| `python3 tools/test-agents.py` | The agent types: `effective` compared with the real hook, own agent files, refusals (part of check.sh). Its server has its own home folder and the fake `nvidia-smi`. | 5 s |
| `python3 tools/test-projects.py` | Projects: which one a folder belongs to, what the page shows against the real hook, damaged files, two tabs, undo (part of check.sh). Own home folder, fake `nvidia-smi`. | 5 s |
| `node tools/hook-stand-in.mjs <plugin dir>` | Runs `hooks/register.ts` outside Claude Code, a JSON line in and out; test-agents.py and test-projects.py use it. | |
| `node tools/test-agents-page.mjs` | The Agents page's undo and a save of an agent that another tab deleted, two made-up tabs on a real server, no browser (part of check.sh). | 1 s |
| `node tools/browser/projects.mjs [words]`, `agents.mjs`, `hooks.mjs` (same folder) | The Agents page in a real browser: projects (what may not be lost, template against project, odd names, the look), the template side, and what the hooks give against the page. Own home folder and server. They need the warm browser: run `shot.mjs` once with `--keep` first. Not in check.sh, run them after a change to projects or the Agents page. | 18 s, 4 s, 4 s |
| `node tools/browser/keyboard.mjs [words]` | Can a page in the side window get what is typed on the org chart page? Real mouse and keys, pages that take the focus in seven ways, every kind of text field; and an honest page scrolls, clicks and stays. Needs the warm browser. Not in check.sh: run it after a change to `guard.js`, `pane.js` or `panereader.js`. | 60 s, a test 2-4 s |
| `node tools/test-settings.mjs [plugin-dir]` | Settings against a made-up home folder, no browser (part of check.sh): the person's own `lead.md` keeps every byte, mode and link; which lines count as answers; budgets after their reset; places of waiting helpers. | 5 s (it waits for a budget's reset) |
| `python3 tools/fa_vendor.py <package-dir>` | Refresh `vendor/fontawesome/` (three fonts, licence, the icon name list) from an unpacked official `@fortawesome/fontawesome-free` npm package (`npm pack`, check its integrity, `tar -xzf`). | under 1 s |
| `tools/tui.sh start/send/wait/stop <name> ...` | Drive an interactive `claude` in tmux; `wait` returns as soon as claude is idle instead of a fixed `sleep 40`. | the answer's own time |

The page's files (`orgchart.html`, `static/orgchart.css`, `static/js/*.js`) are described in `CLAUDE.md`; check.sh parses every script there and all of them together.

Fixture for check.sh: `$TK_FIXTURE`, or made once at `${TMPDIR:-/tmp}/team-kit-fixture` from your local session with the most helpers. It never leaves your machine; delete it to refresh.

## Notes

- Do not use `msedge/chrome --headless --screenshot --virtual-time-budget=...` on the org chart: the page keeps an EventSource open, virtual time never runs out, and each try hangs until its timeout (1-2.7 min measured), leaving Edge running on Windows with its profile locked (the next try with that profile fails at once with exit 21). Plain `--screenshot` returns in 1 s but before the data arrives (blank chart). `shot.mjs` waits properly.
- A live `claude -p --plugin-dir . "..."` test that starts one helper takes about 14 s. Run it in the foreground with a timeout (or let the background task notify you); a fixed `sleep 100` wastes the rest. `--model haiku` was not faster (16 s) and once changed the brief it was given, so keep the default for tests that check wording.
- What check.sh does not cover: hooks/register.ts at run time (prompt composition, agent.spawn, tools). For that, one `claude -p --plugin-dir` run is still the check.

## Tried (speed)

| Idea | Result | Kept? |
|---|---|---|
| Headless Edge with `--virtual-time-budget` | hangs until timeout: 100 s of 100 | no |
| Headless Edge plain `--screenshot` | 0.8-1.6 s but chart blank (data not loaded) | no |
| DevTools protocol from WSL to Windows Edge (shot.mjs) | 1.6-2.5 s cold, full page drawn | yes |
| `claude -p --model haiku` for live tests | 15.9 s vs 13.6 s default; altered the given brief once | no |
| check.sh vs known-good and 6 broken copies | good passes; python syntax, JS syntax, TS type, endpoint crash, page render crash all fail; agent frontmatter removed passes (validate itself only warns) and is listed as `warn` | yes |
| check.sh validate slow (8 s) after resources_edit | cause: gitignored `.claude-plugin/types/claude-code-mcp` (78 MCP tool types) made the type check run out of memory and be skipped; check.sh now validates a copy without `.claude-plugin/types`, fails on TS errors and on `not type-checked`, and runs validate alongside the other steps | yes |
| test-pane.py (side window) vs broken copies: no origin check, allow-same-origin, no file watching, links to hidden files | each fails | yes |
| tui.sh wait-until-idle instead of fixed sleeps | prompt answered in 2 s, the first step of a skill in 28 s, vs 25-60 s fixed sleeps per step | yes |
