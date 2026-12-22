"""python3 tools/test-say-live.py [plugin dir]   Writing to Claude on the page, with a real Claude Code (about 30 s).

An interactive `claude` in a tmux server of its own, with a home and config folder of its own and tools/fake/api.mjs in
place of the Claude API: no login, no cost, nothing of the person's is read or written. The page runs in the
warm browser (tools/browser/tabs.mjs; run tools/shot.mjs once with --keep first). Needs claude, tmux and node."""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time, uuid
from pathlib import Path

here = Path(__file__).resolve().parent
root = Path(sys.argv[1] if len(sys.argv) > 1 else here.parent).resolve()
T = Path(tempfile.mkdtemp(prefix="tk-say-")); SID = str(uuid.uuid4()); fails, n = [], 0
PORT = 8784  # the last port the plugin looks at
work = T / "work"; cfg = T / "home" / ".claude"; work.mkdir(); cfg.mkdir(parents=True)
plugin = T / "plugin"; shutil.copytree(root, plugin, ignore=shutil.ignore_patterns(".git", "types", "__pycache__", ".wt-*"))  # a copy: it is changed to make the plugin reload
key = "sk-ant-fake-key-000000"
(cfg / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 3, "customApiKeyResponses": {"approved": [key[-20:]], "rejected": []},
                                              "projects": {str(work): {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}))
procs = []


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


def until(f, s=10):
    end = time.time() + s
    while time.time() < end:
        try:
            if v := f():
                return v
        except (OSError, ValueError, IndexError, StopIteration):
            pass
        time.sleep(0.1)


