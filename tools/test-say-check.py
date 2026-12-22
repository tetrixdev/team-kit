"""python3 tools/test-say-check.py [plugin dir]   Typing to Claude on the page: the server's side, about 20 s.

Own home folder, a made-up session, this test plays both the page and the plugin. Checks who may send (every way
another page can ask), and that no message is lost, doubled or shown as arrived when it was not."""
import http.client, itertools, json, os, re, signal, subprocess, sys, tempfile, threading, time, uuid
from datetime import datetime, timezone
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent).resolve()
tmp = tempfile.TemporaryDirectory(); T = Path(tmp.name)
SID, OTHER = "aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-2222-4222-8222-222222222222"
proj = T / "projects" / "-work"; proj.mkdir(parents=True); (T / "home").mkdir()
now = lambda: datetime.fromtimestamp(time.time() + (float(OFF.read_text()) if OFF.exists() else 0), timezone.utc).isoformat()  # the server's moved clock.replace("+00:00", "Z")
OFF = T / "off"  # seconds the server's clock is moved by
log = proj / f"{SID}.jsonl"
row = lambda text, **k: json.dumps({"type": "user", "uuid": str(uuid.uuid4()), "timestamp": now(), "sessionId": SID, "message": {"role": "user", "content": text}, **k}) + "\n"
(proj / f"{OTHER}.jsonl").write_text(row("other session"))
log.write_text(row("hello"))
CLOCK = '''import sys, time, runpy
f, *sys.argv = sys.argv[1:]; t0, m0 = time.time, time.monotonic
def off():
    try: return float(open(f).read())
    except (OSError, ValueError): return 0
time.time, time.monotonic = lambda: t0() + off(), lambda: m0() + off()
runpy.run_path(sys.argv[0], run_name="__main__")'''
env = {**os.environ, "HOME": str(T / "home"), "TEAM_CHART_PROJECTS": str(T / "projects"), "TK_NO_OPEN": "1", "TK_WINLOAD": "0", "TK_GPU_DIR": str(T / "gpu"),
       "PATH": f"{root / 'tools' / 'fake'}:{os.environ['PATH']}", "TK_OPENED": str(T / "opened")}
fails, n = [], 0
def need(ok, what):
    global n
    n += 1
    if not ok: fails.append(what); print("FAIL", what, flush=True)
srv = port = tok = None
def start(p=8840):
    global srv, port, tok
    out = open(T / "srv.log", "a+"); at = out.tell()
    srv = subprocess.Popen([sys.executable, "-I", "-c", CLOCK, str(OFF), str(root / "orgchart.py"), SID, "--port", str(p)], stdout=out, stderr=out, env=env)
    for _ in range(100):
        m = re.search(r"127\.0\.0\.1:(\d+)", (T / "srv.log").read_text()[at:])
        if m: break
        time.sleep(.05)
    port = int(m[1]); tok = re.search(r'team-kit-token" content="([^"]+)', req("GET", "/")[1])[1]
def stop(sig=signal.SIGTERM): srv.send_signal(sig); srv.wait(8)
def req(method, path, body=None, timeout=8, raw=None, **h):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout); c.putrequest(method, path, skip_host=True)
    b = raw if raw is not None else json.dumps(body).encode() if body is not None else b""
    H = {"Host": f"127.0.0.1:{port}", **({"Content-Type": "application/json", "Content-Length": len(b)} if b else {}), **{k.replace("_", "-"): v for k, v in h.items()}}
    for k, v in H.items():
        if v is not None: c.putheader(k, str(v))
    c.endheaders(b)
    try: r = c.getresponse(); return r.status, r.read().decode()
    except (http.client.HTTPException, OSError) as e: return 0, repr(e)
def say(text=None, msg=None, **k):
    msg = msg or uuid.uuid4().hex
    return msg, json.loads(req("POST", "/api/say", {"id": SID, "msg": msg, **({"text": text} if text is not None else {}), **k}, X_Team_Kit_Token=tok)[1])
def plug(op, timeout=8, session=SID, run="one", **k):
    s, b = req("POST", "/api/say-plugin", {"op": op, "session": session, "run": run, **k}, timeout=timeout, X_Team_Kit_Token=tok, X_Team_Kit_Plugin="1")
    return json.loads(b) if s == 200 else {"status": s, "body": b}
def view(sid=SID):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5); c.request("GET", f"/api/events?id={sid}"); r = c.getresponse(); b = b""
    while b"event: say\n" not in b or b"\n\n" not in b.split(b"event: say\n", 1)[1]: b += r.read1()
    c.close(); return json.loads(b.split(b"event: say\ndata: ")[1].split(b"\n\n")[0])
state = lambda m: next((i["state"] for i in view()["items"] if i["id"] == m), None)
arrive = lambda text: open(log, "a").write(row(text, origin={"kind": "plugin", "name": "team-kit", "asUser": True}))
def move(s): OFF.write_text(str(float(OFF.read_text() or 0 if OFF.exists() else 0) + s))
SECRET = "sekret-" + uuid.uuid4().hex

