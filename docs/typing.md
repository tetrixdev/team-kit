# Writing to Claude on the page

The text box under the lead's chat sends what the person writes to this session's Claude. This page is the contract between its three parts, for anyone who changes one of them or writes another page server.

```
page (static/js/say.js) --POST /api/say--> page server (orgchart.py) <--POST /api/say-plugin, long poll-- plugin (hooks/register.ts) --> $.prompt.submit
page <--event `say`, and `say` on conversation rows-- page server
```

## What such a message is, and is not

The plugin calls `$.prompt.submit({ text, asUser: true, wait: false })`. Checked in a real session:

- Claude idle: a turn of its own; the model reads the bare text.
- Claude working: read after the tool calls under way, as "The user sent a new message while you were working", as for Enter in the terminal.
- A press of Esc in the terminal before it was read removes it from the queue: the page says so and keeps the text.

It does **not** count as:

- **the person's permission.** Claude Code keeps where it came from (`origin: plugin team-kit`) and the turn is not one of the person's. A "yes, delete it" written here is read by Claude, but auto mode's safety check does not take it as consent. The API's `consent` field would need a press or an answer inside Claude Code, which a web page can't give, so it is not used. Don't: any program of the same user can reach the page server.
- an answer to an open permission prompt or question in the terminal. The message waits behind it.
- a command: text that starts with `/` is refused by Claude Code. `@file` and pictures are not expanded.

The page says the first two under the box.

## Helpers

The box is there for the lead only. `$.session.send({ to: { agentId } })` would reach a helper, but as a message from another agent, not from the person, and to a finished helper it starts that helper again.

## Promises

- Only the session the server was started for gets text.
- A message has an id made by the page. The server takes an id once, so a request sent again is not a second message.
- At most once: the plugin takes a message first and submits it then. If the plugin is reloaded in between, the message becomes `unsure`; only the person sends it again.
- Not picked up within 60 s: it failed, and will not arrive later.
- The list is kept in `~/.cache/team-kit/say/<session>-<port>.json` (mode 600, folder 700), so a restart of the server loses nothing. Texts leave it once they arrived.
- Never in a log or an address.

## Who may call

Both endpoints: `Host` is this server (as every endpoint), `Content-Type: application/json`, no foreign `Origin` or `Sec-Fetch-Site`, header `X-Team-Kit-Token` with the page's write token, and the other end of the connection belongs to the same user of the computer or root (read from `/proc/net/tcp`; where that does not exist it is not checked). Else 403 (404 for a wrong type or host). `/api/say-plugin` also wants `X-Team-Kit-Plugin: 1` and refuses any request with an `Origin`. Bodies over 12 x 32000 + 4096 bytes are not read.

In remote mode (`/team-chart remote`) the owner's own tailnet devices can write too, as they can use the page's other write endpoints.

The side window's page can't send, and can't take the keyboard either (`static/js/guard.js`, for every text field of the page, Agents, projects and Settings too). For about 5 s after a click in it, a script there may call `focus()` at any time and would get what is typed next; `inert` doesn't stop that. So:

- A press or the first key in a text field uses that right up in all frames (`navigator.share()` with nothing to share: always refused, no window).
- While a text field has the focus, a clear layer lies over the shown page. Only a press there hands the keyboard over, not the mouse passing by. For Claude's own HTML the press and the wheel are passed on through `panereader.js`, as events a script made: a link opens and a button works, but what a browser allows only after a real press (a pop-up, full screen), a drag and a chosen caret position need a second press. A web page (`url`) gets neither: one press hands it over, then it scrolls and clicks.
- If the shown page gets the focus all the same, it is hidden, keeps running and keeps what is in it; the page says so, with "Show it again". If it takes the focus even then, it is removed, and Reload starts it anew (what was in it is gone). This is the only protection where the browser has no `navigator.share` (Firefox, Chrome on Linux); a letter typed in the very moment of the change, some milliseconds, can be lost there or reach the shown page.

The shown page can't open a dialog either (its frame has no `allow-modals`), as that would take the keys: in it `alert()` and `print()` do nothing, `confirm()` answers no, `prompt()` gives nothing, and there is no warning before leaving a page with unsaved input. For Claude's own HTML the page says once that a dialog was refused; for a web page (`url`) it can't know. In a tab of its own a shown page has its dialogs. The server's `PANE_CSP` still names `allow-modals` for that.

