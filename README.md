# team-kit

A lead and eight helper roles for Claude Code, as a plugin.

- `lead.md`: the lead's instructions, added to the end of the main session's **system prompt** (a `prompt.compose` hook in `hooks/register.ts`). Not a CLAUDE.md.
- `agents/`: builder, breaker, critic, challenger, teacher, reference, speed, flow-watcher (show as `team-kit:<role>`).
- The lead keeps a Flow watcher running whenever helpers work: a round about every 15 minutes on slow steps, waiting and the machines.
- No fixed waits: a Bash command that starts with `sleep` of 10 s or more (`sleep 100; cat out`, `sleep 60 && ...`) is refused with a hint to run the job in the background and wait for its completion notice, or to wait on a condition or use Monitor (a `tool.call` hook). Sleeps inside a condition loop and `sleep N &` still run. One session lost 2194 s of helper time to such waits.
- `docs/way-of-working.md`: the why, the steps and the lessons.
- `pace.py`: per helper, share of the last hour spent waiting on tools.
- `/team-chart`: opens a live org chart of the session in your browser (`orgchart.py`, `orgchart.html`): a timeline with a column per agent (the lead first, then the helpers grouped by role: Builders, Breakers, then the other roles, each group under one label with how many work now), time running down, what each one was doing, the messages between them, and the chat beside it. **Overview** shows the whole day on one screen: stretches of work, how busy the team was, and a "Today" column with what you said, helpers starting and finishing, failures and long waits. Click a column's logo for that role's instructions; `show_in_chart` opens any agent's conversation in a drawer and switches between the timeline and Overview. It keeps running across plugin reloads (`/reload-plugins`) and stops when the session ends, on `/team-chart stop`, or after 12 hours without activity in the session. When you continue a session whose page was running as it ended, it starts again on the same port and a tab still open reconnects by itself; after `/team-chart stop` it stays off. Each start and stop, with the reason, is a line in `~/.cache/team-kit/server-<port>.log`. Needs `python3`; reads only Claude Code's own logs and serves on 127.0.0.1.

## Writing to Claude on the page

Under the lead's chat is a text box: what you write there goes to the session the page belongs to, as if you had typed it in the terminal. Enter sends, Shift+Enter starts a new line. While Claude works it reads your message at its next step. The page shows how far a message is (sending, waiting because Claude is busy, arrived, or failed with the reason and a way to try again); a draft survives a reload and looking at another conversation.

- **It does not count as your permission.** Claude reads the words as yours, but Claude Code does not take a message from the page as your consent: a "yes, delete it" may still be blocked in auto mode, and an open permission prompt or question is answered in the terminal only. The page tells you when Claude waits for that.
- Commands (`/clear`), `@file` and pictures work in the terminal only.
- Only the lead's chat has the box, and only for the page's own session.
- Only the page itself can send: not the side window, another website or app, or another user of the computer. What you write is kept in `~/.cache/team-kit/say/` (readable by you only) until it has arrived. Details: `docs/typing.md`.

## The side window

Claude can show you something beside the chat and the timeline: just say so ("show me the app", "make a mock-up and show it", "make it wider", "hide it"). The `show_page` tool takes one of:

- `url`: a web page, for example the app being worked on. Its login works when you open the org chart page under the same host name as the app: for the browser, `localhost` and `127.0.0.1` are two sites (the tool gives the right link). Many public sites refuse to be shown inside another page; the tool reads that from their headers and says so.
- `file`: an `.html` file. The scripts, styles, images and fonts next to it load too, and the window reloads when one of them is saved.
- `html`: a whole document or a piece of HTML.