start()
# --- who may send: everything in one table, only the page itself passes
good = {"Host": f"127.0.0.1:{port}", "Origin": f"http://127.0.0.1:{port}", "Sec_Fetch_Site": "same-origin", "Content_Type": "application/json", "X_Team_Kit_Token": tok}
bad = {"Host": ["evil.example", f"evil.example:{port}", f"127.0.0.1.evil.example:{port}", "127.0.0.1:1", f"[::1]:{port}", "", f"0.0.0.0:{port}", f"127.0.0.1:{port}@evil.example", f"127.1:{port}", None],
       "Origin": ["null", "http://evil.example", "http://127.0.0.1:3000", f"http://localhost:{port}", f"http://127.0.0.1:{port}.evil.example", "", "file://", "chrome-extension://abc"],
       "Sec_Fetch_Site": ["cross-site", "same-site", "x"], "Content_Type": ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", None],
       "X_Team_Kit_Token": [None, "", "undefined", "{{TOKEN}}", tok[:-1], tok + "x", tok.lower() + "", tok[::-1], "é" * 32]}
body = lambda: {"id": SID, "msg": uuid.uuid4().hex, "text": SECRET}
for path, extra in (("/api/say", {}), ("/api/say-plugin", {"X_Team_Kit_Plugin": "1"})):
    for k, vs in bad.items():
        for v in vs:
            if path.endswith("plugin") and k in ("Origin",) and v is None: continue
            base = {**good, **extra}
            if path.endswith("plugin"): base.pop("Origin", None) if k != "Origin" else None
            s, b = req("POST", path, {**body(), "op": "state"}, **{**base, k: v})
            need(s in (403, 404, 0) and SECRET not in b and tok not in b, f"{path} with {k}={v!r}: {s} {b[:80]}")
    for m in ("GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"):
        s, b = req(m, path + f"?id={SID}&text=x&msg={'a'*20}", **{**good, **extra}); need(s in (400, 403, 404, 405, 501) , f"{m} {path}: {s}")
s, b = req("POST", "/api/say-plugin", {"op": "next", "session": SID}, **{**good, "X_Team_Kit_Plugin": "1"}); need(s == 403, f"a page with an Origin can play the plugin: {s}")
s, b = req("GET", "/api/whoami", X_Team_Kit_Plugin="1", Origin="null"); need(s == 403, "whoami to a sandboxed page")
s, b = req("GET", "/api/whoami", X_Team_Kit_Plugin="1", Host="evil.example"); need(s == 403, "whoami to a rebound name")
s, b = req("GET", "/api/events?id=" + SID, Origin="null"); need(s == 403, "events to a sandboxed page")
s, b = req("GET", "/api/events?id=" + SID, Sec_Fetch_Site="same-site"); need(s == 403, "events to another port")
need(not view()["items"], "one of the refused messages is in the list")
for sid in (OTHER, "", None, "../x"):
    r = json.loads(req("POST", "/api/say", {**body(), "id": sid}, X_Team_Kit_Token=tok)[1]); need(r["ok"] is False, f"text for session {sid!r} taken")
need(plug("next", session=OTHER).get("ok") is False and view(OTHER) == {"id": OTHER, "own": False}, "another session's plugin or page is served")
s, b = req("POST", "/api/say", body(), **good); need(s == 200 and json.loads(b)["ok"], f"the page itself is refused: {s} {b[:90]}")
m = json.loads(b)["say"]["items"][0]["id"]; say(msg=m, act="drop"); need(state(m) is None, "drop")
for raw in (b"{", b"[]", b"null", b"[" * 100000, b'{"id":1e999}', b'"\xff"'):
    s, b = req("POST", "/api/say", raw=raw, X_Team_Kit_Token=tok); need(s == 200 and not json.loads(b)["ok"], f"bad body {raw[:9]}: {s} {b[:60]}")
for bad_msg in ("", "short", "a" * 65, "../../etc/passwdxxxxxxx", 5, None, ["a" * 20]):
    s, b = req("POST", "/api/say", {**body(), "msg": bad_msg}, X_Team_Kit_Token=tok); need(s == 200 and not json.loads(b)["ok"], f"id {bad_msg!r}: {s}")

# --- text goes through unchanged
for t in ("a", "é ü 漢字 \U0001f469‍\U0001f469‍\U0001f467 \U0001f1f3\U0001f1f1", "a\nb\n\n  c\td", "\U0001f600" * 32000, "x" * 32000, "<script>alert(1)</script> & \"q\" 'q' ```\ncode\n```", "@file.txt !ls #x", "‮abc", " "):
    m, a = say(t); got = plug("next"); r = plug("take", msg=m)
    if not t.strip(): need(not a["ok"], "blank text taken"); continue
    need(a["ok"] and m in got.get("items", []) and r.get("text") == t.strip(), f"text changed: {t[:20]!r} ({len(t)}) -> {str(r)[:80]}")
    need(state(m) == "taken", "taken not shown"); need(plug("take", msg=m)["ok"] is False, "taken twice"); plug("done", msg=m); need(state(m) == "in", "done not shown")
