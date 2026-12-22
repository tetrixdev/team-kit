# A Rust page server: what is there, what it gives, how to split the rest

`server/` is a slice of the page server in Rust: session list, session, timeline, chat and token use, read from the logs. No crates besides the standard library. It is not used by the plugin. Port of the rest: on hold until decided.

## Measured

A frozen session (385 MB of logs, 107 helpers), files in memory, load 1.6-3 on 20 cores, medians of 5-9 starts. "First data": session list, session, timeline, the lead's chat and token use, all asked at once right after the start.

| | start to first data | processor time | memory |
|---|---|---|---|
| Python (`orgchart.py`) | 3631 ms | 4.4 s | 280 MB |
| Python, parsed state saved on disk (pickle, about 30 lines, a trial) | 349 ms | 0.77 s | 59 MB |
| Rust, nothing saved | 104 ms | 0.59 s | 24 MB |
| Rust, state saved | 18 ms | 0.02 s | 14 MB |

- Logs not in memory (a restarted computer), 2-3 runs: Python 4.2-4.3 s, Rust 206-215 ms, Rust with saved state 34-38 ms.
- The Python server also samples processes and machines from its start; the slice does not. That part of its time and memory is not Rust's gain.
- Running, with three agents writing and one page following: Python 2.3% of a core, the slice 0.2%; idle 0.3% and 0.0% (15 s each, one run). The processor use of a running server was never the problem.
- A static file (musl) is as fast as the glibc one: one file for every Linux.
- Same answers, byte for byte: 1057 of 1057 (`server/compare.py`), with and without saved state. Also with logs that grew, were cut short or replaced between two starts, and with a damaged saved file (7 answers each, 9 cases).
- What two versions cost, seen while this was made: within the hour `orgchart.py` gained a kind of chat row (words typed while Claude works), and 2 of the 1057 answers differed until it was ported too. The figures above are held against `dev` at 8c875e8.
- Known difference: a last row without its line end counts once it is complete. `/api/usage` is not compared: the slice has the token part only.

## Three ways on

1. **Python with saved state.** No new language. The first start of a session stays at 3.6 s, later ones at about 0.35 s.
2. **Python server, Rust reader.** `orgchart.py` stays the server and asks a small Rust program for what comes from the logs; without the program it reads them itself, as now. Only the reader exists twice (about 900 lines of Python), and that is what is already ported and compared. Expected 0.15-0.2 s from a cold start (Python's own start is 0.11 s); not built, not measured.
3. **All of it in Rust.** About 20 ms. As long as Python stays as the fallback, every feature exists twice and must be changed twice. Without the fallback, Python is no longer needed, but then somebody on a system without a ready file has no page.

## The rest in pieces, each checked by itself

Sizes are of `orgchart.py` as it is now. Each piece runs beside the Python server on the same made-up home folder; the test scripts named here talk HTTP and need only the server's command as a parameter. Until a piece is done, the Rust server could hand its addresses to a Python server behind it, so the page works after every step.

| Piece | Python | Checked with |
|---|---|---|
| 1. Requests: host and origin checks, token, page and static files, `/api/first`, live events, view, screenshots, quit, detach, restart on new code, typing to Claude | 900 lines | test-stop.mjs, test-say.py, test-open.py, a list of refused requests against both servers |
| 2. Side window | 470 | test-pane.py |
| 3. Processes per agent, usage history | 860 | both servers on the same recorded `/proc` samples |
| 4. Resources: machines, services, Claude usage, disk and network, speed test, scan and edit from the command line | 1810 | test-gpu.py, test-net.py, test-winload.py, test-settings.mjs |
| 5. Additions, agent files, projects (they write the person's files) | 1140 | test-agents.py, test-projects.py, test-agents-page.mjs, tools/browser |

Estimate, from the slice (about 900 lines of Python became 1,700 of Rust, some 25,000 tokens, written and byte-identical in about 15 minutes): the rest is about 5,200 lines, some 125,000 tokens of Rust, about 250,000 written with tests and corrections. For an agent: half an hour of writing at its usual speed, and with builds (16 s each), tests and second tries 2-4 hours. Pieces 4 and 5 carry the risk. macOS and Windows need a real machine to test on; that is not in the estimate.

## Getting it to people

- Most have no Rust, so ready files: Linux x86 and ARM (static), macOS ARM and x86, Windows x86; 0.7-0.9 MB each. From one Linux computer with `zig cc` as linker, Linux x86 and both macOS files link; Linux ARM and Windows did not yet (linker flags, a missing import library). Building each on its own system in GitHub Actions avoids that. Only the Linux x86 file has been run.
- Not in the repo: 4 MB more in every clone's history per release. Better: a GitHub release, and in the repo a list with the SHA-256 of each file. The first start uses Python as now and fetches the file in the background; it is used only when its sum matches. No network, an unknown system or a wrong sum: Python goes on.
- This downloads and runs a program, so it should be said in the README, and be possible to switch off.
- Unsigned files: macOS and Windows warn about programs that a browser marked as downloaded. A file fetched by a script normally carries no such mark, so it should start; macOS on ARM also wants at least an ad-hoc signature, which linkers add. Managed computers and Windows' Smart App Control can still refuse it. None of this was tried; signing costs a yearly fee at Apple.
- Python stays a requirement in ways 1 and 2, and in 3 as long as it is the fallback.