`action` (`show`, `minimise`, `restore`, `reload`, `close`) and `width` (20-100 percent of the space beside the chat; 100 takes the timeline's place, as it always does with under 1000 px beside the chat) change what is shown; with no arguments the tool says what is shown, also after you changed it by hand. What is shown survives a restart of the page server (`~/.cache/team-kit/panes/`, one file per session, dropped after 30 days).

**Pointing at a part, and seeing what you see.** For a `file` or `html`, `section` (an id, or words from a heading) scrolls the shown page there without reloading it, and `highlight` marks that part for about 2.5 seconds. With no arguments the tool also says which part you have in view: the heading, how far you scrolled, the window's size and the start of the visible text (700 characters, only what can really be seen; never what you typed, in a field or in editable text). `chart_screenshot` has the window in it as you have it on screen: scrolled, with what you clicked and typed (password fields are left empty), light or dark; the shown page hands over a copy of its visible part for it. Some things can't be copied: a frame inside the page, a picture from another site or a very large one, a video's controls, some 3D canvases. The tool then says how many of each are missing. So "what does this mean?" works while you scroll by yourself. It is read only at that moment, by a small script the page server adds to the HTML as it serves it; your file stays as it is. It can't be done for a `url` (put `#anchor` in the address to jump), nor for a page that starts with `<?xml`, is saved as UTF-16 or has moved on to another address: the tool then says so.

A page shown here can't open browser dialogs (alert, confirm, prompt, print), as they would take the keys while you write; in a tab of its own it can. HTML from a file or from Claude runs sandboxed in an origin of its own: it can run scripts and load from the web, but it can't read the org chart page, its API or your cookies. Only web files (HTML, CSS, scripts, images, fonts, media, JSON, text) from the shown file's own folder are served, under a random address; never hidden files or links that lead out of it. The page can't `fetch()` those files or show one in a frame of its own: put data in the page or in a `.js` file, and an inner frame in `srcdoc`. No other site can put the org chart page or this window in a frame. What the shown page says about its view is handled as untrusted plain text: checked field by field, cut to a fixed length, never drawn on the org chart page, and quoted to Claude as content of the page. The copy it makes of itself is painted as a picture in an empty sandboxed frame, where it can run no script and load nothing, and is taken only when a real PNG of the size asked for comes out, under 24 MB, and within 8 seconds; otherwise the screenshot comes without it, and the tool says why. A page that keeps sending the org chart page more than 1000 messages, or 20 MB, a second is stopped, with a note in the window; a short burst is fine. A `url` page is never stopped, since you may have typed something there: the window only tells you.

## Resources

The org chart page shows the team's resources in a strip in its header: per machine its CPU, memory, GPU and disk, and per outside service the used part of its limit and when it resets (hover for details, and for "This machine" its load by agent). On the right the timeline shows what can hold work up: a strip each for CPU, memory, GPU, disk activity and network, with a column per machine side by side, and one for each service with a limit on what runs at once. The stronger the blue, the more of the cap is in use, on one fixed scale (0 to 100 % for every strip and machine); from 90 % it is orange with a dark edge, and slanted lines mean no data. What only fills up until a reset or a clean-up, such as Claude usage or disk space, is not drawn there; the header shows it. Built in, with nothing to set up: this machine, and your Claude usage (read from Claude Code's own `/usage`, every 5 minutes; it costs no tokens). The page server checks every source about every 30 seconds, only while a page is open, each in the background with its own timeout. A source that stops answering stays in the strip, with the error and when it last answered on hover.

**Disk and network activity.** Disk: how much of the time the busiest physical disk had work in hand, with its MB/s on hover (an SSD that is 100% busy can often still take more at once). Network: Mbit/s in and out on the busiest real network card (not loopback, Tailscale, Docker or other virtual ones), each held against its maximum; the busier direction counts. The maximum is your internet speed when it is known: for this computer from Settings, under Network (`~/.claude/team-kit/net.json`), for another machine from `"net": {"down_mbps": 500, "up_mbps": 100}` in its entry (`resources_edit` can set it). Without it, it is the card's link speed, and then a full download over a slower internet connection shows as a small percentage; the hover says which of the two it is. A frame on the network strip marks a speed test's own traffic. Each value is the average since the check before it. Linux: read from `/sys`, in the same check, also over ssh. This computer under WSL: Linux only sees a virtual disk and card there, so Windows has to be asked (`winload.ps1`: one PowerShell per computer that reads only the disk and network counters, needs no administrator rights and ends with the server). `TK_WINLOAD=0` in the page server's environment switches that part off. Not measured, so no strip: this computer under WSL with that part off, macOS, a WSL reached over ssh, and the network of a card that gives no link speed (Wi-Fi on Linux, many virtual machines) unless `net` is set. Only totals reach the page: no device names, addresses or programs.

There are two types of resource:

- **Load** goes up and down and has a cap: CPU, memory, a graphics card, disk reads and writes, a service's concurrent requests. It is worth seeing over time, because it shows a bottleneck, so it is in the strip and in the timeline.
- **Budget** only fills up from 0 to 100%, and then you are done until it resets or is topped up: Claude's weekly and session usage, credits, a monthly quota, disk space used. Each budget source is a small circle at the top right of the page (disk space stays in its machine's group in the strip), with a ring per limit: the longest period outside, the narrower ones inside, at most three (the most pressing ones; the hover lists all). The dark mark on a ring shows how much of its period has passed. Green: on pace. Amber: more than 5 points ahead of the time passed (or 75% used, when the period is not known). Red: 90% used, or so far ahead that it runs out before half of the period. Hover it, or reach it with Tab, for each ring's name, percentage, reset time and roughly when it runs out at this pace. A dashed ring means not known (not 0%); a faded one with a "!" is the last answer of a check that now fails.

To tell them apart: can it drop again by itself when work stops? Then it is a load. Does it only fill until a reset or a top-up? Then it is a budget.

More sources are one list, kept per starting folder: `<project>/.claude/team-kit/resources.json` (the session's folder, or its git root inside a git project). A new session in the same folder shows the same resources. Commit the file to share it with your team, or put it in `.gitignore` to keep it to yourself. A personal `~/.claude/team-kit/resources.json` is read as well, for every project (the project's entry wins when both have the same name).

```json
{"sources": [
  {"name": "build-box", "ssh": "user@build-box", "added_by": "flow-watcher", "added_at": "2026-12-21T10:00:00Z"},
  {"name": "API credits", "command": "python3 tools/credits.py", "every": 300, "measure": "budget", "added_by": "lead"},
  {"name": "local", "disabled": true}
]}
```