for t in ("/clear", "  /clear", "\n/clear", "﻿/clear", "​/clear", "\x00/clear", "\x1b/clear", "\x85/clear", "\xa0/clear"):
    m, a = say(t); need(not a["ok"] or t[0] == "​", f"a command passes: {t!r}"); a["ok"] and say(msg=m, act="drop")
m, a = say("x" * 32001); need(not a["ok"] and "Too long" in a["error"], f"too long: {a.get('error')}")
move(31)

# --- the same request again, many at once, two tabs
m = uuid.uuid4().hex; ts = [threading.Thread(target=say, args=("twice", m)) for _ in range(20)]; [t.start() for t in ts]; [t.join() for t in ts]
need(len(view()["items"]) == 1, "one id sent 20 times is more than one message")
got = []; ts = [threading.Thread(target=lambda: got.append(plug("take", msg=m)["ok"])) for _ in range(20)]; [t.start() for t in ts]; [t.join() for t in ts]
need(got.count(True) == 1, f"20 takes at once: {got.count(True)} got it"); plug("done", msg=m); move(31); say("twice", m); need(not view()["items"], "an old id is a new message")

# --- a restart at every step, clean and hard
for sig in (signal.SIGTERM, signal.SIGKILL):
    m, _ = say(SECRET + " q"); stop(sig); start(); need(state(m) == "queued", f"queued, {sig.name}: {state(m)}")
    need(plug("take", msg=m)["ok"], "take after restart"); stop(sig); start(); need(state(m) == "taken", f"taken, {sig.name}: {state(m)}")
    plug("done", msg=m); need(state(m) == "in", "done after restart"); stop(sig); start(); say(SECRET + " q", m); need(state(m) is None and not plug("take", msg=m)["ok"], "done, restart, resent: delivered again")
f = next((T / "home/.cache/team-kit/say").glob("*.json")); need(f.stat().st_mode & 0o077 == 0 and f.parent.stat().st_mode & 0o077 == 0, "the file is readable by others")

# --- nobody picks it up
m, _ = say("late"); move(61); need(state(m) == "failed" and not plug("take", msg=m)["ok"], "after a minute it could still arrive"); say(msg=m, act="retry"); need(state(m) == "queued", "retry"); say(msg=m, act="drop")
# --- taken, and then the session or the plugin is gone for good (no more polls)
m, _ = say("gone"); plug("take", msg=m); move(3600); v = view(); need(state(m) != "taken", f"session gone an hour ago (on: {v['on']}), the page still says Claude Code has it"); a = say(msg=m, act="drop")[1]; need(a["ok"], f"and it can't be removed: {a.get('error')}")
# --- the plugin was reloaded: its next poll comes at once
threading.Thread(target=plug, args=("next",), kwargs={"open": [], "timeout": 70}, daemon=True).start(); time.sleep(.3)
m2, _ = say("reloaded"); time.sleep(.3); need(plug("take", msg=m2)["ok"], "take"); t0 = time.time(); threading.Thread(target=plug, args=("next",), kwargs={"open": [], "timeout": 70}, daemon=True).start()
while time.time() - t0 < 12 and state(m2) == "taken": time.sleep(.5)
need(state(m2) == "unsure", f"plugin reloaded, does not have it, 12 s later: {state(m2)}")
stop(); start()
# --- the same words twice: the first never arrived, the second did
for m in [i["id"] for i in view()["items"]]: plug("done", msg=m)
move(31)
a, _ = say("yes"); plug("take", msg=a); time.sleep(3.2); threading.Thread(target=plug, args=("next",), kwargs={"open": [], "timeout": 70}, daemon=True).start(); time.sleep(.3); need(state(a) == "unsure", f"lost take: {state(a)}")
b, _ = say("yes"); need(plug("take", msg=b)["ok"], "take b"); arrive("yes"); plug("done", msg=b); time.sleep(6)  # the server finds the log's change within some seconds
need(state(b) == "in" and state(a) == "unsure", f"'yes' lost, then 'yes' arrived: the lost one is shown as {state(a)}, the other {state(b)}")
# --- words are the same but from the terminal
c, _ = say("terminal words"); plug("take", msg=c); open(log, "a").write(row("terminal words")); need(state(c) in ("taken", "unsure"), f"typed in the terminal, shown as arrived from the page: {state(c)}")
# --- Claude Code refuses
plug("done", msg=c, drop="no " + SECRET); need(state(c) == "failed", "a refusal is not shown"); say(msg=c, act="drop")
# --- refused, tried again, and the late end of the first try
stop(); out = (T / "srv.log").read_text(); need(SECRET not in out and tok not in out, "text or token in the server's log"); need("Traceback" not in out, " a traceback in the server's log: " + re.sub(r"(?s).*?(Traceback.*)", r"\1", out)[-900:].replace(SECRET, "<TEXT>").replace(tok, "<TOKEN>"))
left = [p.name for p in (T / "home/.cache/team-kit/say").iterdir() if p.suffix != ".json"]; need(not left, f"left behind: {left}")
print(f"test-say-check: {n - len(fails)} of {n} hold"); sys.exit(bool(fails))
