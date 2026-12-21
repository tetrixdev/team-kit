"""python3 tools/test-net.py <projects folder> [plugin dir]   The speed test and its saved maximum, about 3 s.

Starts orgchart.py with a home folder of its own against tools/speedserver.py (never the real
service): who may start a test, one at a time, the pause, the result, failures that keep the old
numbers, numbers by hand, stop, and what a request says about this computer."""
import http.client, json, os, re, socket, subprocess, sys, tempfile
from pathlib import Path

projects = Path(sys.argv[1]).resolve()
root = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).parent.parent).resolve()
sid = max(projects.glob("*/*.jsonl"), key=lambda f: f.stat().st_mtime).stem
fails, n = [], 0
tmp = tempfile.TemporaryDirectory()
# Never the real nvidia-smi nor its guard's real state, also when run by hand (check.sh sets the same); nor a PowerShell on Windows
os.environ.update(PATH=f"{Path(__file__).resolve().parent / 'fake'}:{os.environ['PATH']}", TK_GPU_DIR=str(Path(tmp.name) / "gpu"), TK_WINLOAD="0")
FILE = Path(tmp.name) / ".claude/team-kit/net.json"
FILE.parent.mkdir(parents=True)  # no checks of this machine or of Claude's usage: they have nothing to do with it
FILE.with_name("resources.json").write_text(json.dumps({"sources": [{"name": x, "disabled": True} for x in ("local", "claude")]}))
procs = []


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


def service(*args):
    p = subprocess.Popen([sys.executable, str(root / "tools/speedserver.py"), *args], stdout=subprocess.PIPE, text=True)
    procs.append(p)
    return p.stdout.readline().strip()


def free_port():  # one the system gives: from 8900 up there are only 20 to try, too few for several copies of this test
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def page(base):
    p = subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), sid, "--port", str(free_port())], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                         env={**os.environ, "HOME": tmp.name, "TEAM_CHART_PROJECTS": str(projects), "TEAM_KIT_SPEEDTEST_URL": base})
    procs.append(p)
    return int(re.search(r"127\.0\.0\.1:(\d+)", p.stdout.readline())[1])


def req(port, path, body=None, **headers):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
    c.request("GET" if body is None else "POST", path, None if body is None else json.dumps(body),
              {"Content-Type": "application/json", **{k.replace("_", "-"): v for k, v in headers.items()}})
    r = c.getresponse()
    return r.status, r.read()


def act(port, **body):
    tok = json.loads(req(port, "/api/whoami", X_Team_Kit_Plugin="1")[1])["token"]
    return json.loads(req(port, "/api/net", body, X_Team_Kit_Token=tok)[1])


def saved():
    return json.loads(FILE.read_text())


def no_pause():  # as if the tests were long ago
    d = saved(); d["tests"] = [[a - 1000, b - 1000] for a, b in d["tests"]]; FILE.write_text(json.dumps(d))


try:
    fast, stall, refuse, half = service("--mbps", "3000"), service("--mode", "stall"), service("--mode", "429"), service("--mode", "429up")
    a, b, c, d = page(fast), page(stall), page(refuse), page(half)
    need(json.loads(req(a, "/api/net")[1])["net"] is None and not FILE.exists(), "something is saved before any test")
    need(req(a, "/api/net", {"action": "test"})[0] == 403, "a test starts without the write token")
    need(json.loads(req(fast_port := int(fast.rsplit(":", 1)[1]), "/stats")[1])["requests"] == 0, "a request went out before anyone asked")

    r = act(b, action="test")
    need(r["ok"] and r["run"]["running"], f"start: {r}")
    need("already running" in act(b, action="test")["error"] and "already running" in act(a, action="test")["error"], "two tests at once")
    need(not act(b, action="set", down_mbps=5)["ok"], "numbers by hand during a test")
    r = act(b, action="stop")
    need(r["run"]["error"] == "stopped" and r["net"]["source"] is None and len(saved()["tests"]) == 1, f"stop: {r}")
    need("can start in" in act(a, action="test")["error"], "no pause after a test")

    r = act(a, action="set", down_mbps=250.5, up_mbps="")
    need(r["ok"] and r["net"]["down_mbps"] == 250.5 and r["net"]["up_mbps"] is None and r["net"]["source"] == "person", f"by hand: {r}")
    need(act(a, action="set", up_mbps=40, keep=True)["net"]["down_mbps"] == 250.5, "one number by hand clears the other")
    for bad in (-1, 0, "fast", True, 1e9, [1], float("nan")):
        need(not act(a, action="set", down_mbps=bad)["ok"], f"accepted {bad!r}")
    by_hand = saved()
    for port, words in ((c, "refused"), (d, "but the upload failed")):
        no_pause()
        r = act(port, action="test", wait=True)
        need(not r["ok"] and words in r["error"], f"{words}: {r}")
        need({**saved(), "tests": 0} == {**by_hand, "tests": 0}, f"{words}: the old numbers are gone: {saved()}")
    no_pause()
    r = act(a, action="test", wait=True)
    s = saved()
    need(r["ok"] and s["source"] == "test" and all(500 < s[k] < 3600 for k in ("down_mbps", "up_mbps")), f"a line of 3000 Mbit/s measured as {s}")
    need(len(s["tests"]) == 4 and 0 < s["tests"][-1][1] - s["tests"][-1][0] < 15, f"tests: {s['tests']}")
    stats = json.loads(req(fast_port, "/stats")[1])
    need(stats["down"] + stats["up"] < 650e6, f"used {stats['down'] + stats['up']} bytes")
    need(set(stats["headers"]) <= {"Host", "User-Agent", "Accept", "Accept-Encoding", "Content-Type", "Content-Length"}, f"headers: {stats['headers']}")
    need(re.fullmatch(r"speed-test/[\d.]+", stats["headers"].get("User-Agent", "")), f"User-Agent: {stats['headers']}")
    FILE.write_text("{broken")
    need(json.loads(req(a, "/api/net")[1])["net"] is None, "a broken file")
finally:
    for p in procs:
        p.terminate()
    for p in procs:
        p.wait()
    tmp.cleanup()
print("\n".join(fails) if fails else f"{n} speed test checks")
sys.exit(bool(fails))