- **A machine** (`ssh`): one `ssh -o BatchMode=yes -o ConnectTimeout=5` call per check, running a short `sh` script (`/proc`, `df`, `nvidia-smi` when there is one, also WSL's); nothing is installed there. Linux, with a lighter check for macOS.
- **A service** (`command`): a shell command, run from the project's root (the folder holding `.claude/team-kit/`, so `./usage.sh` is the same file whichever subfolder the session starts in), or from your home folder for one in the personal file. It prints JSON `{"used": 12.5, "limit": 50, "unit": "USD", "reset": "Jan 1", "note": "..."}`, a list of those, or `{"items": [...]}`. With `ssh` as well, it runs on that machine.
- **`measure`** (a service only): `"load"` or `"budget"`, on the entry or in the JSON, per item (the JSON wins). Without it, an item with a `reset` is a budget and any other a load. For a budget, `"period"` in the JSON (`"day"`, `"week"`, `"month"`, `"5h"` or seconds) together with a `reset` that names a moment (`"2027-01-01"`, an ISO time, `"Jan 1"`, `"Dec 27, 3pm (Europe/Amsterdam)"`) gives the mark for the time passed. Example of a budget: `{"used": 31, "limit": 50, "unit": "USD", "reset": "Jan 1", "period": "month"}`; of a load: `{"label": "concurrent requests", "used": 3, "limit": 10}`.
- `{"name": "local" or "claude", "disabled": true}` hides a built-in source. `every` sets the seconds between checks (at least 10).

**What runs on your computer.** Entries in your personal file run as they are. An entry in a project file that logs in somewhere (`ssh`) or runs a command is not checked until it is approved once on this computer: the strip says it is waiting for approval and no login or command happens. `resources_edit` approves what it adds, and approves an existing entry (from a teammate's commit, say) with `approve`, which must repeat the entry's exact command and ssh target so the permission prompt shows them. Two entries with the same name in one file are an error and neither is checked. An approval covers that project folder, that exact command and that exact ssh target; any change to either needs a new one. It cannot cover what the command itself runs: if the command starts a script in the project, a `git pull` can change that script without a new approval. So approve only commands whose files you trust. Approvals are kept in `~/.cache/team-kit/approved.json`. Each command gets its own process group, which is stopped as a whole when it does not answer in time or when the page server stops; at most 1 MB of its output is read.

**Usage per agent.** Each column's header shows the agent's Claude tokens on hover (exact: summed from its own log; all of them and the last hour) and, while it runs, its CPU and memory on this machine, with the breakdown (input, cache write, cache read, output; its busiest processes). In Overview the header also shows its tokens and a bar of thinking, waiting on tools and idle time. Hover "This machine" in the header for its load by agent. The CPU and memory figures are an estimate: every 10 seconds the page server reads the process list (`/proc`, Linux only) and gives each process to the agent whose Bash command started it (the shell carries the command's text, and its children follow), else to the agent that alone works in its folder, else to Claude Code itself or to "other". "Other" is split into at most four named groups per sample plus "rest": "ssh from <machine>" (Tailscale ssh or sshd, the name from Tailscale's list), "<name> service" (systemd), "your other Claude sessions", "your other programs" or another user's. Only these names and totals leave the server, never a command line or path. For the graphics card the page shows the watts it draws beside its % and who has it open (`nvidia-smi`); a share per program only where the driver gives one (not under WSL). Also at `/api/usage`. Over time: hover a CPU or memory strip in the timeline for every machine's value at that moment and each agent's share on this machine (the GPU strip: watts and who has the card open); move the mouse into that popup, onto an agent, and its column stands out. Hovering a bar adds the tokens of that hour. The samples are kept a day in memory and saved with the resource history (3 days), so a restart keeps them.

You don't need to write the file by hand. The Flow watcher (or the lead) runs `resources_scan`. It finds machines through Tailscale, `~/.ssh/config`, `ssh user@host` in your shell history and the local network, and tests each with a password-free ssh login. Then it asks you which ones to add, and adds them with `resources_edit`. A session in your home folder has no project file; there it asks you before writing the personal one. Claude usage is kept for 5 minutes in `~/.cache/team-kit/usage/`, so a new page server does not run `/usage` again. The data is also at `/api/resources` on the page server.

## Network speed

The network strip shows traffic as a share of a maximum. The network card's own speed is often far above the internet connection's, so a full download would look like a tenth. **Settings, Network** holds the real maximum: press **Measure now**, or type the numbers in. You can also ask Claude to measure it, or tell it your speed (the `measure_network` tool).

- **It never runs by itself**: only when you press the button, or when you ask Claude or say yes to it. One test at a time on a computer, with a minute between two. A running test can be stopped.
- **The service** is [Cloudflare's speed test](https://speed.cloudflare.com), at the addresses its [open-source client](https://github.com/cloudflare/speedtest) uses; Cloudflare [invites others to use it](https://blog.cloudflare.com/how-does-cloudflares-speed-test-really-work/). Cloudflare sees your internet address, as any site does, and falls under [its terms](https://www.cloudflare.com/website-terms/). A request holds a number of bytes and the name `speed-test/1.0`: no cookies, and nothing about your computer, project or session. The result is not sent to anyone.
- **Data**: about 125 MB at 100 Mbit/s, never more than about 500 MB. Mind it on a metered connection.
- **How**: download, then upload, up to 5 seconds each over six connections. The start-up is left out (1.5 s, or less when the data limit ends it sooner) and the average of the rest is the result. Above about 2.4 Gbit/s the data limit ends a direction within a second; the result then says that the real maximum may be higher. A busy connection measures lower: pause big downloads first.
- **When it fails** (offline, refused, too slow) it says why, and the old numbers stay.

The numbers are kept per computer in `~/.claude/team-kit/net.json`: `{"down_mbps": 92.7, "up_mbps": 93.3, "source": "test", "at": 1797885557, "tests": [[from, to]]}` (`source` is `person` for typed numbers; `tests` are the times of the last 20 tests).

## Logos

Each agent has a logo in the org chart: in the column headers of the timeline (the role's name stands over its group of columns) and in the popups, drawn in the agent's colour. The lead and the eight roles have their own [Font Awesome](https://fontawesome.com) icons: flag (lead), hammer (builder), bug (breaker), eye (critic), code-branch (challenger), graduation-cap (teacher), book (reference), bolt (speed), filter (flow watcher).

Any other agent type (built-in ones like `general-purpose` or `Explore`, or another plugin's agents) can get one in `icons.json`, in the same two folders as `resources.json` (`<project>/.claude/team-kit/` and `~/.claude/team-kit/`; the project's entry wins). It maps the agent type, with or without its plugin prefix, to:

- a Font Awesome Free icon name: `"hammer"`, `"fa-hammer"`, `"fa-solid fa-hammer"`, `"fa-regular fa-eye"` or `"fa-brands fa-github"`. Find one at [fontawesome.com/search?ic=free](https://fontawesome.com/search?ic=free); without a style it takes solid, or the only style the icon has;
- one emoji or character, like `"🧭"`;
- or an `.svg` or `.png` file in that same folder (at most 64 KB).

```json
{"general-purpose": "compass", "Explore": "fa-regular fa-eye", "other-plugin:reviewer": "🧭", "my-agent": "my-agent.png"}
```

Assigning one is optional: an agent without one keeps its first letter. An unknown name or a style the icon does not have is listed at `/api/icons` (and the letter shows). An image is served only from that folder (no `..`, no links out of it) and as an image that cannot run scripts. Font Awesome comes with the plugin (`vendor/fontawesome/`, made from the official npm package by `tools/fa_vendor.py`), so the page asks no outside server; each of its three fonts loads only when a logo of that style is shown.

## Seeing the page from another device

`/team-chart remote` puts the org chart on your own [Tailscale](https://tailscale.com) network, so your phone or laptop can open it while you are away. It uses `tailscale serve` (never Funnel: nothing is on the internet) on an HTTPS port of its own (the first free one from 8443), and it never changes another serve entry. Only you get in: the page answers only requests that Tailscale forwards for the login that owns this machine, under this machine's own tailnet name; anyone else on your tailnet, or a shared device, gets "forbidden". Signed in as you, the page works as it does here, including saving your additions.

`/team-chart remote off` takes it off again; it also goes off when the org chart stops (`/team-chart stop`, or the session ends). Tailscale must allow your user to change serve settings; if it says "Access denied", run once `sudo tailscale set --operator=$USER`.

## Settings

Press the gear (**Settings**) at the top right of the org chart page (`/team-chart`), or ask Claude to open the settings. The panel shows your current choices, for all your projects or only this project: how much the lead asks, how long updates are, whether helpers commit and push, language, and opening the org chart. The Network part has your connection's maximum (see "Network speed"). Each choice that differs from the default is one line in that folder's `lead.md` (see "Tweaking the prompts"); changing a choice changes only its own line and leaves everything else in the file as it is. It shows what changes and writes nothing until you press Save. Below the choices it explains the lead and the eight roles, each with a link to its full instructions.

In the page, each role's instructions (click a role, or "Lead instructions") also have a **Your additions** editor: the personal and the project file for that role, with Save, Delete and an optional `mode: replace`.

The page only writes `lead.md` or `<role>.md` in those two folders, at most 20 KB, and only for requests that carry the page's own random token; it serves on 127.0.0.1 only.

## Agents

Press **Agents** at the top right of the org chart page, or ask Claude to show the agents. In place of the timeline it shows your projects, each with its goal, places, Lead and team, and at the bottom the template they all follow: the lead, the eight roles and your own agents (`~/.claude/agents/`; those in the session folder's `.claude/agents/` are in a row of their own). Click one to read what it is told: in use now, the original, and your changes. From there you can add your own instructions, write your own version, go back to the original (with an undo; your Settings answers stay), and create, change or delete agents of your own, in the template or only in this session's folder. The changes to the lead and the roles are the files described in the next section. Text you have not saved is kept while the tab is open, also when the page reloads.

**Projects.** *New project* asks for a name, a goal, places (folders on this computer or on a machine from the resources list; none is fine) and instructions for everyone on it. Its team is the template's. In a project you can change a member (blue), leave one out (red, its place stays), or add one (green); everyone else follows the template, so a later change there counts in the project too, and the page says in how many. *Follow the template again*, *Remove* and *Delete* can be undone for a week. What a project does and where it is kept: see "Projects". The Partner on top, and a Lead per project as a conversation of its own, are still to come; the page says so.

## Tweaking the prompts

Change the lead or a role without editing the plugin, so plugin updates never overwrite your changes. Put plain Markdown files in either or both folders:

- `~/.claude/team-kit/`: personal, for every project.
- `<project>/.claude/team-kit/`: for one project; it applies after the personal one. Inside a git project it is looked for from the folder the session starts in upward to the git root, and the nearest one is used; outside a git project only the folder the session starts in counts (no looking upward). Never your home folder's own `.claude/team-kit/` (that is the personal one).

File names: `lead.md` for the lead, and `<role>.md` for a role: `builder.md`, `breaker.md`, `critic.md`, `challenger.md`, `teacher.md`, `reference.md`, `speed.md`, `flow-watcher.md`. When changes apply: the lead's at the start of a new session (a running or resumed session keeps the text it started with); a role's the next time a helper of that role starts. Each file is read up to 20 KB; a longer one is cut there, with a note to you and the model.

**Addition (the default).** Your text is added after the plugin's own, under "Additions from this team", labelled personal or project. You keep getting the plugin's improvements to the role.

**Replace.** Start the file with

```
---
mode: replace
---
```

and your text is used instead of the plugin's (`mode` is not case-sensitive; any other value is treated as an addition, with a note). A replaced lead or role no longer gets the plugin's updates: compare it with the plugin's `lead.md` or `agents/<role>.md` now and then. If both folders have a file, a project replace wins over a personal one; additions after a replace are still added.

How it reaches the model: the lead's text is in the main session's system prompt. A helper's role prompt is its agent definition (`agents/<role>.md`), which a hook cannot swap; so the team's text is added to the helper's task, after it, marked as standing instructions from the team and not part of the task. With `mode: replace` it says these take precedence over the role's built-in instructions where they differ.

## Agent types

The org chart page's server lists every agent type with its instructions (`GET /api/agents`): the lead, team-kit's roles, and your own agents from `~/.claude/agents/` and the project's `.claude/agents/` (looked for up to the git root). For the lead and the roles it shows the original, your personal and project additions or override, and the text that a new helper really gets from them. Claude Code's built-in types are left out: their instructions are not on disk.

- Adding to or overriding the lead or a role writes the files described in "Tweaking the prompts"; deleting that file brings the original back. The plugin's own files are never written. The lead's file also holds your Settings answers.
- Your own agents are plain Claude Code agent files. Create, change or delete them here: a name has only lowercase letters, digits and hyphens (at most 40), a file at most 64 KB. A change rewrites only the lines that differ, so fields the page doesn't know stay as they are. A file that is a link, read-only or not UTF-8 is shown but not changed.
- A deleted agent, and a change of yours that you remove, is kept in `~/.claude/team-kit/deleted-agents/`. For a week the page offers an Undo for the last one of each agent, per scope, in any tab; after an Undo the copy moves to `put-back/` in that folder.
- These files steer agents, so a write needs the page's own token and must come from the page itself: other sites, other local apps and a page in the side window are refused. A save names the version it read; if the file changed meanwhile, nothing is written and you get the present text.

## Projects

A project has a name, a goal, instructions for everyone on it, a team, and places: folders on this computer or on another machine. Who installs the plugin starts with none. Make and change them on the Agents page; this is what is kept and what it does.

**Kept** in `~/.claude/team-kit/projects/<id>/`, never in the project's own folder:

- `project.json`: name, goal, places (`{"machine": "local", "path": "~/shop"}`; another machine by its name), who is left out, the order in the list.
- `instructions.md`: the project's instructions.
- `lead.md`, `<role>.md`: changes for this project only, in the format of "Tweaking the prompts": added, or `mode: replace`. An own agent of yours can be changed here the same way.
- `agents/<name>.md`: members added in this project, as Claude Code agent files.

**The team follows the template**: team-kit's roles, your changes to them for all projects, and your own agents in `~/.claude/agents/`. A later change there reaches every project, except what a project changed itself.

**When it counts.** A session that starts in a project's place on this computer, or in a folder under it, gets the project. Links and `~` are followed; with one place inside another, the longest wins; two projects can't have the same place. Everywhere else a session gets exactly what it gets without projects. A project without a place on this computer is only kept for now: a Lead of its own that could work elsewhere doesn't exist yet, and saving a project starts nothing.

**What it gets.** The order is: the plugin's text, your changes for all projects, the project's changes, its goal and instructions, then what the folder's own `.claude/team-kit/` says. The goal and instructions go to the lead and to each member of the team. The lead also gets the list of who was added and who was left out. Who is left out can't be started in a session of that project: the try is refused, and says that you can switch the member on again on the Agents page. One that already runs goes on. Added members can be started as `team-kit:<name>`, with their description, model, tools and instructions; other fields of such a file are not used. The lead's part and the list of added members are read when a session starts; the rest each time a helper starts.

**Safe.** Writes go through the same checks, lock and versions as the agents. What you take away, a whole project too, is kept in `~/.claude/team-kit/deleted-agents/` and can be put back. A `project.json` that is damaged, or made by a newer team-kit, is never written over or guessed at: the project is not used, the page says so, and a session shows a short message.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install team-kit --marketplace tetrixdev/team-kit
```

Answer `y` to add the marketplace, then pick a scope (user scope makes it active in every session).

From a shell:

```
claude plugin install team-kit --marketplace tetrixdev/team-kit
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `tetrixdev/team-kit`, then Add plugin.

You get the `main` branch. New work lands on `dev` first and goes to `main` as a release.

## Credits

Logos: [Font Awesome Free](https://fontawesome.com) 7.3.1 by Fonticons, Inc.: icons CC BY 4.0, fonts SIL OFL 1.1, code MIT (`vendor/fontawesome/LICENSE.txt`).
