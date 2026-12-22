"""python3 tools/test-say.py [plugin dir]   Writing to Claude on the page: the page server's side (docs/typing.md), about 8 s.

Starts orgchart.py with a home and a session of its own; this test plays the page and the plugin, and writes the
rows Claude Code would write in the session's log. The same with a real Claude Code: tools/test-say-live.sh.
Three parts, each with a server of its own, run side by side: they wait for the server's own time limits (3, 6 and 2 s)."""
import http.client, json, os, re, socket, subprocess, sys, tempfile, threading, time, uuid
from datetime import datetime, timezone
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent).resolve()
fails, n = [], 0
PART = os.environ.pop("TK_SAY_PART", "")
if not PART:
    ps = [subprocess.Popen([sys.executable, __file__, str(root)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env={**os.environ, "TK_SAY_PART": x}) for x in "123"]
    outs = [(p.communicate()[0].strip(), p.returncode) for p in ps]; bad = [f"part {i}: {o or 'said nothing'}" for i, (o, rc) in enumerate(outs, 1) if rc or not o.isdigit()]
    print("\n".join(bad) if bad else f"{sum(int(o) for o, _ in outs)} checks of writing to Claude on the page"); sys.exit(bool(bad))


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


tmp = tempfile.TemporaryDirectory(); T = Path(tmp.name)
SID, OTHER = str(uuid.uuid4()), str(uuid.uuid4())
proj = T / "home" / ".claude" / "projects" / "-work"; proj.mkdir(parents=True)
now = lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
LOG = proj / f"{SID}.jsonl"


def row(text, mid=False, origin={"kind": "plugin", "name": "team-kit", "asUser": True}):
    e = {"type": "attachment", "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": text, "origin": origin}} if mid \
        else {"type": "user", "message": {"role": "user", "content": text}, "origin": origin}
    with LOG.open("a") as f:
        f.write(json.dumps({**e, "timestamp": now()}) + "\n")


row("start", origin={"kind": "human"}); (proj / f"{OTHER}.jsonl").write_text(LOG.read_text())
env = {**os.environ, "PATH": f"{Path(__file__).resolve().parent / 'fake'}:{os.environ['PATH']}", "HOME": str(T / "home"), "TK_NO_OPEN": "1", "TK_WINLOAD": "0", "TK_GPU_DIR": str(T / "gpu")}
env.pop("TEAM_CHART_PROJECTS", None)
out = open(T / "server.txt", "w+")


def start(port=8900):
    p = subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), SID, "--port", str(port)], stdout=out, stderr=out, env=env)
    end = time.time() + 8
    while time.time() < end and not (m := re.findall(r"127\.0\.0\.1:(\d+)", (T / "server.txt").read_text())):
        time.sleep(0.05)
    at = int(m[-1])
    while time.time() < end:
        try:
            socket.create_connection(("127.0.0.1", at), 1).close(); break
        except OSError:
            time.sleep(0.05)
    return p, at


def req(method, path, body=None, raw=None, **headers):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=9)
    b = raw if raw is not None else json.dumps(body).encode() if body is not None else None
    h = {**({"Content-Type": "application/json"} if b is not None else {}), **{k.replace("_", "-"): v for k, v in headers.items() if v is not None}}
    try:
        c.request(method, path, b, h)
    except BrokenPipeError:
        pass  # refused before it was all sent
    r = c.getresponse()
    return r.status, r.read()


token = lambda: re.search(rb'team-kit-token" content="([\w-]+)"', req("GET", "/")[1])[1].decode()
def page(sid=None, **b):
    return json.loads(req("POST", "/api/say", {"id": sid or SID, **b}, X_Team_Kit_Token=tok)[1])
def plug(op, sid=None, **b):
    return json.loads(req("POST", "/api/say-plugin", {"op": op, "session": sid or SID, **b}, X_Team_Kit_Token=tok, X_Team_Kit_Plugin="1")[1])
def new(text):
    m = uuid.uuid4().hex
    return m, page(msg=m, text=text)
