"""python3 tools/test-gpu.py [plugin dir]   The guard around nvidia-smi (GPU_SH in orgchart.py), about 2.5 s.
       python3 tools/test-gpu.py --judge     tests this test: three broken guards, each must fail
Only ever runs tools/fake/nvidia-smi, with its own state folder and its own fake /proc. The product runs
unchanged: its `sleep`, `timeout` and `flock -w` are stand-ins (first on PATH, only here) that call the real
one with the time divided by the case's speed. Times here are in the guard's seconds. Each case is a
process of its own, side by side."""
import os, pathlib, runpy, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
here = pathlib.Path(__file__).resolve().parent
arg = sys.argv[1] if len(sys.argv) > 1 else str(here.parent)
if arg == "--judge":
    src = (here.parent / "orgchart.py").read_text()
    broken = {"no lock": ("if ! flock -w 2 9; then", "if false; then"),
              "a stuck one is ignored": ("h=$(g_hung); g_state", "h=; g_state"),
              "waits for the card": ('g_ask "$@") </dev/null >/dev/null 2>&1 &', 'g_ask "$@") </dev/null >/dev/null 2>&1')}
    missed = 0
    for name, (a, b) in broken.items():
        assert src.count(a) == 1, f"the guard changed, no single place to break it: {name}"
        with tempfile.TemporaryDirectory(prefix="tk-gpu-judge-") as d:
            (pathlib.Path(d) / "orgchart.py").write_text(src.replace(a, b))
            p = subprocess.run([sys.executable, "-B", __file__, d], capture_output=True, text=True, timeout=60)
        good = p.returncode == 1 and p.stdout.strip() and not p.stderr; missed += not good
        print(f"{'caught' if good else 'MISSED'}  {name}: {(p.stdout + p.stderr).strip()}")
    sys.exit(bool(missed))

T = pathlib.Path(tempfile.mkdtemp(prefix="tk-gpu-"))
(T / "bin").mkdir()
DIV = 'div() { case $1 in *[!0-9]*) q=$1;; *) q=$(($1 * 1000 / TK_SPEED)); q=$((q / 1000)).$(printf %03d $((q % 1000)));; esac; }\n'
for tool, body in {
    "sleep": 'div "$1"; exec REAL "$q"',
    # (the guard's `timeout -k 1 1 true` only asks whether -k exists: that one keeps its time)
    "timeout": 'for a; do [ "$a" = true ] && exec REAL "$@"; done\n'
               'if [ "$1" = -k ]; then div "$2"; k=$q; div "$3"; shift 3; exec REAL -k "$k" "$q" "$@"; fi\ndiv "$1"; shift; exec REAL "$q" "$@"',
    "flock": 'if [ "$1" = -w ]; then div "$2"; shift 2; exec REAL -w "$q" "$@"; fi\nexec REAL "$@"',
}.items():
    f = T / "bin" / tool; f.write_text("#!/bin/sh\n" + DIV + body.replace("REAL", shutil.which(tool)) + "\n"); f.chmod(0o755)
os.environ["PATH"] = f"{T / 'bin'}:{here / 'fake'}:{os.environ['PATH']}"
m = runpy.run_path(str(pathlib.Path(arg) / "orgchart.py"), run_name="test")
errs, speed = [], 1
NO = "the graphics card doesn't answer"


def need(c, what):
    if not c: errs.append(what)


def runs(d): return len((d / "log").read_text().split()) if (d / "log").exists() else 0
def check(): t = time.time(); r = m["check_machine"]({}); return r, (time.time() - t) * speed


def state(d, want=lambda s: True, limit=3):
    """gpu.state once it is as wanted (the guard writes it in the background), or as it is after `limit` real seconds."""
    end = time.time() + limit
    while True:
        s = [int(x) for x in (d / "gpu.state").read_text().split()] if (d / "gpu.state").exists() else []
        if s and want(s) or time.time() > end: return s
        time.sleep(.02)


def ok(d):
    r, _ = check()
    need(r["gpus"] and r["gpus"][0]["util"] == 42 and not r.get("gpuError"), f"a working card: {r}")