env = {"HOME": str(T / "home"), "CLAUDE_CONFIG_DIR": str(cfg), "PATH": f"{here / 'fake'}:{os.environ['PATH']}", "TERM": "xterm-256color", "LANG": "C.UTF-8", "TK_NO_OPEN": "1", "TK_WINLOAD": "0", "TK_GPU_DIR": str(T / "gpu"),
       "ANTHROPIC_API_KEY": key, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1"}
tmux = lambda *a: subprocess.run(["tmux", "-L", f"tk-say-{os.getpid()}", *a], env=env, capture_output=True, text=True, timeout=9).stdout
screen = lambda: tmux("capture-pane", "-t", "s", "-p")


def typed(text):
    tmux("send-keys", "-t", "s", text, "Enter")


def server():
    log = open(T / "server.txt", "a")
    p = subprocess.Popen([sys.executable, "-I", str(plugin / "orgchart.py"), SID, "--port", str(PORT)], env=env, stdout=log, stderr=log); procs.append(p)
    until(lambda: "http" in (T / "server.txt").read_text() and page_port())
    return p


def page_port():
    import socket
    socket.create_connection(("127.0.0.1", PORT), 1).close()
    return True


JS = """const until=(f,ms=8000)=>new Promise(r=>{const t=performance.now(),i=setInterval(()=>{let v;try{v=f()}catch{}if(v||performance.now()-t>ms){clearInterval(i);r(v||null)}},25)}),nap=ms=>new Promise(r=>setTimeout(r,ms));
await until(()=>typeof say!=="undefined"&&say.now);
const type=t=>{sayBox.value=t;sayBox.dispatchEvent(new Event("input"))},key=(o={})=>sayBox.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true,...o}));
const inChat=t=>[...document.querySelectorAll("#tlchatin .msg.you .md")].filter(e=>e.textContent.includes(t)).length,out=()=>$("#sayout").innerText.replace(/\\n+/g," | ");
"""
tabs = None


def ask(**q):
    global tabs
    if not tabs:
        tabs = subprocess.Popen(["node", str(here / "browser/tabs.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True); procs.append(tabs)
    tabs.stdin.write(json.dumps(q) + "\n"); tabs.stdin.flush()
    a = json.loads(tabs.stdout.readline())
    return a if "error" in a else a["value"]


def page(js, tab="a"):
    """js in a tab that stays open; what it returns."""
    return ask(tab=tab, js=JS + js)


log = lambda: [json.loads(x) for x in next(cfg.glob(f"projects/*/{SID}.jsonl")).read_text().splitlines()]
def arrived(text):
    """How often the session's log has it as a message."""
    return sum(1 for e in log() if e.get("type") == "user" and (e.get("message") or {}).get("content") == text or (e.get("attachment") or {}).get("type") == "queued_command" and e["attachment"].get("prompt") == text)


try:
    api = subprocess.Popen(["node", str(here / "fake/api.mjs"), str(T / "api.jsonl")], stdout=subprocess.PIPE, text=True); procs.append(api)
    env["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{api.stdout.readline().strip()}"
    tmux("new-session", "-d", "-s", "s", "-x", "130", "-y", "45", "-c", str(work), *[x for k, v in env.items() for x in ("-e", f"{k}={v}")],
         f"claude --plugin-dir {plugin} --session-id {SID} --permission-mode default --allowedTools 'Bash(python3 -c:*)'")
    if not until(lambda: "manual mode" in screen(), 20):
        sys.exit("claude did not start:\n" + screen())
    typed("hello"); until(lambda: arrived("hello"))
    srv = server(); typed("/team-chart"); until(lambda: str(PORT) in screen())

    for t, w in ("a", 1270), ("b", 900):
        ask(tab=t, url=f"http://127.0.0.1:{PORT}/?id={SID}", width=w)
    r = page("return [sayBox.clientHeight>=sayBox.scrollHeight,sayBox.clientHeight]"); need(r and r[0] is True and r[1] >= 26, f"the empty box shows its words: {r}")
    page("await until(()=>say.now.on);sayBox.focus();return 1"); ask(tab="a", text="really typed", enter=True)
    r = page("""await until(()=>inChat("really typed")&&!out());return [sayBox.value,inChat("really typed")]"""); need(r == ["", 1], f"real typing and Enter: {r}")
    r = page("""sayBox.focus();type("idle one");key({shiftKey:true});key({isComposing:true});key({keyCode:229});await nap(150);const kept=sayBox.value;const seen=new Set();const i=setInterval(()=>seen.add(inChat("idle one")+(out().includes("idle one")?1:0)),15);
      key();key();await until(()=>inChat("idle one")&&!out());await nap(300);clearInterval(i);type("my draft\\nline 2");return {kept,box:sayBox.value,seen:[...seen],n:inChat("idle one"),hint:getComputedStyle($("#sayhint")).display}""")
    need(r.get("kept") == "idle one" and r.get("seen") == [1] and r["n"] == 1, f"Enter sends once, Shift+Enter and an input method don't, never shown twice or not at all: {r}")
    need(r.get("hint") == "block" and arrived("idle one") == 1, "one message in the session; the page says what it does not count as")
    r = page("""tlShow("call");await nap(200);const h=$("#say").hidden,d=$("#say").hidden||sayBox.value;tlShow("lead");await nap(200);setDay(true);await nap(200);const o=$("#say").hidden;setDay(false);await nap(200);return {h,o,back:!$("#say").hidden,box:sayBox.value}""")
    need(r == {"h": True, "o": True, "back": True, "box": "my draft\nline 2"}, f"other conversations: no box, the draft stays: {r}")
    page("sayBox.focus();sayBox.setSelectionRange(3,3);return 1"); ask(tab="a", reload=True)
    r = page("""await until(()=>sayBox.value);return {box:sayBox.value,at:document.activeElement===sayBox&&sayBox.selectionStart,bottom:$("#tldetail").getBoundingClientRect().top-$("#say").getBoundingClientRect().bottom,chat:$("#say").getBoundingClientRect().top-$("#tlchat").getBoundingClientRect().bottom}""")
    need(r.get("box") == "my draft\nline 2" and r["at"] == 3 and abs(r["bottom"]) < 2 and abs(r["chat"]) < 2, f"a reload keeps the draft; the box stands between chat and legend: {r}")
    r = page("return {box:sayBox.value}", "b"); need(r == {"box": ""}, f"another tab has a draft of its own: {r}")

    typed("RUN 5 please"); until(lambda: "Work for a while" in screen())
    r = page("""key();type("two");const s=await until(()=>out().includes("busy")&&out());return {s}""")
    need("my draft" in (r.get("s") or ""), f"waiting because Claude is busy: {r}")
    r = page("""type("from tab two");key();await nap(700);return {s:out()}""", "b"); need("my draft" in r.get("s", "") and "from tab two" in r["s"], f"both tabs see both: {r}")
    r = page("""await until(()=>inChat("my draft")&&inChat("from tab two")&&!out(),12000);return [inChat("my draft"),inChat("from tab two"),out(),sayBox.value]""")
    need(r == [1, 1, "", "two"] and arrived("my draft\nline 2") == arrived("from tab two") == 1, f"both arrived once: {r}")

    until(lambda: "esc to interrupt" not in screen()); typed("RUN 6 again"); until(lambda: screen().count("Work for a while"))
    page("""type("over restarts");key();await until(()=>out().includes("busy"));return 1""")
    srv.kill(); srv.wait()
    r = page("""type("server is gone");key();await until(()=>out().includes("reach"),12000);return {s:out()}""")
    need("Can't reach the org chart server" in r.get("s", "") and "Try again" in r["s"], f"a dead server: the reason, the text is kept: {r}")
    srv = server(); f = plugin / "hooks/register.ts"; f.write_text(f.read_text() + "\n// changed\n"); typed("/reload-plugins")
    r = page("""await until(()=>say.now?.on&&!out().includes("over restarts"),20000);$("#sayout [data-say=retry]")?.click();await until(()=>inChat("server is gone")&&!out(),12000);return [inChat("over restarts"),inChat("server is gone"),out()]""")
    need(r == [1, 1, ""] and arrived("over restarts") == arrived("server is gone") == 1, f"over a restart of the server and a reload of the plugin, each once: {r}")

    until(lambda: "esc to interrupt" not in screen()); typed("RUN 20 more"); time.sleep(1.5)
    page("""type("take it back");key();await until(()=>out().includes("busy"));return 1"""); tmux("send-keys", "-t", "s", "Escape")
    r = page("""type("");const s=await until(()=>out().includes("removed")&&out());$("#sayout [data-say=edit]").click();await until(()=>sayBox.value);return {s,box:sayBox.value,out:out()}""")
    need(r.get("box") == "take it back" and r["out"] == "" and arrived("take it back") == 0, f"Esc in the terminal: said, and the text back in the box: {r}")
    r = page("""type("/clear");key();await until(()=>out().includes("command"));const s=out();$("#sayout [data-say=drop]").click();await until(()=>!out());return {s,out:out()}""")
    need("only in the terminal" in r.get("s", "") and r["out"] == "", f"a command: {r}")

    typed("ASK please"); until(lambda: "Do you want" in screen())
    r = page("""const s=await until(()=>$("#saynote").innerText);type("yes");key();await until(()=>out().includes("answered"));return {s,o:out()}""")
    need("does not answer it" in (r.get("s") or "") and "answered in the terminal" in r["o"] and "Do you want" in screen() and arrived("yes") == 0, f"a permission prompt is not answered from the page: {r}\n{screen()[-900:]}")
    tmux("send-keys", "-t", "s", "1"); need(until(lambda: arrived("yes") == 1), "and the message comes after the answer")
    said = [m for m in ("idle one", "from tab two", "over restarts") if m in (T / "server.txt").read_text()]; need(not said, f"typed text in the server's output: {said}")
    # what the page can't do from inside the side window
    r = page("""const f=document.createElement("iframe");f.sandbox="allow-scripts";const got=new Promise(r=>addEventListener("message",e=>e.data?.tk&&r(e.data)));f.srcdoc=`<script>(async()=>{const o=[];for(const h of [{"Content-Type":"application/json","X-Team-Kit-Token":"${TOKEN}"},{"Content-Type":"text/plain"}])for(const mode of ["cors","no-cors"])o.push(await fetch("${location.origin}/api/say",{method:"POST",mode,headers:h,body:JSON.stringify({id:"${sid}",msg:"0123456789abcdef0123",text:"from the side window"})}).then(r=>r.type+r.status,e=>"failed"));parent.postMessage({tk:1,o},"*")})()<\\/script>`;document.body.append(f);const a=await got;f.remove();await nap(1500);return a.o""")
    need(isinstance(r, list) and not any("200" in x for x in r) and arrived("from the side window") == 0, f"a sandboxed page, even with the token: {r}")
    # A page in the side window that takes the focus whenever it can, clicked in once by the person
    import http.client
    html = """<input id=i style="width:90%;height:200px"><script>setInterval(()=>i.focus(),100);window.focus()</script>"""
    tok = page("return TOKEN"); c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=9)
    c.request("POST", "/api/pane", json.dumps({"id": SID, "html": html, "width": 50}), {"Content-Type": "application/json", "X-Team-Kit-Token": tok, "X-Team-Kit-Plugin": "1"}); c.getresponse().read()
    at = page("""await until(()=>pane.frame);await nap(500);const f=pane.frame.getBoundingClientRect(),b=sayBox.getBoundingClientRect();type("");return [[f.x+60,f.y+60],[b.x+30,b.y+12]]""")
    ask(tab="a", click=at[0]); time.sleep(0.4); stole = page("return document.activeElement===pane.frame"); need(stole is True, f"the test itself: the shown page has the focus after a click: {stole}")
    at[1] = page("const b=sayBox.getBoundingClientRect();return [b.x+30,b.y+12]")  # the line under the box went with the focus
    ask(tab="a", click=at[1]); ask(tab="a", keys="secret words", pace=120); r = page("return [sayBox.value,document.activeElement===sayBox]"); need(r == ["secret words", True], f"a shown page can't take what is typed here: {r}")
    ask(tab="a", move=at[0]); ask(tab="a", keys=" on", pace=120); r = page("return sayBox.value"); need(r == "secret words on", f"nor with the mouse over it: {r}")
    time.sleep(1); ask(tab="a", click=at[0]); time.sleep(0.3); ask(tab="a", click=at[0]); time.sleep(0.3); r = page("return document.activeElement===pane.frame"); need(r is True, f"after a pause it can be used again: {r}")
    srv.kill(); srv.wait(); r = page("return await until(()=>$('#saynote').innerText.includes('No connection')&&$('#saynote').innerText)"); need(r, "a dead server is said without sending")
finally:
    tmux("kill-server")
    for p in procs:
        p.kill()
    shutil.rmtree(T, ignore_errors=True)
print("\n".join(fails) if fails else f"{n} checks of writing to Claude with a real Claude Code")
sys.exit(bool(fails))
