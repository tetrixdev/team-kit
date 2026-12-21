"""python3 tools/test-pane.py <projects folder> [plugin dir]   The side window's server side, about 2-4 s.

Starts orgchart.py on a free port with a home folder of its own (nothing of the person's is touched),
keeps one event stream open (so no browser is opened) and checks: content, actions, width, live event,
reload on save, restart; and that a shown page can't reach anything outside its folder or the API."""
import http.client, http.server, json, os, re, signal, subprocess, sys, tempfile, threading, time
from pathlib import Path

projects = Path(sys.argv[1]).resolve()
root = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).parent.parent).resolve()
sid = max(projects.glob("*/*.jsonl"), key=lambda f: f.stat().st_mtime).stem
fails, n = [], 0


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


tmp = tempfile.TemporaryDirectory()
T = Path(tmp.name)
# Never the real nvidia-smi nor its guard's real state, also when run by hand (check.sh sets the same); nor a PowerShell on Windows
os.environ.update(PATH=f"{Path(__file__).resolve().parent / 'fake'}:{os.environ['PATH']}", TK_GPU_DIR=str(T / "gpu"), TK_WINLOAD="0")
(T / "home").mkdir(); (T / "site" / "sub").mkdir(parents=True); (T / "outside").mkdir()
S = T / "site"
(S / "index.html").write_text("<!doctype html><title>My &amp; page</title><script src=app.js></script>")
(S / "app.js").write_text("1"); (S / "sub" / "a b.css").write_text("a{}"); (S / "data.json").write_text("{}")
(S / ".env").write_text("secret"); (S / "notes.sqlite").write_text("secret"); (T / "outside" / "s.txt").write_text("secret")
(S / "link.txt").symlink_to(T / "outside" / "s.txt"); (S / "envlink.txt").symlink_to(S / ".env"); (S / "dir").symlink_to(T / "outside")
(S / "out.html").symlink_to(T / "outside" / "x.html"); (T / "outside" / "x.html").write_text("secret")
(S / ".secret.json").write_text("secret"); (S / "hidden.json").symlink_to(S / ".secret.json")
os.mkfifo(S / "pipe.txt")


def start(port):
    p = subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), sid, "--port", str(port)], stdout=subprocess.PIPE, text=True,
                         env={**os.environ, "HOME": str(T / "home"), "TEAM_CHART_PROJECTS": str(projects), "TK_WINLOAD": "0"})
    return p, int(re.search(r"127\.0\.0\.1:(\d+)", p.stdout.readline())[1])


def req(method, path, body=None, **headers):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.putrequest(method, path, skip_host=True)
    b = json.dumps(body).encode() if body is not None else b""
    h = {"Host": f"127.0.0.1:{port}", **({"Content-Type": "application/json", "Content-Length": len(b)} if body is not None else {}),
         **{k.replace("_", "-"): v for k, v in headers.items()}}
    for k, v in h.items():
        c.putheader(k, str(v))
    c.endheaders(b)
    r = c.getresponse()
    return r.status, r.headers, r.read()


def tool(**body):
    return json.loads(req("POST", "/api/pane", {"id": sid, **body}, X_Team_Kit_Token=tok, X_Team_Kit_Plugin="1")[2])


def hand(**body):
    return json.loads(req("POST", "/api/pane", {"id": sid, **body}, X_Team_Kit_Token=tok)[2])


def pane():
    return json.loads(req("GET", f"/api/pane?id={sid}")[2])["pane"]


events = []


def listen():
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
    c.request("GET", f"/api/events?id={sid}")
    r, name = c.getresponse(), None
    try:
        while line := r.readline():
            if line.startswith(b"event: "):
                name = line[7:].strip()
            elif line.startswith(b"data: ") and name == b"pane":
                events.append(json.loads(line[6:])["pane"])
    except (OSError, ValueError, http.client.HTTPException):
        pass


def cpu():  # seconds of CPU the server has used, all its threads (Linux: the CPU clock of another process)
    return time.clock_gettime((~srv.pid << 3) | 2)


def until(cond, t=3):
    end = time.time() + t
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.03)
    return False


def listening():
    events.clear()
    threading.Thread(target=listen, daemon=True).start()
    need(until(lambda: events), "no pane event on connect")


