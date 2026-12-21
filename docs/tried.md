# Tried

Ideas tried on the org chart page, with what happened and why they stayed or went.

## Timeline view (December 2026)

- **Segments from log timestamps, as a small state machine** (stayed). Between a tool result and the model's next output it is thinking; while calls are out it has the colour of the call it waits on longest; after its turn ends it is idle. A long call keeps its own colour, no separate waiting colour.
- **Thinking after any user row** (went). Local commands such as `/voice` are user rows the model never answers, so the lead showed 37 min of thinking in a 2 h session. Now words said to an agent count as thinking only if a reply follows: 20 min, and the long stretches became idle.
- **Reading each log whole on every request** (went). A session with 83 helpers has 1.1 GB of logs: 2.5 s to read once. The logs only grow, so each file is now read from where the last read stopped and the rows that cannot matter (request copies, bookkeeping) are skipped before parsing: 0.03 s after the first read.
- **One canvas for bars and threads** (stayed). The whole run of the large session has about 15,000 segments and 480 messages; drawing lines first and bars over them gives "lines only in the gaps" for free, and hover is found by arithmetic instead of 15,000 elements.
- **Thread ends at the bar edges** (stayed): a dot where the line leaves the sender's bar, a 7 by 5 px arrowhead where it meets the receiver's, both in the gap so they never cover a segment.
- **Thread hit area**: 44 px wide along the line in the gaps between rows, or 8 px around its dot or arrowhead. Over a bar the bar wins, so segments stay hoverable under dense threads.

## Setup in the page, and additions editor (December 2026)

- **Timeline chat as a fixed right column** (stayed): the drawer element itself becomes a 360 px column under the header in Timeline view, following the call or the lead; a bar or thread click switches it, "Back to the lead/call" returns. Label and stats columns narrowed (180/112 px) so the bars keep ~550 px at 1270 px wide.
- **Setup wizard as a page panel instead of a chat** (stayed): the chat wizard needed several turns and folded text; the panel shows all questions, the exact file text and path live, and writes only on Save. `/team-kit:setup` now only opens it (show_in_chart 'setup'; a new tab gets `&panel=setup`).
- **Writes guarded by token + Host check** (stayed): JSON Content-Type alone stops cross-site form posts, but a DNS-rebinding page would be same-origin; so every request must name 127.0.0.1/localhost and this port, and tweak reads/writes need a per-server random token that only the served page carries. Names are checked against lead + agents/*.md; the client never sends a path.
- **Stale-write check** (stayed): the page sends the hash of the file it saw; a file changed since is not overwritten.
- **mkstemp + os.replace** made files 0600 (went): now chmod to the umask default before the rename.
- **Page server survives plugin reloads** (stayed): a reload ends the plugin's children, so the person's tab showed "connection refused". The server now detaches itself (`--detach`: fork, setsid, stdio to /dev/null) after printing its link; the plugin first asks ports 8765-8784 `/api/whoami` for a server of its session and reuses it. It ends by `/api/quit` (token, which whoami gives only to a request with the plugin's header; Host check and no CORS keep pages out) from `session.end` unless the reason is `unload`, by `/team-chart stop`, or after 12 h of unchanged session logs. Checked: the starter exits in 0.08 s and the server runs on in its own session; `claude -p --session-id U /team-chart` reused a server pre-started for U and stopped it at session end. Not checked: a real `/reload-plugins` in an interactive session.