def view(sid=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5); c.request("GET", f"/api/events?id={sid or SID}"); r = c.getresponse(); b = b""
    while not (m := re.search(rb"event: say\ndata: (.*)\n\n", b)):
        b += r.read1()
    c.close(); return json.loads(m[1])
def state(m):
    return next((i["state"] for i in view()["items"] if i["id"] == m), None)
def rows():
    return json.loads(req("GET", f"/api/conversation?id={SID}&agent=lead")[1])["items"]


srv, port = start(8890 + 10 * int(PART)); tok = token()
try:
    if PART == "1":
        # Who may call
        good = {"id": SID, "msg": uuid.uuid4().hex, "text": "SECRETWORD"}; h = {"X_Team_Kit_Token": tok}; host = f"127.0.0.1:{port}"
        for what, hh in {"no token": {}, "a wrong token": {"X_Team_Kit_Token": "x" * 32}, "a token that is no ASCII": {"X_Team_Kit_Token": "\xe9" * 32}, "the side window (Origin: null)": {**h, "Origin": "null"}, "another site": {**h, "Origin": "https://example.com"},
                         "another local app": {**h, "Origin": "http://127.0.0.1:3000"}, "localhost on another port": {**h, "Origin": "http://localhost:3000"}, "a cross-site fetch": {**h, "Sec_Fetch_Site": "cross-site"}, "a same-site fetch": {**h, "Sec_Fetch_Site": "same-site"},
                         "a foreign Host": {**h, "Host": f"evil.example:{port}"}, "a form": {**h, "Content_Type": "text/plain"}}.items():
            for path in ("/api/say", "/api/say-plugin"):
                s, b = req("POST", path, {**good, "op": "next", "session": SID}, **{"X_Team_Kit_Plugin": "1", **hh}); need(s in (403, 404) and b"SECRETWORD" not in b, f"{path} from {what}: {s}")
        need(req("POST", "/api/say-plugin", {"op": "next", "session": SID}, **h)[0] == 403, "say-plugin without the plugin's header")
        need(req("POST", "/api/say-plugin", {"op": "next", "session": SID}, **h, X_Team_Kit_Plugin="1", Origin=f"http://{host}")[0] == 403, "say-plugin from the page itself")
        need(req("GET", f"/api/say?id={SID}&text=x", **h)[0] == 404, "GET sends nothing")
        need(view()["items"] == [], "nothing of the refused came in")
        need(req("POST", "/api/say", good, **h, Origin=f"http://{host}", Sec_Fetch_Site="same-origin")[0] == 200 and state(good["msg"]) == "queued", "the page itself")
        page(msg=good["msg"], act="drop")
        a = page(sid=OTHER, msg=uuid.uuid4().hex, text="x"); need(not a["ok"] and "another session" in a["error"] and view(OTHER) == {"id": OTHER, "own": False}, "another session's page")
        need(not plug("next", sid=OTHER)["ok"], "another session's plugin")
        # Another account of this computer: the same check with another user id (this test can't become somebody else)
        chk = subprocess.run([sys.executable, "-c", f"""
import runpy, os, socket, types
g = runpy.run_path({str(root / 'orgchart.py')!r}, run_name='t'); H = g['H']; s = socket.create_server(('127.0.0.1', 0)); g['PORT'] = s.getsockname()[1]
H.same_user.__globals__['PORT'] = g['PORT']; c = socket.create_connection(s.getsockname()); a = s.accept()[0]
me = types.SimpleNamespace(client_address=c.getsockname()); one = H.same_user(me); os.getuid = lambda: 54321; print(one, H.same_user(me))"""], capture_output=True, text=True, env=env, timeout=9)
        if Path("/proc/net/tcp").exists():
            need(chk.stdout.split() == (["True", "False"] if os.getuid() else ["True", "True"]), f"another account is refused: {chk.stdout} {chk.stderr[-300:]}")
        # What is no message
        for what, b in {"empty": {"text": " \n "}, "no text": {}, "a number": {"text": 5}, "a command": {"text": "/clear"}, "a command after a space": {"text": "  /clear"}, "a command after U+FEFF": {"text": " \ufeff/clear"}, "too long": {"text": "x" * 32001}, "a bad act": {"act": "x"}}.items():
            a = page(msg=uuid.uuid4().hex, **b); need(not a["ok"] and a["error"], what)
        for b in (b"[]", b"{", b"\xff\xfe", b'{"id":' * 5000, b"null"):
            s, a = req("POST", "/api/say", raw=b, **h); need(s == 200 and json.loads(a) == {"ok": False, "error": "bad request"}, f"broken body {b[:9]}")
        s, a = req("POST", "/api/say", raw=b" " * 2_000_000, **h); need(not json.loads(a)["ok"], "2 MB")
        need(not page(msg="../x", text="x")["ok"] and view()["items"] == [], "a bad id")
        # One message, idle
        need(view()["on"], "a start counts as connected for a moment")
        got = {}; t = threading.Thread(target=lambda: got.update(plug("next", open=[], claude={"status": "waiting", "for": "permission prompt"}), at=time.time())); t.start(); time.sleep(0.4)
        need(view()["claude"] == {"status": "waiting", "for": "permission prompt"}, "what Claude waits for")
        t0 = time.time(); m, a = new("one\r\ntwo \x1b[31m\x00\ud83d\ude00 <b>"); t.join(5)
        need(a["ok"] and got["items"] == [m] and got["at"] - t0 < 0.5 and "text" not in got, f"the poll wakes at once: {got}")
        a = plug("take", msg=m); need(a["text"] == "one\ntwo [31m\U0001f600 <b>", f"the text: {a}")
        need(not plug("take", msg=m)["ok"] and state(m) == "taken", "taken once only")
        need(page(msg=m, text="one")["ok"] and [i["id"] for i in view()["items"]] == [m] and not page(msg=m, act="drop")["ok"], "the same id again is no second message; a taken one can't be taken back")
        row(a["text"]); need(state(m) == "in", "arrived: the log says so")
        need([r.get("say") for r in rows() if r["text"].startswith("one")] == [m], "the row carries its id")
        plug("done", msg=m); need(state(m) == "in", "told twice is fine")
        # Twice the same words, read mid-turn; the same words typed in the terminal are not it
        a1, a2 = new("yes")[0], new("yes")[0]
        for x in (a1, a2): plug("take", msg=x)
        row("yes", origin={"kind": "human"}); need(state(a1) == "taken", "the terminal's words are not the page's")
        row("yes", mid=True); need((state(a1), state(a2)) == ("in", "taken"), "one row, one message")
        row("yes", mid=True); need(state(a2) == "in" and [r.get("say") for r in rows() if r["text"] == "yes"] == [None, a1, a2], f"each row its own: {rows()}")
        row("typed while it worked", mid=True, origin={"kind": "human"}); row("a task ended", mid=True, origin={"kind": "task-notification"})
        need([r["text"] for r in rows()][-1] == "typed while it worked", "typed in the terminal mid-turn is in the chat; notices are not")
        # Refused by Claude Code; again; back
        m = new("then escaped")[0]; plug("take", msg=m); plug("done", msg=m, drop="removed"); v = view()["items"][-1]
        need(v["state"] == "failed" and "removed" in v["why"] and v["text"] == "then escaped", "refused: the reason, and the text is kept")
        need(all(page(msg=m, act="retry")["ok"] for _ in "12") and plug("next", open=[])["items"] == [m] and plug("take", msg=m)["ok"] and not plug("take", msg=m)["ok"], "again, asked for in two tabs: once")
        # The plugin is reloaded between take and end
        time.sleep(3.2); m2 = new("wakes the poll")[0]; plug("next", open=[m]); need(state(m) == "taken", "still open at the plugin")
        plug("next", open=[]); need(state(m) == "unsure", "nobody knows its end"); row("then escaped"); need(state(m) == "in", "it came after all")
        page(msg=m2, act="drop"); need(state(m2) is None, "taken back")
    if PART == "2":  # a new copy of the plugin, the same words twice, no plugin at all
        m = new("run one")[0]; plug("take", msg=m, run="r1"); res = []; t = threading.Thread(target=lambda: res.append(plug("next", open=[], run="r2"))); t.start(); time.sleep(0.4)
        need(state(m) == "unsure", "a new copy of the plugin: at once"); page(msg=m, act="drop"); m = new("ends the poll")[0]; t.join(3); page(msg=m, act="drop")
        for first in ("told", "row"):  # "yes" got lost, "yes" again arrives: only the second did, whoever says it first
            w = f"yes {first}"; a1 = new(w)[0]; plug("take", msg=a1, run="r1"); a2 = new(w)[0]; plug("take", msg=a2, run="r2")
            if first == "row": row(w); view(); plug("done", msg=a2, run="r2")
            else: plug("done", msg=a2, run="r2"); row(w)
            need((state(a1), state(a2)) == ("unsure" if first == "row" else "taken", "in") and [r.get("say") for r in rows() if r["text"] == w] == [a2], f"lost, then the same words again, {first} first: {state(a1), state(a2)}"); plug("done", msg=a1, drop="x"); page(msg=a1, act="drop")
        m = new("nobody there")[0]; plug("take", msg=m, run="r1"); time.sleep(6.3); need(state(m) == "unsure", "the plugin is gone"); a = new("wakes")[0]; plug("next", open=[m], run="r1"); need(state(m) == "taken", "it was only out of reach")
        plug("done", msg=m); page(msg=a, act="drop")
    if PART == "3":
        # A restart by a new server file, with one waiting and one taken
        q, k = new("waits over a restart")[0], new("taken over a restart")[0]; plug("take", msg=k)
        f = next((T / "home/.cache/team-kit/say").glob("*.json")); need(f.stat().st_mode & 0o777 == 0o600 and f.parent.stat().st_mode & 0o777 == 0o700, "the file is the owner's only")
        srv.kill(); srv.wait(); srv, port = start(port); old, tok = tok, token()
        need(old != tok and state(q) == "queued" and state(k) == "taken", f"kept over a restart: {view()}")
        need(page(msg=q, text="waits over a restart")["ok"] and len([i for i in view()["items"] if i["state"] == "queued"]) == 1, "sent again after a restart: one message")
        row("taken over a restart"); need(state(k) == "in" and plug("take", msg=q)["text"] == "waits over a restart", "both arrive"); row("waits over a restart")
        # Two polls, a poll whose plugin hangs up, many messages
        res = []; t = threading.Thread(target=lambda: res.append(plug("next", open=[]))); t.start(); time.sleep(0.3)
        c = http.client.HTTPConnection("127.0.0.1", port); b = json.dumps({"op": "next", "session": SID, "open": []}); c.request("POST", "/api/say-plugin", b, {"Content-Type": "application/json", "X-Team-Kit-Token": tok, "X-Team-Kit-Plugin": "1"})
        t.join(3); need(res and res[0].get("replaced"), "a newer poll ends the older"); c.close()
        time.sleep(2.5); m = new("nobody listens")[0]; need(state(m) == "queued", "a poll that hung up gets nothing"); page(msg=m, act="drop")
        ids = [uuid.uuid4().hex for _ in range(40)]; ts = [threading.Thread(target=page, kwargs={"msg": x, "text": f"many {i}"}) for i, x in enumerate(ids)]
        [t.start() for t in ts]; [t.join() for t in ts]; need(len(plug("next", open=[])["items"]) == 20 - sum(i["state"] == "in" for i in view()["items"]) and not new("one more")[1]["ok"], "no more than 20 at once")
    # Text in no log
    (T / "server.txt").read_text(); logs = (T / "server.txt").read_text() + "".join(p.read_text(errors="replace") for p in (T / "home/.cache").rglob("*.log*"))
    need(not re.search("SECRETWORD|yes|escaped|restart", logs), f"typed text in a log: {logs[:300]}")
finally:
    srv.kill(); srv.wait()
print("\n".join(fails) if fails else n)
sys.exit(bool(fails))
