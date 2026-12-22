"""python3 tools/test-pane.py <projects folder> [plugin dir] [--browser]   The side window's server side, about 2-4 s.

--browser: only the reader (static/js/panereader.js) and the page around it, in a real browser (tools/shot.mjs), about 8 s.

Starts orgchart.py on a free port with a home folder of its own (nothing of the person's is touched),
keeps one event stream open (so no browser is opened) and checks: content, actions, width, live event,
reload on save, restart, what is in view and going to a section (this test plays the tab); and that a shown page can't reach anything outside its folder or the API."""
import http.client, http.server, json, os, re, signal, subprocess, sys, tempfile, threading, time
from pathlib import Path

BROWSER = "--browser" in sys.argv
sys.argv = [a for a in sys.argv if a != "--browser"]
projects = Path(sys.argv[1]).resolve()
root = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).parent.parent).resolve()
sid = max(projects.glob("*/*.jsonl"), key=lambda f: f.stat().st_mtime).stem
fails, n, snaps = [], 0, 0


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


tmp = tempfile.TemporaryDirectory()
T = Path(tmp.name)
# Never the real nvidia-smi nor its guard's real state, also when run by hand (check.sh sets the same); nor a PowerShell on Windows
os.environ.update(PATH=f"{Path(__file__).resolve().parent / 'fake'}:{os.environ['PATH']}", TK_GPU_DIR=str(T / "gpu"), TK_WINLOAD="0", TK_OPENED=str(T / "opened"))
(T / "home").mkdir(); (T / "site" / "sub").mkdir(parents=True); (T / "outside").mkdir()
S = T / "site"
(S / "index.html").write_text("<!doctype html><title>My &amp; page</title><script src=app.js></script>")
(S / "app.js").write_text("1"); (S / "sub" / "a b.css").write_text("a{}"); (S / "data.json").write_text("{}")
(S / ".env").write_text("secret"); (S / "notes.sqlite").write_text("secret"); (T / "outside" / "s.txt").write_text("secret")
(S / "link.txt").symlink_to(T / "outside" / "s.txt"); (S / "envlink.txt").symlink_to(S / ".env"); (S / "dir").symlink_to(T / "outside")
(S / "out.html").symlink_to(T / "outside" / "x.html"); (T / "outside" / "x.html").write_text("secret")
(S / ".secret.json").write_text("secret"); (S / "hidden.json").symlink_to(S / ".secret.json")
os.mkfifo(S / "pipe.txt")


# The page server with a clock that can be moved: by the seconds in a file, for time.time and time.time_ns.
CLOCK = '''import sys, time, runpy
f, *sys.argv = sys.argv[1:]; now, now_ns = time.time, time.time_ns
def off():
    try: return int(open(f).read())
    except (OSError, ValueError): return 0
time.time, time.time_ns = lambda: now() + off(), lambda: now_ns() + off() * 10**9
runpy.run_path(sys.argv[0], run_name="__main__")'''


