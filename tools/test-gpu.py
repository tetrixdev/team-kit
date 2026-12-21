"""python3 tools/test-gpu.py [plugin dir]   The guard around nvidia-smi (GPU_SH in orgchart.py), about 14 s.
Only ever runs tools/fake/nvidia-smi, with its own state folder and its own fake /proc."""
import os, pathlib, runpy, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
here = pathlib.Path(__file__).resolve().parent
T = pathlib.Path(tempfile.mkdtemp(prefix="tk-gpu-"))
os.environ.update(PATH=f"{here / 'fake'}:{os.environ['PATH']}")
m = runpy.run_path(str(pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else here.parent) / "orgchart.py"), run_name="test")
errs = []


def need(c, what):
    if not c: errs.append(what)


def use(name, **env):
    d = T / name; (d / "proc").mkdir(parents=True)
    os.environ.update(TK_GPU_DIR=str(d), TK_GPU_PROC=str(d / "proc"), FAKE_LOG=str(d / "log"), FAKE_GPU=env.get("gpu", ""))
    return d


def runs(d): return len((d / "log").read_text().split()) if (d / "log").exists() else 0
def check(): t = time.time(); r = m["check_machine"]({}); return r, time.time() - t
def state(d): return [int(x) for x in (d / "gpu.state").read_text().split()]


# works
d = use("ok"); r, s = check()
need(r["gpus"] and r["gpus"][0]["util"] == 42 and not r.get("gpuError"), f"a working card: {r}")
need(m["gpu_procs"]() == {123: (456.0, None)}, "gpu_procs with a working card")
# an old nvidia-smi in state D, found by name: none is started; once it is gone, 60 s, then longer
d = use("stuck"); p = d / "proc" / "77"; p.mkdir()
(p / "comm").write_text("nvidia-smi\n"); (p / "stat").write_text("77 (nvidia-smi) D " + " ".join(["0"] * 40) + "\n")
r, s = check(); time.sleep(.3); r, s = check()
need(runs(d) == 0, f"stuck one in /proc: {runs(d)} started")
need(r.get("gpuError") == "the graphics card doesn't answer" and r["cpu"] is not None and r["disk"], f"stuck one in /proc: {r}")
(p / "comm").write_text("other\n"); check(); time.sleep(.3); a = state(d)
need(runs(d) == 0 and 50 <= a[0] - time.time() <= 61 and a[1:] == [1, 0], f"after it is gone: {a}")
(d / "gpu.state").write_text("0 30 1\n"); check(); time.sleep(.3); a = state(d)
need(590 <= a[0] - time.time() <= 601, f"longest wait: {a}")
(d / "gpu.state").write_text("0 3 0\n"); r, s = check(); need(r["gpus"] and state(d) == [0, 0, 0], "an answer resets the wait")
# hangs and ignores TERM: 4 servers' worth of checks at once start one, and none of them waits
d = use("hang", gpu="hang"); t0 = time.time()
with ThreadPoolExecutor(8) as ex:
    got = [f.result() for f in [ex.submit(check) for _ in range(4)]]
    list(ex.map(lambda _: m["gpu_procs"](), range(4)))
need(runs(d) == 1, f"hanging: {runs(d)} started at once")
need(max(s for _, s in got) < 3, f"hanging: a check took {max(s for _, s in got):.1f} s")
need(all(r["cpu"] is not None and r["disk"] and not r["gpus"] for r, _ in got), "hanging: the rest of the check")
while time.time() - t0 < 12 and not (d / "gpu.state").exists(): time.sleep(.2)  # KILL after 9 s, then the wait
r, s = check(); need(runs(d) == 1 and r.get("gpuError") == "the graphics card doesn't answer", f"after the hang: {runs(d)} started, {r.get('gpuError')}")
subprocess.run(["rm", "-rf", str(T)])
print("\n".join(errs) if errs else "one nvidia-smi at a time, the checks never wait for it")
sys.exit(bool(errs))