def procs(d):
    need(m["gpu_procs"]() == {123: (456.0, None)}, "gpu_procs with a working card")


def reset(d):
    (d / "gpu.state").write_text("0 3 0\n"); r, _ = check()
    need(r["gpus"] and state(d, lambda s: s == [0, 0, 0]) == [0, 0, 0], "an answer resets the wait")


def stuck(d):  # an old nvidia-smi in state D, found by name: none is started; once it is gone, 60 s, then longer
    p = d / "proc" / "77"; p.mkdir()
    (p / "comm").write_text("nvidia-smi\n"); (p / "stat").write_text("77 (nvidia-smi) D " + " ".join(["0"] * 40) + "\n")
    check(); a = state(d, lambda s: s[2] == 1); r, _ = check()
    need(runs(d) == 0 and a == [0, 0, 1], f"stuck one in /proc: {runs(d)} started, state {a}")
    need(r.get("gpuError") == NO and r["cpu"] is not None and r["disk"], f"stuck one in /proc: {r}")
    (p / "comm").write_text("other\n"); check(); a = state(d, lambda s: s[1:] == [1, 0])
    need(runs(d) == 0 and a[1:] == [1, 0] and 50 <= a[0] - time.time() <= 61, f"after it is gone: {runs(d)} started, state {a}")
    (d / "gpu.state").write_text("0 30 1\n"); check(); a = state(d, lambda s: s[1:] == [31, 0])
    need(a[1:] == [31, 0] and 590 <= a[0] - time.time() <= 601, f"longest wait: {a}")


def hang(d):  # hangs and ignores TERM: 4 servers' worth of checks at once start one, and none of them waits
    os.environ["FAKE_GPU"] = "hang"; t0 = time.time()
    plain = m["MACHINE_SH"].replace("\ngpu_start machine", "\n: machine")  # the same check that never asks the card
    def bare(): t = time.time(); m["run_cmd"](["sh", "-s"], 20, stdin=plain); return (time.time() - t) * speed
    with ThreadPoolExecutor(8) as ex:
        asked = [ex.submit(f) for _ in range(4) for f in (check, bare)]
        got = [f.result() for f in asked[::2]]; base = max(f.result() for f in asked[1::2])
        list(ex.map(lambda _: m["gpu_procs"](), range(4)))
    need(runs(d) == 1, f"hanging: {runs(d)} started at once")
    # 3 s; on a busy machine what the check without the card takes at the same moment, half as much again and 1 s
    need(max(s for _, s in got) < max(3, base * 1.5 + 1), f"hanging: a check took {max(s for _, s in got):.1f} s, without the card {base:.1f} s")
    need(all(r["cpu"] is not None and r["disk"] and not r["gpus"] for r, _ in got), "hanging: the rest of the check")
    state(d, limit=t0 + 12 / speed + 1 - time.time())  # KILL after 9 s, then the wait
    r, _ = check(); need(runs(d) == 1 and r.get("gpuError") == NO, f"after the hang: {runs(d)} started, {r.get('gpuError')}")


# speed 1 where an answer has to arrive within the guard's 1 s: faster, a busy machine fails it
kids = {}
for case, speed in ((ok, 1), (procs, 1), (reset, 1), (stuck, 5), (hang, 5)):
    d = T / case.__name__; (d / "proc").mkdir(parents=True)
    pid = os.fork()
    if not pid:
        os.environ.update(TK_GPU_DIR=str(d), TK_GPU_PROC=str(d / "proc"), FAKE_LOG=str(d / "log"), FAKE_GPU="", TK_SPEED=str(speed))
        try: case(d)
        except BaseException as e: errs.append(f"{case.__name__}: {e!r}")
        (d / "errs").write_text("\n".join(errs)); os._exit(0)
    kids[case.__name__] = pid
for name, pid in kids.items():
    os.waitpid(pid, 0)
    f = T / name / "errs"; e = f.read_text() if f.exists() else f"{name}: ended without a result"
    if e: errs.append(e)
shutil.rmtree(T, ignore_errors=True)
print("\n".join(errs) if errs else "one nvidia-smi at a time, the checks never wait for it")
sys.exit(bool(errs))
