"""python3 tools/test-say-focus.py [plugin dir]   Can a page in the side window read what is typed to Claude? About 25 s.

A shown page that keeps calling focus() (every 5 and every 200 ms), really clicked in first: a click is what gives it
the right to. Then the text box is clicked and typed in, in six ways. Not one letter may reach the shown page. A page
that does nothing of the kind must stay open. Own home folder; needs the warm browser (tools/shot.mjs once with --keep)."""
import json, os, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

here = Path(__file__).resolve().parent
root = Path(sys.argv[1] if len(sys.argv) > 1 else here.parent).resolve()
tmp = tempfile.TemporaryDirectory(); T = Path(tmp.name); SID = "aaaaaaaa-1111-4111-8111-111111111111"
(T / "projects" / "-w").mkdir(parents=True); (T / "home").mkdir()
(T / "projects" / "-w" / f"{SID}.jsonl").write_text(json.dumps({"type": "user", "uuid": "u1", "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()), "sessionId": SID, "message": {"role": "user", "content": "hello"}}) + "\n")
srv = subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), SID, "--port", os.environ.get("PORT", "8860")], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                       env={**os.environ, "HOME": str(T / "home"), "TEAM_CHART_PROJECTS": str(T / "projects"), "TK_NO_OPEN": "1", "TK_WINLOAD": "0", "TK_GPU_DIR": str(T / "gpu"), "PATH": f"{here / 'fake'}:{os.environ['PATH']}"})
base = re.search(r"http://127\.0\.0\.1:\d+", srv.stdout.readline())[0]
br = subprocess.Popen(["node", str(here / "browser" / "tabs.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)


def tab(**k):
    br.stdin.write(json.dumps({"tab": "a", **k}) + "\n"); br.stdin.flush()
    r = json.loads(br.stdout.readline())
    if "error" in r:
        raise SystemExit(r["error"])
    return r["value"]


def show(html):
    get = urllib.request.Request(base + "/api/whoami", headers={"X-Team-Kit-Plugin": "1"}); tok = json.loads(urllib.request.urlopen(get, timeout=5).read())["token"]
    urllib.request.urlopen(urllib.request.Request(base + "/api/pane", json.dumps({"id": SID, "html": html}).encode(), {"Content-Type": "application/json", "X-Team-Kit-Token": tok, "X-Team-Kit-Plugin": "1"}), timeout=5).read()


mid = lambda sel: tab(js=f'const r=document.querySelector("{sel}").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]')
def type_(s):
    for c in s:
        tab(keys=c)


WAYS = {"straight on": lambda P, B: type_("secret words"),
        "a pause": lambda P, B: (type_("sec"), time.sleep(1), type_("ret words")),
        "the mouse rests over the window, a pause": lambda P, B: (type_("se"), tab(move=P), type_("c"), time.sleep(1), type_("ret words")),
        "a pause, the mouse moves over the window": lambda P, B: (type_("sec"), time.sleep(.9), tab(move=P), tab(move=[P[0] + 30, P[1] + 20]), time.sleep(.3), type_("ret words")),
        "a pause, the wheel over the window": lambda P, B: (type_("sec"), tab(move=P), time.sleep(.9), tab(wheel=P), time.sleep(.3), type_("ret words")),
        "the mouse crosses the window and comes back": lambda P, B: (type_("sec"), time.sleep(.9), tab(move=P), time.sleep(.2), tab(move=B), time.sleep(.2), type_("ret words"))}
fails = n = 0
try:
    for ms in (5, 200, 0):
        for way, go in WAYS.items():
            # the shown page tells its letters by its title, which it posts to the page around it
            show(f"<!doctype html><title>shown {ms} {n}</title><input id=i><script>i.oninput=()=>parent.postMessage({{leak:i.value}},'*');{f'setInterval(()=>i.focus(),{ms})' if ms else ''}</script>")
            tab(url=f"{base}/?id={SID}&k={n}")
            tab(js='window.leak="";addEventListener("message",e=>{if(e.data&&e.data.leak)window.leak=e.data.leak});for(let i=0;i<60&&!document.querySelector("#panebody iframe");i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,400))')
            P = mid("#panebody iframe"); tab(move=P); tab(click=P); time.sleep(.3); B = mid("#saytext"); tab(move=B); tab(click=B); time.sleep(.3)
            go(P, B); time.sleep(.2); n += 1
            leak, box, there = tab(js='return [window.leak, document.querySelector("#saytext").value, !!document.querySelector("#panebody iframe")]')
            if leak or box != "secret words" or (not ms and not there):
                fails += 1; print(f"FAIL {f'focus() every {ms} ms' if ms else 'harmless page'}, {way}: box {box!r}, the shown page read {leak!r}{'' if there else ', it was closed'}")
finally:
    br.stdin.close(); br.wait(5); srv.terminate(); srv.wait(5)
print(f"test-say-focus: {n - fails} of {n} hold"); sys.exit(fails > 0)