PAGE_JS = r"""
// The page's own scripts against the real server, with a stand-in for the document: node - <root> <origin> <old token> <sid>
const vm = require('node:vm'), fs = require('node:fs'), [root, origin, token, sid] = process.argv.slice(2)
const any = new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? [][Symbol.iterator] : k === 'then' ? undefined : any, set: () => true, apply: () => any, construct: () => any })
const el = {}, one = q => el[q] ??= q.startsWith('meta') ? { content: token } : new Proxy({}, { get: (t, k) => k in t ? t[k] : any })
const g = { document: new Proxy({}, { get: (t, k) => k === 'querySelector' ? one : any }), location: new URL(origin + '/?id=' + sid), fetch: (p, o) => fetch(new URL(p, origin), o),
  localStorage: any, matchMedia: any, ResizeObserver: any, addEventListener: any, dispatchEvent: any, setInterval() {}, setTimeout, clearTimeout, console, URL, URLSearchParams, TextEncoder, AbortSignal, Event, innerWidth: 1600 }
g.window = g.self = g.globalThis = g; vm.createContext(g)
vm.runInContext(['core', 'pane', 'setup'].map(f => fs.readFileSync(`${root}/static/js/${f}.js`, 'utf8')).join('\n'), g)
vm.runInContext(`(async () => { sid = ${JSON.stringify(sid)}
  await paneTell('close')
  const s = await saveTweak({ scope: 'personal', name: 'lead', action: 'write', text: 'after a restart', base: '' }).catch(e => ({ thrown: String(e) }))
  return JSON.stringify({ save: s, says: $('#panefail').hidden === false ? $('#panefail').textContent : '' }) })()`, g).then(x => { console.log(x); process.exit(0) })
"""


def page(token):
    r = subprocess.run(["node", "-", str(root), f"http://127.0.0.1:{port}", token, sid], input=PAGE_JS, capture_output=True, text=True, timeout=10)
    return json.loads(r.stdout) if r.stdout.startswith("{") else {"crash": r.stderr[-600:]}


class App(http.server.BaseHTTPRequestHandler):  # a site with the headers its path asks for
    seen = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        App.seen.append((self.command, self.path, self.headers.get("Cookie")))
        if self.path == "/slow":
            time.sleep(4)
        if self.path == "/late":
            time.sleep(.3)
        if self.path == "/nohead" and self.command == "HEAD":
            return self.send_error(405)
        self.send_response(302 if self.path in ("/file", "/tologin", "/away", "/otherport") else 200)
        me = f"http://127.0.0.1:{port}"
        for k, v in {"/deny": [("X-Frame-Options", "deny")], "/same": [("X-Frame-Options", "SAMEORIGIN")], "/nohead": [("X-Frame-Options", "DENY")],
                     "/self": [("Content-Security-Policy", "default-src *; frame-ancestors 'self'")],
                     "/none": [("Content-Security-Policy", "frame-ancestors 'none'")],
                     "/us": [("X-Frame-Options", "DENY"), ("Content-Security-Policy", f"frame-ancestors 'self' {me}")],
                     "/anyport": [("Content-Security-Policy", "frame-ancestors http://127.0.0.1:*")],
                     "/https": [("Content-Security-Policy", "frame-ancestors https:")],
                     "/two": [("Content-Security-Policy", "frame-ancestors *"), ("Content-Security-Policy", "frame-ancestors 'none'")],
                     "/file": [("Location", "file:///etc/passwd")], "/tologin": [("Location", "/deny")], "/away": [("Location", f"http://localhost:{self.server.server_port}/inside")],
                     "/otherport": [("Location", me + "/inside")]}.get(self.path, []):
            self.send_header(k, v)
        self.end_headers()

    do_HEAD = do_GET


