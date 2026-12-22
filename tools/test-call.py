#!/usr/bin/env python3
"""tools/test-call.py   Is a voice call open? What the header (Summary) and the chat (Conversation)
make of the rows '/voice call' and '/voice hangup' leave in a log. Exit 0 = all pass."""
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import orgchart  # noqa: E402

START, END, NOT_ON = "Started a call with Claude.", "Ended the call.", "Not on a call. Run /voice call to start one."
S, E = "Call started", "Call ended"
CASES = [  # name, rows, open?, the row 'since' comes from (None: no call seen), the chat's notes
    ("started", [START], True, 0, [S]),
    ("ended", [START, END], False, 1, [S, E]),
    ("ended by voice, then a hangup", [START, NOT_ON], False, 1, [S, E]),
    ("a second hangup adds nothing", [START, NOT_ON, NOT_ON], False, 1, [S, E]),
    ("hangup after a normal end", [START, END, NOT_ON], False, 1, [S, E]),
    ("hangup without any call", [NOT_ON], False, None, []),
    ("a new call after one without an end", [START, START], True, 1, [S, S]),
    ("a new call after a late hangup", [START, NOT_ON, START], True, 2, [S, E, S]),
]
failed = 0
for name, rows, is_open, since, notes in CASES:
    head, chat = orgchart.Summary(), orgchart.Conversation()
    times = [f"2027-01-01T10:{i:02d}:00.000Z" for i in range(len(rows))]
    for text, when in zip(rows, times):
        row = {"type": "system", "subtype": "local_command", "timestamp": when,
               "content": f"<local-command-stdout>{text}</local-command-stdout>"}
        head.feed(row)
        chat.feed(row)
    got = (head.call, [i["text"] for i in chat.items])
    want = ({"open": is_open, "since": None if since is None else times[since]}, notes)
    if got != want:
        failed += 1
        print(f"FAIL {name}: got {got}, want {want}")
print(f"{len(CASES) - failed} of {len(CASES)} call cases pass")
sys.exit(1 if failed else 0)
