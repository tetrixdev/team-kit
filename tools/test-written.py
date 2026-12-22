#!/usr/bin/env python3
"""tools/test-written.py   What a "Thinking" bar's popup is told (written_text in orgchart.py), on made-up logs."""
import json
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import orgchart as o  # noqa: E402

T0 = o.ts("2026-01-01T00:00:00.000Z")


def row(sec, mid, block, out=None, think=None):
    u = {} if out is None else {"output_tokens": out}
    if think is not None:
        u["output_tokens_details"] = {"thinking_tokens": think}
    return {"type": "assistant", "timestamp": f"2026-01-01T00:00:{sec:02d}.000Z", "message": {"id": mid, "usage": u, "content": [block]}}


TH, NOTE, TEXT = {"type": "thinking", "thinking": ""}, {"type": "thinking", "thinking": "a note"}, {"type": "text", "text": "words"}
BASH, READ = ({"type": "tool_use", "id": n, "name": n, "input": {}} for n in ("Bash", "Read"))
D = lambda *v: dict(zip(("thinkSecs", "writeSecs", "thinkTokens", "writeTokens", "calls"), v))
CASES = [  # name, rows, from, to, expected fields
    ("thinking, then a call: one reply in two rows counts once", [row(10, "a", TH, 100, 90), row(12, "a", BASH, 100, 90)], 0, 12, {"did": D(10, 2, 90, 10, ["Bash"]), "text": "", "notes": ""}),
    ("no thinking: all writing", [row(10, "a", BASH, 100, 0)], 0, 10, {"did": D(0, 10, 0, 100, ["Bash"])}),
    ("thinking between two calls", [row(4, "a", BASH, 100, 40), row(9, "a", TH, 100, 40), row(10, "a", READ, 100, 40)], 0, 10, {"did": D(5, 5, 40, 60, ["Bash", "Read"])}),
    ("an older log without the split: time only", [row(10, "a", TH, 100), row(12, "a", BASH, 100)], 0, 12, {"did": D(10, 2, None, None, ["Bash"])}),
    ("no usage at all, with text", [row(5, "a", TEXT)], 0, 5, {"did": D(0, 5, None, None, []), "text": "words"}),
    ("a thinking block with text", [row(3, "a", TH, 50, 30), row(5, "a", NOTE, 50, 30), row(6, "a", BASH, 50, 30)], 0, 6, {"did": D(5, 1, 30, 20, ["Bash"]), "notes": "a note"}),
    ("the rest of a reply that began earlier", [row(2, "a", BASH, 50, 0), row(8, "a", READ, 50, 0)], 4, 8, {"did": None, "more": True}),
    ("nothing logged yet", [row(2, "a", BASH, 50, 0)], 4, 9, {"did": None, "more": False}),
]
bad = 0
with tempfile.TemporaryDirectory() as d:
    for i, (name, rows, a, b, want) in enumerate(CASES):
        p = Path(d) / f"{i}.jsonl"
        p.write_text("".join(json.dumps(r) + "\n" for r in rows))
        o.agent_log = lambda sid, aid, p=p: p
        got = o.written_text("s", "lead", T0 + a, T0 + b)
        if any(got[k] != v for k, v in want.items()):
            bad += 1
            print(f"  FAIL  {name}: {got}")
print(f"{len(CASES) - bad} of {len(CASES)} thinking popup cases pass")
sys.exit(bad > 0)
