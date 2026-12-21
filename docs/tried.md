# Tried

Ideas tried on the org chart page, with what happened and why they stayed or went.

## Timeline view (December 2026)

- **Segments from log timestamps, as a small state machine** (stayed). Between a tool result and the model's next output it is thinking; while calls are out it has the colour of the call it waits on longest; after its turn ends it is idle. A long call keeps its own colour, no separate waiting colour.
- **Thinking after any user row** (went). Local commands such as `/voice` are user rows the model never answers, so the lead showed 37 min of thinking in a 2 h session. Now words said to an agent count as thinking only if a reply follows: 20 min, and the long stretches became idle.
- **Reading each log whole on every request** (went). A session with 83 helpers has 1.1 GB of logs: 2.5 s to read once. The logs only grow, so each file is now read from where the last read stopped and the rows that cannot matter (request copies, bookkeeping) are skipped before parsing: 0.03 s after the first read.
- **One canvas for bars and threads** (stayed). The whole run of the large session has about 15,000 segments and 480 messages; drawing lines first and bars over them gives "lines only in the gaps" for free, and hover is found by arithmetic instead of 15,000 elements.
- **Thread ends at the bar edges** (stayed): a dot where the line leaves the sender's bar, a 7 by 5 px arrowhead where it meets the receiver's, both in the gap so they never cover a segment.
- **Thread hit area**: 44 px wide along the line in the gaps between rows, or 8 px around its dot or arrowhead. Over a bar the bar wins, so segments stay hoverable under dense threads.
