#!/usr/bin/env python3
"""The guard around winload.ps1, with a fake (tools/fake/winload): no Windows process is started."""
import json, os, subprocess, sys, tempfile, time
from pathlib import Path
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent)); sys.dont_write_bytecode = True
import orgchart as o
W, bad, n = o.WinLoad, 0, 0
W.command = classmethod(lambda cls: [str(here / "fake" / "winload")])
W.ANSWER = 0.6


def ok(what, good):
    global bad, n
    bad += not good; n += 1
    if not good:
        print("  FAIL", what)


def fresh(d, mode):
    W.end()
    if W.lock_fd is not None:
        os.close(W.lock_fd)
    W.lock_fd = W.thread = None
    W.DIR = Path(d) / mode; W.DIR.mkdir()
    os.environ.update(FAKE_WIN=mode, FAKE_LOG=str(W.DIR / "log"))


starts = lambda: len((W.DIR / "log").read_text().split())
state = lambda: json.loads((W.DIR / "winload.state").read_text())
with tempfile.TemporaryDirectory() as d:
    code = "import sys; sys.path.insert(0, sys.argv[1]); import orgchart as o; print(o.WinLoad.ON)"
    on = lambda **e: subprocess.run([sys.executable, "-B", "-c", code, str(here.parent)], capture_output=True, text=True, timeout=8, env={**{k: v for k, v in os.environ.items() if k != "TK_WINLOAD"}, **e}).stdout.strip()
    ok("on by default, off with TK_WINLOAD=0", (on(), on(TK_WINLOAD="0")) == ("True", "False"))
    fresh(d, "ok")
    a = W.latest(); b = W.latest()
    ok("values", o.activity(a, b, 150) == {"diskIO": {"busy": 50.0, "read": 10.0, "write": 20.0}, "net": {"in": 100.0, "out": 1.0, "link": 1000}})
    ok("one process for many samples", starts() == 1)
    code = "import sys,os; sys.path.insert(0, sys.argv[1]); import orgchart as o; from pathlib import Path; o.WinLoad.DIR = Path(sys.argv[2]); o.WinLoad.command = None; print(o.WinLoad.latest()['clock'], o.WinLoad.proc)"
    other = subprocess.run([sys.executable, "-B", "-c", code, str(here.parent), str(W.DIR)], capture_output=True, text=True, timeout=8)
    ok("a second server reads the first one's sample: " + other.stdout + other.stderr[-200:], other.stdout.strip() == "20.0 None" and starts() == 1)
    pid = W.proc.pid; W.end()
    ok("the end of stdin ends it", W.proc is None and not os.path.exists(f"/proc/{pid}"))

    fresh(d, "hang")
    W.latest(); W.thread.join(8); pid = W.proc.pid
    t = time.time(); W.latest(); ok("a check does not wait for a hang", time.time() - t < 1.3)
    W.thread.join(8)
    ok("a hung one is stopped", not os.path.exists(f"/proc/{pid}"))
    ok("10 minutes of quiet", 590 < state()[0] - time.time() <= 600 and state()[1] == 1)
    for _ in range(5):
        W.latest(); W.thread.join(8)
    ok("no new one in that time", starts() == 1)

    W.DIR = Path(d) / "stays"; W.DIR.mkdir(); os.environ.update(FAKE_WIN="hang", FAKE_LOG=str(W.DIR / "log"))
    real, o.kill_group = o.kill_group, lambda pid: None  # one that can't be killed (state D)
    W.latest(); W.latest(); W.thread.join(8)
    for _ in range(4):
        (W.DIR / "winload.state").unlink(missing_ok=True); W.latest(); W.thread.join(8)
    ok("one that can't be ended blocks every new one", starts() == 1 and W.proc is not None)
    o.kill_group = real; real(W.proc.pid); W.proc.wait(5)

    for mode, low, high in (("busy", 50, 60), ("dead", 590, 600)):
        fresh(d, mode)
        ok(mode + ": no value", W.latest() is None)
        W.thread.join(8)
        ok(mode + ": pause", low < state()[0] - time.time() <= high and starts() == 1)
        W.latest(); W.thread.join(8); ok(mode + ": quiet", starts() == 1)
    W.end()
print("FAIL" if bad else f"{n} cases with a fake Windows")
sys.exit(bool(bad))