srv, port = start(18900 + os.getpid() % 900)
try:
    tok = json.loads(req("GET", "/api/whoami", X_Team_Kit_Plugin="1")[2])["token"]
    listening()
    need(pane() is None, "a new session shows something")
    need(not tool(action="minimise")["ok"], "minimise with nothing shown must fail")

    # content
    a = tool(html="<b>hi</b>", title="T")
    p = a["pane"]
    need(a["ok"] and p["kind"] == "html" and p["url"] == f"/pane/{p['key']}/" and len(p["key"]) >= 30 and p["title"] == "T" and p["state"] == "open", f"html: {a}")
    need(a["openedTab"] is False and a["tabs"] == ["127.0.0.1"], f"tabs: {a}")
    st, h, b = req("GET", p["url"])
    need(st == 200 and b"<b>hi</b>" in b and b"<!doctype html>" in b, "html fragment not served")
    csp, framers = (h.get_all("Content-Security-Policy") + [None])[:2]
    need(framers == f"frame-ancestors http://127.0.0.1:{port} http://localhost:{port}" and h["X-Frame-Options"] is None, f"/pane/ may be framed by: {framers}")
    need(csp.startswith("sandbox ") and "same-origin" not in csp and "top-navigation" not in csp and "escape" not in csp, f"CSP {csp}")
    need(h["X-Content-Type-Options"] == "nosniff" and h["Referrer-Policy"] == "no-referrer" and h["Access-Control-Allow-Origin"] is None, "headers of /pane/")
    need(until(lambda: events[-1] and events[-1]["key"] == p["key"]), "no live event for a new pane")
    p2 = tool(html="<b>2</b>")["pane"]
    need(p2["key"] == p["key"] and p2["v"] > p["v"] and p2["rev"] > p["rev"], f"html again: {p2}")

    # nobody may frame the page or an API answer, errors and refusals too
    for path in ("/", f"/api/pane?id={sid}", f"/api/session?id={sid}", "/api/whoami", "/api/sessions", "/api/tweaks", "/static/js/pane.js", "/none", "/pane/x/", f"/api/events?id={sid}"):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=8); c.request("GET", path); h = c.getresponse().headers; c.close()
        need("frame-ancestors 'none'" in (h.get_all("Content-Security-Policy") or []) and h["X-Frame-Options"] == "DENY", f"{path} may be framed")
    need(req("POST", "/api/pane", {"id": sid})[1]["X-Frame-Options"] == "DENY", "a POST answer may be framed")

    # hostile HTML must not hold up the server (one regex did, for seconds)
    # CPU time of the server, not clock time: other work on this computer is not the server's. A shared core
    # makes CPU time up to 4 times longer too, so past .05 s it is held against 1 MB with nothing to scan, taken right after.
    big = 1 << 20

    def cost(src, what):  # the dearer of saving and serving it; None: no answer in 8 s
        t = cpu()
        try:
            a = tool(html=src); t1 = cpu(); st, _, b = req("GET", a["pane"]["url"]); t2 = cpu()
        except OSError:
            return None
        need(st == 200 and len(b) > len(src), f"1 MB of {what}: {st}")
        return max(t1 - t, t2 - t1)

    for what, src in {"plain text": "x" * big, "comments": "<!--a-->" * (big // 8) + "<p>x", "few comments": "<!--a-->" * 22 + "<p>x", "open comments": "<!--" * (big // 4), "blanks": " " * big, "comment ends": "<!--" + "-->" * (big // 3),
                      "titles": "<title>" * (big // 7), "open titles": "<title " * (big // 7), "title ends": "<title>" + "</titl" * (big // 6), "digits": "<title>&#" + "9" * big + "</title>",
                      "a title of blanks": "<title>" + " " * big + "</title>"}.items():
        best, limit = 9, .05
        for _ in range(3):
            if (c := cost(src, what)) is None:
                break
            best = min(best, c)
            if best < .05 or c > 1:
                break
            limit = max(limit, min(.15, 3 * (cost("x" * big, "plain text") or 0)))
            if best < limit:
                break
        need(best < limit, f"1 MB of {what} took the server {best:.3f} s of CPU time, limit {limit:.3f}" if best < 9 else f"1 MB of {what}: no answer in 8 s")
        if best >= 8:  # it still hangs: nothing after this would answer
            print("\n".join(fails)); sys.exit(1)
    for src, whole in {"<!doctype html>x": 1, " \n<!-- a > b --><!--> <HTML lang=en>x": 1, "<!-- c --><p>x": 0, "<!-- <html> x": 0, "<htmlx>": 0, "": 0}.items():
        if src:
            tool(html=src); need((req("GET", pane()["url"])[2] == src.encode()) == bool(whole), f"whole document or fragment: {src!r}")
    for src, want in {"<TITLE lang=en>A\n &lt;b></title><title>B</title>": "A <b>", "<titles>x</titles><title>C</title >": "C", "<title>": "Page", "<title> </title>": "Page"}.items():
        need((got := tool(html=src)["pane"]["title"]) == want, f"title of {src!r}: {got!r}")

    # actions, width, the person's hand
    r0 = pane()["rev"]
    q = hand(action="minimise")["pane"]
    need(q["state"] == "minimised" and q["rev"] == r0, f"by hand: {q}")
    need(tool()["by"] == "person" and pane()["rev"] == r0, "asking must change nothing and tell who minimised")
    q = hand(action="restore", width=35.5)["pane"]
    need((q["width"], q["personWidth"], q["state"], q["rev"]) == (None, 35.5, "open", r0), f"width by hand: {q}")
    q = tool(width=100)["pane"]
    need((q["width"], q["personWidth"], q["rev"]) == (100, None, r0 + 1), f"width by tool: {q}")
    q2 = tool(action="reload")["pane"]
    need(q2["v"] == q["v"] + 1 and q2["key"] == q["key"], f"reload: {q2}")
    for bad in (dict(width=10), dict(width=101), dict(width=True), dict(width="50"), dict(action="explode"), dict(url="http://a.b", html="x"),
                dict(action="close", html="x"), dict(url="file:///etc/passwd"), dict(url="javascript:alert(1)"), dict(url="http://u:p@localhost/"),
                dict(url=f"http://localhost:{port}/"), dict(url="http://[::1"), dict(file="rel.html"), dict(file=str(S / "app.js")),
                dict(file=str(S / "none.html")), dict(file=str(S / "out.html")), dict(html=5)):
        a = tool(**bad)
        need(not a["ok"] and a["error"] and pane()["v"] == q2["v"], f"accepted {bad}: {a}")
    for bad in (dict(html="x"), dict(file=str(S / "index.html")), dict(url="http://a.b"), dict(action="reload")):
        need(not hand(**bad)["ok"], f"the page itself may not do {bad}")

    # a file and what lies next to it
    f = tool(file=str(S / "index.html"))
    p = f["pane"]
    need(p["title"] == "My & page" and p["key"] != p2["key"], f"file: {p}")
    need(req("GET", f"/pane/{p2['key']}/")[0] == 404, "the old key still answers")
    for path, want in {"": 200, "index.html": 200, "app.js": 200, "sub/a%20b.css": 200, "data.json": 200, "sub/": 404, "sub": 404, ".env": 404,
                       "%2eenv": 404, "../outside/s.txt": 404, "%2e%2e/outside/s.txt": 404, "..%2foutside%2fs.txt": 404, "sub/../app.js": 404,
                       "%2fetc%2fpasswd": 404, "/etc/passwd": 404, "link.txt": 404, "envlink.txt": 404, "hidden.json": 404, ".secret.json": 404, "dir/s.txt": 404, "pipe.txt": 404,
                       "notes.sqlite": 404, "a%00.js": 404, "..%5coutside%5cs.txt": 404, "none.js": 404}.items():
        st, h, b = req("GET", f"/pane/{p['key']}/{path}")
        need(st == want and b"secret" not in b, f"/pane/<key>/{path}: {st}, want {want}")
        need(st != 200 or h["Content-Security-Policy"] == csp, f"/pane/<key>/{path}: no sandbox")
        need(h["Access-Control-Allow-Origin"] == ("null" if st == 200 and path.endswith(("js", "css")) else None), f"/pane/<key>/{path}: CORS")
    need(req("GET", "/pane/" + "A" * 32 + "/")[0] == 404 and req("GET", "/pane//")[0] == 404, "a wrong key answers")
    for name in ("index.html", "app.js"):  # a saved file, the page and an asset it loaded
        v = pane()["v"]
        (S / (name + ".new")).write_text((S / name).read_text() + " ")
        os.replace(S / (name + ".new"), S / name)
        need(until(lambda: events[-1]["v"] == v + 1), f"saving {name}: no event with a new v")

    # folders swapped for links to another place, at rest and during requests
    O = T / "outside"
    for name in ("index.html", "a b.css", "app.js"):
        (O / name).write_text("secret")
    (S / "sub").rename(T / "sub1"); (S / "sub").symlink_to(O)
    need(req("GET", p["url"] + "sub/a%20b.css")[0] == 404, "a subfolder swapped for a link is served")
    (S / "sub").unlink(); (T / "sub1").rename(S / "sub")
    S.rename(T / "site1"); S.symlink_to(O)
    for path in ("", "index.html", "app.js"):
        st, _, b = req("GET", p["url"] + path)
        need(st == 404 and b"secret" not in b, f"the folder swapped for a link: {path!r} is served")
    S.unlink(); (T / "site1").rename(S)
    need(req("GET", p["url"])[0] == 200, "the folder is back but not served")
    (T / "linkA").symlink_to(O); stop = []

    def flip(at, real):
        while not stop:
            os.rename(at, real); os.rename(T / "linkA", at); os.rename(at, T / "linkA"); os.rename(real, at)
    for at, path in ((S / "sub", "sub/a%20b.css"), (S, ""), (S, "app.js")):
        stop.clear(); th = threading.Thread(target=flip, args=(at, T / "realA")); th.start()
        got = [req("GET", p["url"] + path) for _ in range(150)]
        stop.append(1); th.join()
        need(not any(b"secret" in b for _, _, b in got), f"{path!r} while its folder is swapped: {sum(b'secret' in b for _, _, b in got)} of 150 leak")

    # what a shown page could try against the API
    for path in ("/", f"/api/pane?id={sid}", f"/api/session?id={sid}", "/api/whoami"):
        for hd in ({"Origin": "null"}, {"Origin": "http://127.0.0.1:1"}, {"Origin": "https://evil.example"}):
            st, h, b = req("GET", path, **hd)
            need(st == 403 and tok.encode() not in b, f"GET {path} with {hd}: {st}")
    for site in ("cross-site", "same-site"):
        need(req("GET", f"/api/session?id={sid}", Sec_Fetch_Site=site)[0] == 403, f"/api with Sec-Fetch-Site {site}")
    need(req("GET", f"/api/pane?id={sid}", Sec_Fetch_Site="same-origin", Origin=f"http://127.0.0.1:{port}")[0] == 200, "the page's own request is refused")
    need(req("GET", f"/api/pane?id={sid}", Host="evil.example")[0] == 403 and req("GET", p["url"], Host="evil.example")[0] == 403, "foreign Host")
    need(req("POST", "/api/pane", {"id": sid, "action": "close"})[0] == 403, "POST without the token")
    need(req("POST", "/api/pane", {"id": sid, "action": "close"}, X_Team_Kit_Token=tok, Origin="null")[0] == 403, "POST with Origin null")
    need(req("POST", "/api/view", {"session": sid, "agent": "lead"}, Origin="null")[0] == 403, "POST /api/view with Origin null")
    st, h, b = req("OPTIONS", "/api/pane", Origin="null", Access_Control_Request_Method="POST")
    need(st >= 400 and h["Access-Control-Allow-Origin"] is None, "a preflight is answered")
    for path in ("/", f"/api/pane?id={sid}", f"/api/session?id={sid}", "/api/whoami"):
        need(not [k for k in req("GET", path)[1] if k.lower().startswith("access-control")], f"{path} sends CORS headers")
    need(json.loads(req("GET", "/api/pane?id=other-session")[2]) == {"pane": None}, "another session sees this pane")

    # view
    for body, want in ((dict(view="overview"), {"view": "overview"}), (dict(agent="lead"), {"agent": "lead"}), (dict(agent="close", view="normal"), {"agent": None, "view": "normal"})):
        need(json.loads(req("POST", "/api/view", {"session": sid, **body})[2])["ok"], f"view {body}")
        v = json.loads(req("GET", f"/api/session?id={sid}")[2])["view"]
        need({k: v[k] for k in v if k != "seq"} == want, f"view {body}: {v}")
    need(not json.loads(req("POST", "/api/view", {"session": sid, "view": "x"})[2])["ok"], "an unknown view")

    # a url: would it be framed? All at once would share one pane: one after another
    app = http.server.ThreadingHTTPServer(("127.0.0.1", 0), App)
    threading.Thread(target=app.serve_forever, daemon=True).start()
    U = f"http://127.0.0.1:{app.server_port}"
    slow = subprocess.Popen([sys.executable, "-I", "-c", "import runpy, sys, time; f = runpy.run_path(sys.argv[1])['frame_check']; t = time.time(); print(f(sys.argv[2], 'http://127.0.0.1:1')[0], time.time() - t < 3)",
                             str(root / "orgchart.py"), U + "/slow"], stdout=subprocess.PIPE, text=True)  # takes its whole 2 s: beside the rest
    for path, want in {"/ok": False, "/deny": True, "/same": True, "/nohead": True, "/self": True, "/none": True, "/us": False, "/anyport": False,
                       "/https": True, "/two": True, "/tologin": True, "/file": None, "/away": None, "/otherport": None}.items():
        t = time.time()
        q = tool(url=U + path)["pane"]
        need(q["blocked"] is want and (want is False or q["why"]) and time.time() - t < 3, f"{path}: blocked {q['blocked']} ({q['why']}), {time.time() - t:.1f} s")
        need(q["kind"] == "url" and q["url"] == U + path, f"{path}: {q}")
    need(all(c is None for _, _, c in App.seen), "cookies sent")
    need(not any(p == "/inside" for _, p, _ in App.seen), "followed a redirect to another host")

    # a slow url, then something else: the last call wins
    for later in (dict(html="LATER"), dict(url=U + "/ok"), dict(action="close")):
        tool(html="before"); App.seen.clear(); got = []
        th = threading.Thread(target=lambda: got.append(tool(url=U + "/late"))); th.start()
        until(lambda: App.seen)
        b = tool(**later); th.join()
        need(b["ok"] and pane() == b["pane"] and got[0]["pane"] == b["pane"] and got[0].get("overtaken"), f"a slow url overtook {later}: {pane()}")

    need((out := slow.communicate(timeout=8)[0].split()) == ["None", "True"], f"a site that does not answer: {out}")

    # half an emoji
    for bad in (dict(html="x\ud83dy"), dict(html="x", title="t\ud83d")):
        try:
            q = tool(**bad)
            need(q["ok"] and q["pane"]["title"] in ("Page", "t\ufffd"), f"half an emoji: {q}")
        except (OSError, http.client.HTTPException) as err:
            need(False, f"half an emoji dropped the connection: {err!r}")
    need(tool(html="\U0001f600")["ok"] and "\U0001f600".encode() in req("GET", pane()["url"])[2], "a whole emoji")
    need(not list((T / "home/.cache/team-kit/panes").glob(".*")), "a .tmp file stays behind")
    a = tool(url=U.replace("127.0.0.1", "localhost") + "/ok")
    need(a["link"].startswith("http://localhost:") and a["pane"]["blocked"] is False, f"link for a localhost app: {a['link']}")

    # a restart keeps it, also when killed
    tool(file=str(S / "index.html"), width=60)
    req("GET", pane()["url"] + "app.js"); before = pane()
    need((T / "home/.cache/team-kit/panes" / f"{sid}.json").stat().st_mode & 0o077 == 0, "others can read the state file")
    srv.send_signal(signal.SIGKILL); srv.wait()
    srv, port = start(port)
    need(req("GET", before["url"])[0] == 200, "the frame's address does not answer after a restart")
    need(pane() == before, f"after a restart: {pane()} was {before}")
    (S / "app.js").write_text("// saved after the restart")
    need(pane()["v"] == before["v"] + 1, "after a restart, saving a file next to the page does not reload it")
    # the open page still has the old token: closing by hand and saving a setting go through all the same
    got = page(tok)
    need(pane() is None and got.get("says") == "", f"closed by hand after a restart: {got}, still shown: {pane() is not None}")
    need(got.get("save", {}).get("ok") and (T / "home/.claude/team-kit/lead.md").read_text() == "after a restart", f"a setting saved after a restart: {got}")
    port, real_port = 1, port  # nothing answers there
    got = page(tok); port = real_port
    need(got.get("says", "").startswith("Not closed: ") and got["save"].get("error"), f"no server: the page must say so: {got}")
    tok = json.loads(req("GET", "/api/whoami", X_Team_Kit_Plugin="1")[2])["token"]
    listening()
    before = tool(file=str(S / "index.html"))["pane"]
    hand(action="close")
    need(pane() is None and req("GET", before["url"])[0] == 404 and until(lambda: events[-1] is None), "close")
    a = tool()
    need(a["ok"] and a["pane"] is None and a["closed"]["by"] == "person", f"asked after closing: {a}")
    need(tool(html="x")["pane"]["rev"] > before["rev"], "rev fell after a close")
finally:
    srv.kill(); srv.wait(); tmp.cleanup()
print("\n".join(fails) if fails else f"{n} side window checks")
sys.exit(bool(fails))