Known limit: a script in the shown page that never pauses, such as `focus()` in an endless loop, can make the browser stop answering. A page can't stop another page's script; close the browser tab then.

Another tab or window, a browser dialog and Tab don't hide it. A screen reader that moves into the shown page without a key can't be told from a script: the page is hidden, and the button is announced.

## POST /api/say (the page)

Request, one of:

```json
{"id": "<session>", "msg": "<16-64 of A-Za-z0-9->", "text": "..."}
{"id": "<session>", "msg": "...", "act": "retry"}
{"id": "<session>", "msg": "...", "act": "drop"}
```

`retry`: a `failed` or `unsure` message waits again; else nothing changes. `drop`: takes back a `queued`, `failed` or `unsure` one; an unknown id is fine. A known `msg` with a text changes nothing and is answered as a success.

The text: `\r\n` and `\r` become `\n`, control characters go, it is trimmed as JavaScript does (U+FEFF too); refused when empty, over 32000 characters or starting with `/`, and while 20 messages are on their way.

Answer, status 200: `{"ok": true, "say": <view>}` or `{"ok": false, "error": "<for the person>", "say": <view>}` (no `say` when the request itself was wrong).

## The view: event `say` on /api/events

Sent on connect and at every change.

```json
{"id": "<session>", "own": false}
{"id": "<session>", "own": true, "on": true, "claude": {"status": "busy|waiting|idle", "for": "permission prompt"}, "max": 32000,
 "items": [{"id": "<msg>", "text": "...", "state": "queued", "why": null, "t": 1797957096.1}]}
```

`own`: the server belongs to this session. `on`: the plugin listens now, or did up to 6 s ago (also the first 6 s of a server). `claude`: what the plugin last said, or null.

| state | meaning | next |
|---|---|---|
| `queued` | waits for the plugin | `taken`; `failed` after 60 s |
| `taken` | Claude Code has it, not read yet | `in`, `failed` (`why`), `unsure` (also when the plugin does not listen any more, `on` false) |
| `unsure` | taken by a copy of the plugin that is gone, and not in the log | `in`, `queued` (retry), `taken` (the plugin names it in `open`) |
| `in` | arrived; leaves the list after 30 s | |
| `failed` | did not arrive; `why` is for the person | `queued` (retry) |

A `taken`, `unsure` or `in` message is matched to the first unused row in the session's log that is from this plugin (`origin` `{"kind": "plugin", "name": "team-kit", "asUser": true}`), not older than the take (less 1 s), with the same words (white space aside, first 4000 characters). Of messages with the same words an `in` one goes first, then `taken`, then `unsure`; and when `done` comes for a message whose row went to one the plugin never told of, the row changes hands. Such a row is a `user` row, or an `attachment` row of type `queued_command` when it was read mid-turn (`attachment.origin`, `attachment.prompt`). In `/api/conversation` for the lead the matched row carries `"say": "<msg>"`, and the page stops showing its own copy.

`queued_command` rows whose origin is `human` (typed in the terminal while Claude worked) are chat rows too.

## POST /api/say-plugin (the plugin)

Every body has `op`, `session`, `run` (a random word of this copy of the plugin) and, when known, `claude` as above. Another session: `{"ok": false, "error": "another session"}`.

| op | more | answer |
|---|---|---|
| `next` | `open`: ids taken by this copy whose end was not told | `{"ok": true, "items": ["<msg>", ...]}`: at once when something is queued, else when it comes or after 55 s (empty). A newer `next` ends an older one with `"replaced": true`. A `taken` message not in `open` becomes `unsure`: at once when another `run` took it, else 3 s after its take. An `unsure` one in `open` is `taken` again. No texts here |
| `take` | `msg` | `{"ok": true, "text": "..."}` and the message is `taken`; `{"ok": false}` when it is not `queued` |
| `done` | `msg`, `session` as at the take (a /clear may have changed it), `drop` (the reason, when it did not enter) | `{"ok": true}`; `in`, or `failed` with the reason |
| `state` | | `{"ok": true}` |

The server ends a poll within 2 s when the plugin hangs up. Idle cost: one request a minute.