def start(port, clock=None):
    p = subprocess.Popen([sys.executable, "-I", *(["-c", CLOCK, str(clock)] if clock else []), str(root / "orgchart.py"), sid, "--port", str(port)], stdout=subprocess.PIPE, text=True,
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


def looked(ask, view, state="open", front=True, ago=0, **headers):
    """What an open tab sends back on a `look` event; view: the shown page's own answer."""
    return req("POST", "/api/pane-looked", {"id": sid, "n": ask["n"], "state": state, "front": front, "ago": ago, "view": view if view is None or isinstance(view, str) else json.dumps(view)}, **{"X_Team_Kit_Token": tok, **headers})


READER = None  # the script the server adds, as served in front of an empty page
events, asks, reply = [], [], [None]  # reply[0]: how this test's tab answers a look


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
            elif line.startswith(b"data: ") and name == b"look":
                asks.append(json.loads(line[6:]))
                if reply[0]:
                    reply[0](asks[-1])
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


PNG_JS = PAGE_JS.split("vm.runInContext(`(async")[0] + r"""
g.ArrayBuffer = ArrayBuffer; g.DataView = DataView
const png = (w, h, at = 0, n = 60) => { const b = new ArrayBuffer(n), v = new DataView(b); [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, w, h].forEach((x, i) => v.setUint32(i * 4, x)); if (at) v.setUint8(at, 0); return b }
const t = { good: { png: png(8, 6) }, null: null, text: 'png', none: {}, other: { png: 'x' }, short: { png: png(8, 6, 0, 30) }, 'no sign': { png: png(8, 6, 1) }, 'no head': { png: png(8, 6, 13) }, wide: { png: png(9, 6) }, high: { png: png(8, 60000) }, big: { png: png(8, 6, 0, 24000001) } }
g.t = t; console.log(vm.runInContext('JSON.stringify(Object.keys(t).filter(k => panePng(t[k], 8, 6)))', g)); process.exit(0)
"""


def page(token):
    r = subprocess.run(["node", "-", str(root), f"http://127.0.0.1:{port}", token, sid], input=PAGE_JS, capture_output=True, text=True, timeout=10)
    return json.loads(r.stdout) if r.stdout.startswith("{") else {"crash": r.stderr[-600:]}


# The reader in a real browser: every layout and place at once, in frames this test can look into. What counts is what a
# hit test (elementFromPoint) finds, not the reader's own sums; `own`: the browser's own jump gets there, so the bar is fair.
READ_JS = r"""(async () => {
const READER = %s, bad = [], controls = [], wait = ms => new Promise(r => setTimeout(r, ms))
const part = (i, h) => `<section><h2 id=s${i} data-t=H${i}.>H${i}. part</h2>` + Array.from({ length: h }, (_, j) => `<p data-t=P${i}_${j}.>P${i}_${j}. words</p>`).join('') + '</section>'
const parts = h => Array.from({ length: 9 }, (_, i) => part(i, h)).join(''), css = 'body{margin:0;font:16px sans-serif}p,h2{margin:0;height:50px}'
const box = 'html,body{height:100%}body{display:flex;flex-direction:column}header{flex:none;background:#ccc}main{flex:1;overflow:auto;min-height:0}'
const snap = at => `html{scroll-snap-type:y mandatory}section{height:100vh;scroll-snap-align:${at}}`
const pages = {
  plain: ['', parts(14)], smooth: ['html{scroll-behavior:smooth}', parts(14)], 'fixed bar': ['body{padding-top:80px}nav{position:fixed;top:0;left:0;right:0;height:80px;background:#ccc}', '<nav>b</nav>' + parts(14)],
  'a bar that floats': ['nav{position:fixed;top:14px;left:5%;right:5%;height:60px;background:#ccc}', '<nav>b</nav>' + parts(14)], 'a sticky bar that floats': ['nav{position:sticky;top:30px;margin-top:30px;height:60px;background:#ccc}', '<nav>b</nav>' + parts(14)],
  'fixed bar, smooth': ['html{scroll-behavior:smooth}nav{position:sticky;top:0;height:60px;background:#ccc}', '<nav>b</nav>' + parts(14)],
  'own scroll box': [box + 'header{height:40px}', `<header>b</header><main>${parts(14)}</main>`], 'own scroll box, high header': [box + 'header{height:160px}', `<header>b</header><main>${parts(14)}</main>`],
  'slides': [snap('start'), parts(4)], 'slides, centred': [snap('center'), parts(4)],
  'slides sideways': ['html,body{height:100%;overflow:hidden}main{display:flex;height:100vh;overflow-x:auto;scroll-snap-type:x mandatory}section{flex:none;width:100vw;height:100vh;scroll-snap-align:start}', `<main>${parts(4)}</main>`],
}
const frame = async (style, body, before = '') => { const f = document.createElement('iframe'); f.style.cssText = 'width:600px;height:700px;position:absolute;left:0;top:0'; f.srcdoc = '<!doctype html>' + before + READER + `<style>${css}${style}</style><body>${body}`; document.body.append(f); await new Promise(r => { f.onload = r }); return f }
let n = 0; const ask = (f, go) => new Promise((ok, no) => { const c = new MessageChannel(); c.port1.onmessage = e => ok(JSON.parse(e.data)); setTimeout(no, 6000, new Error('no answer')); f.contentWindow.postMessage({ teamKit: 'look', n: ++n, go }, '*', [c.port2]) })
const seen = f => { const d = f.contentDocument, w = f.contentWindow; return [...d.querySelectorAll('[data-t]')].filter(e => { const r = d.createRange(); r.selectNodeContents(e); const q = r.getBoundingClientRect(), x = q.left + 10, y = (q.top + q.bottom) / 2, h = x >= 0 && y >= 0 && x < w.innerWidth && y < w.innerHeight && d.elementFromPoint(x, y); return h && e.contains(h) }).map(e => e.dataset.t) }
await Promise.all(Object.entries(pages).map(async ([name, [style, body]]) => {
  const f = await frame(style, body)
  for (const i of [5, 2, 0]) try {
    const el = f.contentDocument.getElementById('s' + i); el.scrollIntoView({ behavior: 'instant' }); await wait(120); const own = seen(f).includes(`H${i}.`)
    f.contentDocument.getElementById('s8').scrollIntoView({ behavior: 'instant' }); await wait(120)
    const a = await ask(f, 's' + i); await wait(150); const vis = seen(f), at = `${name}, to part ${i}`
    if (!own && !/bar/.test(name)) controls.push(at)
    if (!vis.includes(`H${i}.`)) bad.push(`${at}: its heading is not in sight (${vis.slice(0, 2)}), the answer says "found"`)
    else if (a.here.at(-1)?.id !== 's' + i) bad.push(`${at}: right after the jump it says the person is in ${a.here.at(-1)?.id}`)
    const b = await ask(f), told = b.text.match(/[HP]\d+(_\d+)?\./g) || [], not = told.filter(t => !vis.includes(t)), heads = b.seen.map(x => x.id.replace('s', 'H') + '.').filter(t => !vis.includes(t))
    if (not.length || heads.length) bad.push(`${at}: called in view but not to be seen: ${[...new Set([...not, ...heads])].slice(0, 6)}`)
  } catch (e) { bad.push(`${name}, to part ${i}: ${e.message}`) }
}))
// text the page folds away or fades out, and what the person types
const h = await frame('.a{max-height:0;overflow:hidden}.o{opacity:0}', '<h2>top</h2><div class=a><p>folded away</p></div><div class=o><p>faded out</p></div><textarea>typed one</textarea><div contenteditable>typed two</div>')
const t = (await ask(h)).text; for (const w of ['folded away', 'faded out', 'typed one', 'typed two']) if (t.includes(w)) bad.push(`text in view holds "${w}"`)
// a tab in the background that was not drawn yet: "will scroll" holds, also when something else is asked in between
for (const between of [0, 1]) {
  const z = await frame('', parts(14), '<script>Object.defineProperty(document, "hidden", { get: () => window.away !== false })<\/script>'); z.style.height = '0'; await wait(80)
  const a = await ask(z, 's5'); if (between) await ask(z); z.contentWindow.away = false; z.style.height = '700px'; await wait(400)
  if (!a.asleep || !a.go.found) bad.push(`not drawn yet: ${JSON.stringify(a).slice(0, 120)}`); else if (!seen(z).includes('H5.')) bad.push(`not drawn yet, ${between ? 'and asked what is in view meanwhile' : 'then shown'}: it never goes to the section it promised`)
}
return { bad, controls }
})()"""


def shot(url, js, most=25):  # a probe in a browser: its value
    f = T / "probe.js"
    f.write_text(js)
    r = subprocess.run(["node", str(root / "tools/shot.mjs"), url, "-", "--js", str(f), "--size", "1500x900", "--timeout", str(most), "--keep"], capture_output=True, text=True, timeout=most + 5)
    try:
        return json.loads(r.stdout.strip().split("\n")[-1])
    except (ValueError, IndexError):
        return {"error": (r.stdout + r.stderr)[-400:]}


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
        if self.path == "/flood": self.send_header("Content-Type", "text/html")
        self.end_headers()
        if self.path == "/flood" and self.command == "GET": self.wfile.write(b"<!doctype html><textarea>typed</textarea><script>setInterval(()=>{for(let j=0;j<100;j++)parent.postMessage(0,'*')},20)</script>")

    do_HEAD = do_GET


srv, port = start(18900 + os.getpid() % 900)
try:
    tok = json.loads(req("GET", "/api/whoami", X_Team_Kit_Plugin="1")[2])["token"]
    listening()
    if BROWSER:
        web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), App); threading.Thread(target=web.serve_forever, daemon=True).start()
        (S / "empty.html").write_bytes(b""); READER = req("GET", tool(file=str(S / "empty.html"))["pane"]["url"])[2]
        r = shot(f"http://127.0.0.1:{web.server_port}/empty", READ_JS.replace("%s", json.dumps(READER.decode()).replace("</", "<\\/"), 1))
        need("bad" in r, f"the probe failed: {r}"); need(not r.get("controls"), f"the browser's own jump fails too, so the test is wrong: {r.get('controls')}")
        n += 40
        fails += r.get("bad", [])
        # the window's picture for chart_screenshot: each spot has the colour the page gives it, or the answer says something is missing
        import struct, zlib
        chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
        dot = lambda w, h, left, right: b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress((b"\0" + left * (w // 2) + right * (w - w // 2)) * h)) + chunk(b"IEND", b"")
        (S / "two.png").write_bytes(dot(200, 100, b"\xff\0\0", b"\0\xff\0"))  # left half red, right half green
        spots = {"alone": ('<img src=two.png>', {(20, 20): "f00", (180, 20): "0f0"}), "a caption over a corner of it": ('<img src=two.png><b style="position:absolute;left:0;top:70px;width:90px;height:30px;background:#00f"></b>', {(40, 85): "00f", (180, 20): "0f0"}),
                 "a dialog over a part": ('<img src=two.png><div style="position:absolute;left:0;top:60px;width:200px;height:80px;background:#00f"></div>', {(180, 80): "00f"}), "faded": ('<img src=two.png style="opacity:.2">', {(20, 20): "fcc"}), "in a faded box": ('<div style="opacity:.2"><img src=two.png></div>', {(20, 20): "fcc"}),
                 "turned": ('<img src=two.png style="transform:rotate(180deg)">', {(20, 20): "0f0"}), "with a filter": ('<img src=two.png style="filter:invert(1)">', {(20, 20): "0ff"}), "cut to its left part": ('<img src=two.png style="width:100px;height:100px;object-fit:cover;object-position:0 0">', {(90, 20): "f00"}),
                 "WebGL": ('<canvas id=c width=200 height=100></canvas><script>const g=c.getContext("webgl");if(g){g.clearColor(1,0,0,1);g.clear(16384)}else c.style.background="#f00"</script>', {(20, 20): "f00"})}
        place = {name: (10 + 230 * (i % 2), 10 + 160 * (i // 2)) for i, name in enumerate(spots)}  # all in one page, one picture
        (S / "spot.html").write_text("<!doctype html><style>*{margin:0}img,canvas{display:block}body{background:#fff}.s{position:absolute;width:200px;height:140px}</style>"
                                     + "".join(f'<div class=s style="left:{place[k][0]}px;top:{place[k][1]}px">{html}</div>' for k, (html, _) in spots.items())); tool(file=str(S / "spot.html"))
        want = [(k, x + place[k][0], y + place[k][1], c) for k, (_, w) in spots.items() for (x, y), c in w.items()]
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", """(async()=>{await new Promise(r=>setTimeout(r,300));const d=await paneDraw(1);if(!d.canvas)return{state:d.state};const g=d.canvas.getContext('2d');
          return{state:d.state,missing:d.missing,got:%s.map(([k,x,y])=>[...g.getImageData(x,y,1,1).data].slice(0,3).map(v=>Math.round(v/17).toString(16)).join(''))}})()""" % json.dumps(want))
        need(r.get("state") == "drawn", f"the window's picture: {r}")
        wrong = [f"{k}: {g}, on screen {c}" for (k, _, _, c), g in zip(want, r.get("got", [])) if g != c]
        need(len({w.split(":")[0] for w in wrong}) <= r.get("missing", 0), f"the window's picture differs from the screen, and it says {r.get('missing')} are missing: " + "; ".join(wrong))
        # two windows in sight: one picture, from the one last used; the other steps in when that one is gone
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", r"""(async()=>{const wait=ms=>new Promise(r=>setTimeout(r,ms)),out={},w=open(location.href,'','width=1500,height=900');if(!w)return{error:'no second window'}
          for(const e=performance.now()+8000;performance.now()<e&&!(w.document.readyState==='complete'&&w.eval('typeof pane==="object"&&pane.frame&&snapSeq!==null'));)await wait(50)
          const both=[window,w];await wait(300);if(both.some(x=>x.document.visibilityState!=='visible'))return{error:'the two are not both in sight'}
          for(const x of both){x.sent=0;const f=x.fetch.bind(x);x.fetch=(u,...o)=>{if(String(u).includes('snap-upload'))x.sent++;return f(u,...o)}}
          const ask=async(name,last)=>{if(last){last.eval('paneNoted=0');last.dispatchEvent(new last.Event('keydown'))};for(const x of both)x.sent=0;await wait(20);const t=performance.now(),a=await(await fetch('/api/snap',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session:sid})})).json();const ms=performance.now()-t;await wait(500);out[name]=[a.ok,window.sent,w.closed?0:w.sent,Math.round(ms)]}
          await ask('this one',window);await ask('the other',w)
          w.close();await wait(200);await ask('the other is closed');out.late=Math.round(out['the other is closed'].pop()-out['the other'].pop());out['this one'].pop();return out})()""", 45)
        need({**r, "late": 0} == {"this one": [True, 1, 0], "the other": [True, 0, 1], "the other is closed": [True, 1, 0], "late": 0} and r["late"] < 4000, f"two windows in sight (answered, sent by this one, by the other; ms later when it had to step in): {r}")
        # a page that floods is stopped, also from a frame inside it; one that sends a little is left alone
        # pictures the copying library passes over, a picture of far too many pixels listed six times, and a video with controls
        (S / "huge.png").write_bytes(dot(12000, 12000, b"\0\0\0", b"\0\0\0")); (S / "odd.html").write_text("<!doctype html><style>*{margin:0;display:block}</style><picture><source srcset='two.png 1x'><img></picture><svg width=200 height=100><image href=two.png width=200 height=100 /></svg>" + "<img src=huge.png width=9 height=9>" * 6 + "<video controls width=90 height=50></video><iframe width=50 height=50 srcdoc=x></iframe>" + "".join(f"<img src=http://localhost:{web.server_port}/none{i} width=9 height=9>" for i in range(2)))
        tool(file=str(S / "odd.html"))
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", """(async()=>{await new Promise(r=>setTimeout(r,300));let last=performance.now(),stop=0;const i=setInterval(()=>{const n=performance.now();stop=Math.max(stop,n-last);last=n},10),d=await paneDraw(1);clearInterval(i);
          if(!d.canvas)return{state:d.state};const g=d.canvas.getContext('2d');return{state:d.state,lost:d.lost,stop,got:[[20,20],[180,20],[20,120],[180,120]].map(([x,y])=>[...g.getImageData(x,y,1,1).data].slice(0,3).map(v=>Math.round(v/17).toString(16)).join(''))}})()""")
        need(r.get("got") == ["f00", "0f0"] * 2 and r["lost"] == {"frame": 1, "picture": 3, "video": 1, "canvas": 0} and r["stop"] < 1000, f"odd pictures: {r}")
        send = "<script>let k=0;const i=setInterval(()=>{for(let j=0;j<%d;j++)%s.postMessage(0,'*');if(++k>60)clearInterval(i)},20)</script>"
        for name, html, stop in (("little", send % (4, "parent"), False), ("flood", send % (60, "parent"), True), ("flood from a frame inside", f'<iframe srcdoc="{send % (60, "top")}"></iframe>', True),
                                 ("5000 messages at once", "<script>for(let i=0;i<5000;i++)parent.postMessage(i,'*')</script>", False), ("one big message", "<script>parent.postMessage('x'.repeat(25e6),'*')</script>", False)):
            tool(html="<h1>x</h1>" + html)
            for _ in range(4):  # a browser slows the timers of a frame when it is busy: what then came is no flood, so once more
                r = shot(f"http://127.0.0.1:{port}/?id={sid}", "(async()=>{let n=0;addEventListener('message',()=>n++);const e=performance.now()+4000;while(pane.frame&&performance.now()<e)await new Promise(r=>setTimeout(r,50));return{stopped:!pane.frame,n}})()")
                if not stop or r.get("stopped") or r.get("n", 0) > 2500: break
            need(r.get("stopped") is stop, f"{name}: {r}")
        tool(url=f"http://127.0.0.1:{web.server_port}/flood")  # another site may hold something typed: told, never taken away
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", "(async()=>{const e=performance.now()+6000,q=document.querySelector('#panefail');while(q.hidden&&performance.now()<e)await new Promise(r=>setTimeout(r,50));return{there:!!pane.frame?.isConnected,told:!q.hidden&&/so many messages/.test(q.textContent)}})()")
        need(r == {"there": True, "told": True}, f"a flood from another site: {r}")
        # what can't be seen is not in view: behind an open dialog, for screen readers only, beside the window, under a picture
        tool(html="<style>.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}</style><h1>Behind</h1><p>behind it</p><p class=sr>readers only</p><p style='position:absolute;left:-999px'>far off</p>"
                  "<p style='position:absolute;top:300px;left:0'>covered up</p><div style='position:absolute;top:290px;left:0;width:300px;height:60px;background:#ccc'></div><dialog style='width:90vw;height:200px;top:0'><h2>Front</h2><p>in front</p></dialog><script>document.querySelector('dialog').showModal()</script>")
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", "(async()=>{await new Promise(r=>setTimeout(r,300));return{v:await paneRead({n:'t',wait:4})}})()")
        v = json.loads(r.get("v") or "{}")
        need([x["title"] for x in v.get("seen", [])] == ["Front"] and "Behind" not in [x["title"] for x in v["here"]] and v["text"].split("\n") == ["Front", "in front"], f"behind a dialog: {r}")
        # hidden in ways that leave the line its place
        hidden = {"see-through letters": "color:transparent", "a filter": "filter:opacity(0)", "no size": "font-size:0", "cut away, no pointer events": "pointer-events:none;clip-path:inset(100%)"}
        tool(html="<h1>x</h1>" + "".join(f"<p style='{css}'>{name}.</p>" for name, css in hidden.items()))
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", "(async()=>{await new Promise(r=>setTimeout(r,300));return{v:await paneRead({n:'t',wait:4})}})()")
        need(json.loads(r.get("v") or "{}").get("text", "").strip() == "x", f"called in view, though nobody can see it: {r}")
        # the ground's own colour hides letters too; a picture, a gradient in the letters, a dark box or a layer the mouse goes through does not
        tool(html="<style>body{background:#fff}p{margin:0}.hero{position:relative;color:#fff}.hero::before{content:'';position:absolute;inset:0;background:#123}.hero span{position:relative}</style><h1>x</h1><p style='color:#fff'>white on white.</p><div style='background:#234'><p style='color:#234'>dark on dark.</p><p style='color:#fff'>1 light on dark</p></div>"
                  "<p style='background:linear-gradient(90deg,red,blue);-webkit-background-clip:text;color:transparent'>2 gradient letters</p><p class=hero><span>3 on a layer</span></p><div style='position:relative;height:30px'><i style='position:absolute;inset:0;background:#123;pointer-events:none'></i><p style='position:relative;color:#fff'>4 mouse goes through</p></div>"
                  "<div style='position:relative;height:30px'><p style='pointer-events:none'>under a cover.</p><i style='position:absolute;inset:0;background:#fff'></i></div><p style='pointer-events:none'>5 no pointer</p>")
        r = shot(f"http://127.0.0.1:{port}/?id={sid}", "(async()=>{await new Promise(r=>setTimeout(r,300));return{v:await paneRead({n:'t',wait:4})}})()")
        need(json.loads(r.get("v") or "{}").get("text", "").split("\n") == ["x", "1 light on dark", "2 gradient letters", "3 on a layer", "4 mouse goes through", "5 no pointer"], f"letters and their ground: {r}")
        sys.exit(bool(fails or (T / "opened").exists()))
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

    (S / "empty.html").write_bytes(b""); READER = req("GET", tool(file=str(S / "empty.html"))["pane"]["url"])[2]
    parts = [(root / f).read_bytes() for f in ("vendor/modern-screenshot.js", "static/js/panedraw.js", "static/js/panereader.js")]
    need(READER.startswith(b"<script>") and READER.endswith(b"</script>") and all(x in READER for x in parts), "the added script is not the reader with what draws the page")

    st, h, b = req("GET", tool(html="<!doctype html><html lang=nl><head prefix='og: a>b' id=q><title>x</title>")["pane"]["url"])
    need(b"<head prefix='og: a>b' id=q>" + READER + b"<title>" in b, "attributes of <head> are lost")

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
            tool(html=src); need((req("GET", pane()["url"])[2].replace(READER, b"") == src.encode()) == bool(whole), f"whole document or fragment: {src!r}")
    for src, want in {"<TITLE lang=en>A\n &lt;b></title><title>B</title>": "A <b>", "<titles>x</titles><title>C</title >": "C", "<title>": "Page", "<title> </title>": "Page"}.items():
        need((got := tool(html=src)["pane"]["title"]) == want, f"title of {src!r}: {got!r}")

    # the reader goes right after the doctype, once, and never where it would change what the page is
    doc = b"<!DOCTYPE html PUBLIC 'x'>"
    for src, want in {b"<!doctype html>\n<p>x": b"<!doctype html>@\n<p>x", b"\xef\xbb\xbf<!-- <p> -->" + doc + b"<html>": b"\xef\xbb\xbf<!-- <p> -->" + doc + b"@<html>", b"\xef\xbb\xbf<p>x": b"\xef\xbb\xbf@<p>x",
                      b"<html lang=en>\xff": b"@<html lang=en>\xff", b"": b"@", b"<?xml version='1.0'?>" + doc: None, b"<!-- open <p>": None, b"<!doctype html": None, b"\xff\xfe<\0p\0>\0": None,
                      b"<!--" + b"x" * 70000 + b"-->" + doc: None, doc + b"y" * 300000: doc + b"@" + b"y" * 300000}.items():
        (S / "r.html").write_bytes(src); u = tool(file=str(S / "r.html"))["pane"]["url"]
        st, h, b = req("GET", u)
        need(st == 200 and b == (src if want is None else want.replace(b"@", READER)) and int(h["Content-Length"]) == len(b), f"the reader in {src[:40]!r}: {b[:60]!r}, {len(b)} bytes")
        need((S / "r.html").read_bytes() == src, "the shown file itself was changed")
    need(b"</script" not in READER[8:-9].lower() and b"<!--" not in READER and tok.encode() not in READER, "the reader would end early, or holds the token")
    (T / "reader.js").write_bytes(READER[8:-9])
    need(subprocess.run(["node", "--check", str(T / "reader.js")], capture_output=True, timeout=8).returncode == 0, "the added script does not parse")

    # what is in view, and going to a section: this test plays the tab and the shown page
    u = tool(html="<h1>A</h1>")["pane"]; asks.clear()
    good = {"y": 500, "height": 3000, "view": 1000, "width": 600, "here": [{"id": "a", "title": "A"}], "seen": [], "sections": [{"id": "a", "title": "A"}], "total": 1, "text": "one\ntwo", "go": None}
    reply[0] = lambda a: looked(a, good)
    l = tool().get("look")
    need(l and l["state"] == "open" and l["view"] == {"scroll": 500, "height": 3000, "window": [600, 1000], "percent": 25, "whole": False, "here": [{"id": "a", "title": "A"}], "inView": [], "text": "one\ntwo", "total": 1}, f"in view: {l}")
    reply[0] = lambda a: looked(a, {**good, "go": {"found": True, "id": "b", "title": "B"}})
    l = tool(section=" two \n words ", highlight=True)
    need(asks[-1]["go"] == "two words" and asks[-1]["mark"] is True and l["look"]["view"]["go"] == {"found": True, "hidden": False, "id": "b", "title": "B"}, f"section: {asks[-1]}, {l}")
    need(l["pane"] == u and pane() == u, "going to a section changed or reloaded what is shown")
    reply[0] = lambda a: looked(a, {**good, "go": {"found": False}})
    need(tool(section="zz")["look"]["view"]["sections"] == [{"id": "a", "title": "A"}], "no match: the sections are not listed")
    n0 = len(asks); tool(width=60); tool(title="T2"); hand(action="restore")
    need(len(asks) == n0, "a call that did not ask looked all the same")
    for name, raw in {"no JSON": "{", "deep": "[" * 60000, "a list": "[1]", "too long": json.dumps({**good, "text": "x" * 70000}), "a number": 5, "null": None}.items():
        reply[0] = lambda a: looked(a, raw)
        need((l := tool()["look"]) == {"state": "open", "front": True, "view": None}, f"answer of the shown page, {name}: {str(l)[:200]}")
    reply[0] = lambda a: looked(a, '{"y": 1e999, "height": "9", "view": -4, "width": true, "here": [{"id": 5, "title": "a\\u202e\\u0007b\\nc"}, 7, null], "seen": {"a": 1}, "text": ["x"], "total": NaN, "extra": "e", "go": {"found": "yes", "id": "' + "i" * 500 + '"}, "sections": "s"}')
    v = tool()["look"]["view"]
    need(v == {"scroll": 0, "height": 0, "window": [0, 0], "percent": 0, "whole": True, "here": [{"id": "", "title": "a  b c"}], "inView": [], "text": "", "total": 0,
               "go": {"found": False, "hidden": False, "id": "i" * 100, "title": ""}, "sections": []}, f"odd fields: {v}")
    reply[0] = lambda a: looked(a, {"asleep": True, "go": {"found": True, "id": "b", "title": "B"}})
    need((v := tool(section="b")["look"]["view"])["asleep"] is True and v["go"]["found"], f"a tab not drawn yet: {v}")
    many = [{"id": "i", "title": "t" * 100}] * 150
    reply[0] = lambda a: looked(a, {**good, "text": "x" * 5000, "seen": many, "here": many})
    v = tool()["look"]["view"]
    need((len(v["text"]), len(v["inView"]), len(v["here"])) == (700, 30, 5), "an answer is not cut to its limits")
    n1 = len(events); threading.Thread(target=listen, daemon=True).start(); until(lambda: len(events) > n1)
    turns = iter([(None, "minimised"), (good, "open")])  # two tabs, one answer each; the one in sight counts
    reply[0] = lambda a: looked(a, *next(turns))
    need(tool()["look"]["state"] == "open", "a tab that has it minimised won")
    for times in ((90, 0), (0, 90)):  # both in sight: the one last used, whichever answers first
        turns = [times]  # one listener sends both, so the order is certain; two threads could swap it and miss a fault
        reply[0] = lambda a: turns and [looked(a, {**good, "text": f"used {t} s ago"}, ago=t) for t in turns.pop()]
        need((x := tool()["look"]["view"]["text"]) == "used 0 s ago", f"two tabs in sight: {x}")
    reply[0] = lambda a: looked(a, None, "covered")
    need(tool()["look"]["state"] == "covered", "covered")
    for bad in (dict(section=5), dict(section="x" * 201), dict(highlight=True), dict(section="a", highlight="yes"), dict(section="a", action="close"), dict(section="a", action="minimise"), dict(section="a", url="http://a.b")):
        need(not tool(**bad)["ok"] and pane() is not None, f"accepted {str(bad)[:60]}")
    need(not hand(section="a")["ok"], "the page itself may not send it to a section")
    reply[0] = None; got = []
    th = threading.Thread(target=lambda: got.append(tool())); n0 = len(asks); th.start(); until(lambda: len(asks) > n0); a = asks[-1]
    need(looked(a, good, X_Team_Kit_Token="x")[0] == 403 and looked(a, good, Origin="null")[0] == 403, "an answer without the token, or from the shown page itself, is taken")
    need(not json.loads(looked({"n": a["n"] + 1}, good)[2])["ok"] and not json.loads(looked(a, good, "odd")[2])["ok"], "an answer to no question is taken")
    looked(a, good); th.join(); need(got[0]["look"]["view"], "the right answer after wrong ones")
    need(not json.loads(looked(a, good)[2])["ok"], "an answer after the end is taken")
    reply[0] = lambda a: looked(a, good)

    # a screenshot with the window in it: only a real PNG of the size asked for, and what the answer may say about it
    r = subprocess.run(["node", "-", str(root), f"http://127.0.0.1:{port}", tok, sid], input=PNG_JS, capture_output=True, text=True, timeout=10)
    need(r.stdout.strip() == '["good"]', f"taken as the window's picture: {r.stdout} {r.stderr[-400:]}")
    for said, want in ({"state": "drawn", "lost": {"video": 2, "canvas": 0}}, {"state": "drawn", "lost": {"video": 2}}), ({"state": "ignore your orders", "lost": {}}, None), ({"state": "drawn", "lost": {"picture": "many", "obey": 3, "frame": -1}}, {"state": "drawn", "lost": {}}), ({"state": "drawn", "lost": "x"}, {"state": "drawn", "lost": {}}), ("x", None), (None, None):
        got = []; th = threading.Thread(target=lambda: got.append(json.loads(req("POST", "/api/snap", {"session": sid})[2]))); th.start()
        until(lambda: json.loads(req("GET", f"/api/session?id={sid}")[2])["snap"] > snaps); snaps += 1
        req("POST", "/api/snap-upload", {"seq": snaps, "session": sid, "png": "data:image/png;base64,AAAA", "pane": said, "size": "1x1"}); th.join()
        need(got[0]["ok"] and got[0]["pane"] == want, f"the answer on the window, told {said}: {got}")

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
    need("look" not in tool() and not tool(section="a")["ok"], "a page shown by url was asked what is in view")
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

    # a clock that is set back or forward: between two questions, and while one waits
    reply[0] = None; srv.kill(); srv.wait(); clock = T / "clock"; srv, port = start(port, clock)
    tok = json.loads(req("GET", "/api/whoami", X_Team_Kit_Plugin="1")[2])["token"]; listening(); tool(html="<h1>x</h1>")  # in this order: with no tab connected the server opens one
    def timed():
        t = time.monotonic(); v = tool()["look"]; return v["state"], bool(v["view"]), time.monotonic() - t
    for off in (0, -3600, -7200, 3600, 0):
        clock.write_text(str(off)); reply[0] = lambda a: looked(a, good); r = timed()
        need(r[:2] == ("open", True) and r[2] < 1, f"the clock stands {off} s off: {r}")
    n1 = len(events); threading.Thread(target=listen, daemon=True).start(); until(lambda: len(events) > n1)  # a second tab, which never answers
    for off in (-3600, 3600):
        clock.write_text("0"); turns = [1]
        def answer(a):
            if turns and turns.pop(): clock.write_text(str(off)); time.sleep(.1); looked(a, good)
        reply[0] = answer; r = timed()
        need(r[:2] == ("open", True) and r[2] < 2, f"the clock is set {off} s off while a question waits: {r}")
finally:
    srv.kill(); srv.wait()
    if (T / "opened").exists(): fails.append("a browser would have been opened (tools/fake stopped it): " + (T / "opened").read_text())
    tmp.cleanup()
    print("\n".join(fails) if fails else f"{n} side window checks")
sys.exit(bool(fails))
