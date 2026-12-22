"""python3 tools/test-agents.py [plugin dir]   Agent types: GET and POST /api/agents, and /api/tweaks, about 1-2 s.

Starts orgchart.py on a free port with a home folder, a project and a session of its own (nothing of the person's is
touched). Checks that `effective` is, character for character, what hooks/register.ts gives the lead or a new helper
(both run on the same tweak files), that own agent files are made, changed, deleted and put back without losing a byte
that was not meant to change, and that no path, link, other origin or missing token gets a write through."""
import http.client, json, os, re, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent).resolve()
fails, n = [], 0


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(what)


HOOK = r"""
import { createInterface } from 'node:readline'
import { realpathSync, statSync, readFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const root = process.argv[2], on = {}
const { register } = await import(pathToFileURL(root + '/hooks/register.ts'))
register((name, f) => { on[name] = f })
for await (const line of createInterface({ input: process.stdin })) {
  const { home, cwd, role, original } = JSON.parse(line)
  const $ = {
    plugin: { root }, session: { root: async () => cwd }, env: { get: async k => k === 'HOME' ? home : undefined }, ui: { toast() {}, log() {} },
    fs: {
      stat: async (p, o = {}) => { const s = statSync(p); return { kind: s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other', size: s.size, ...(o.resolve ? { realPath: realpathSync(p) } : {}) } },
      read: async (p, o = {}) => readFileSync(p).subarray(0, o.length ?? Infinity).toString('utf8'), exists: async p => existsSync(p) },
  }
  const got = role === 'lead'
    ? (await on['prompt.compose']($, { traits: [] }, async () => ({ sections: [] }))).sections[0].text
    : (await on['agent.spawn']($, { subagentType: 'team-kit:' + role, prompt: original }, async e => e)).prompt
  console.log(JSON.stringify(got))
}
"""

tmp = tempfile.TemporaryDirectory()
T = Path(tmp.name).resolve()
home, proj, sub, sid = T / "home", T / "proj", T / "proj" / "sub", "11111111-2222-3333-4444-555555555555"
for d in (home / ".claude", proj / ".git", sub, T / "projects" / "p", T / "outside"):
    d.mkdir(parents=True)
row = {"type": "user", "cwd": str(sub), "timestamp": "2026-01-01T00:00:00Z", "message": {"role": "user", "content": "hi"}}
(T / "projects" / "p" / f"{sid}.jsonl").write_text(json.dumps(row, separators=(",", ":")) + "\n")
other = "99999999-2222-3333-4444-555555555555"  # a session in the home folder: no project
(T / "projects" / "p" / f"{other}.jsonl").write_text(json.dumps({**row, "cwd": str(home)}, separators=(",", ":")) + "\n")
(T / "hook.mjs").write_text(HOOK)
# never the real nvidia-smi: with a home folder of its own, this server's guard doesn't see the others'
fake = {"PATH": f"{root / 'tools' / 'fake'}:{os.environ['PATH']}", "TK_GPU_DIR": str(T / "gpu")}
def serve(port):
    return subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), sid, "--port", str(port)], stdout=subprocess.PIPE, stderr=open(T / "err", "a"), text=True,
                            env={**os.environ, **fake, "HOME": str(home), "TEAM_CHART_PROJECTS": str(T / "projects")})


srv, srv2 = serve(20000 + os.getpid() % 9000), serve(30000 + os.getpid() % 2000)
hook = subprocess.Popen(["node", "--no-warnings", str(T / "hook.mjs"), str(root)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)


def req(method, path, body=None, token=True, **headers):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    h = {"Content-Type": "application/json", **({"X-Team-Kit-Token": tok} if token else {}), **{k.replace("_", "-"): v for k, v in headers.items()}}
    c.request(method, path, json.dumps(body) if body is not None else None, h)
    r = c.getresponse()
    b = r.read()
    c.close()
    return r.status, b


def view(session=sid):
    return json.loads(req("GET", f"/api/agents?id={session}")[1])


def find(name, source, v=None):
    return next((a for a in (v or view())["agents"] if a["name"] == name and a["source"] == source), None)


def act(action, name="helper", scope="personal", session=sid, **more):
    st, b = req("POST", "/api/agents", {"session": session, "action": action, "scope": scope, "name": name, **more})
    r = json.loads(b)
    need(st == (409 if r.get("conflict") else 200), f"{action} {name}: status {st}")
    return r


def tweak(action, base="", **more):
    return json.loads(req("POST", "/api/tweaks", {"session": sid, "scope": "personal", "name": "builder", "action": action, "base": base, **more})[1])


def files():
    """Everything that is on disk, so a refused write is seen to change nothing."""
    return {str(f): f.read_bytes() for d in (home, proj, T / "outside") for f in d.rglob("*") if f.is_file() and ".cache" not in f.parts}


try:
    port = int(re.search(r"127\.0\.0\.1:(\d+)", srv.stdout.readline())[1])
    tok = json.loads(req("GET", "/api/whoami", token=False, X_Team_Kit_Plugin="1")[1])["token"]

    # ---- reading
    v = view()
    plug = sorted(p.stem for p in (root / "agents").glob("*.md"))
    need([a["type"] for a in v["agents"]] == ["lead"] + [f"team-kit:{p}" for p in plug], "a clean home shows more or less than the lead and the plugin's roles")
    need(all(a["original"] and a["effective"] == a["original"] and not a["editable"] and a["tweaks"] == {"personal": None, "project": None} for a in v["agents"]), "untouched agents")
    b = find("builder", "plugin", v)
    need(b["original"].startswith("You are the Builder") and b["description"] and b["original"] == (root / "agents" / "builder.md").read_text().split("\n---\n", 1)[1].strip(), "builder's instructions")
    need(v["scopes"]["personal"]["agentsDir"] == "~/.claude/agents" and set(v["scopes"]) == {"personal", "project"}, f"scopes {v['scopes']}")
    need(set(view(other)["scopes"]) == {"personal"}, "a session in the home folder has a project")

    # ---- effective: the page and the hook on the same files
    P, J = home / ".claude" / "team-kit", proj / ".claude" / "team-kit"
    rep = "---\nmode: replace\n---\n"
    texts = ["", "plain", rep + "all new", "---\r\nMODE : 'Replace' \r\n---\r\nwindows\r\nlines\r\n", "\ufeff\n  ---\nmode: replace\n---\nbom", "---\nmode: swap\n---\nodd mode",
             "---\nmode:\n  replace\n---\nnext line", "---\nother: 1\n---\nno mode", rep, "---\nmode: append\n---", "---\nmode: \"add\"\n---\n\n\n added \u00a0\u2003", "\x1c kept \x85", "---\nno end\nmode: replace",
             "x" * 30000, ("line \u20ac\n") * 3000, "\u20ac" * 7000, rep + "\u20ac\u20ac\n" * 4000, "z" * 20480, "{{root}} added", rep + "from {{root}}"]
    pairs = [(t, None) for t in texts] + [(None, t) for t in texts] + [(a, b) for a in texts[1:7] for b in texts[1:7]]
    bad = [b"\xff\xfe bytes", b"a" * 20479 + "\u20ac".encode() + b"more"]
    pairs += [(t, None) for t in bad]
    for d in (P, J):
        d.mkdir(parents=True)
    put = lambda f, t: f.unlink(missing_ok=True) if t is None else f.write_bytes(t if isinstance(t, bytes) else t.encode())
    originals = {a["name"]: a["original"] for a in v["agents"]}
    changed = 0
    for i, (a, b) in enumerate(pairs):
        for d in (P, J):
            put(d / "explorer.md", "old" if i in (3, 20) and d is P or i == 21 else None)
        for role in ("lead", "builder", "challenger"):
            put(P / f"{role}.md", a); put(J / f"{role}.md", b)
        v = view()
        for role in ("lead", "builder", "challenger"):
            hook.stdin.write(json.dumps({"home": str(home), "cwd": str(sub), "role": role, "original": originals[role]}) + "\n"); hook.stdin.flush()
            want, got = json.loads(hook.stdout.readline()), next(x for x in v["agents"] if x["name"] == role)["effective"]
            changed += got != originals[role]
            need(got == want, f"effective {role}, tweaks {str(a)[:40]!r} and {str(b)[:40]!r}: the hook gives {want[-90:]!r}, the page {got[-90:]!r}")
    need(changed > 150, f"only {changed} effective texts differ from the original")
    shutil.rmtree(P); shutil.rmtree(J)
    # the project's folder is a link to the personal one: its text goes in once
    P.mkdir(); J.symlink_to(P)
    for role in ("lead", "builder"):
        (P / f"{role}.md").write_text("only once")
        hook.stdin.write(json.dumps({"home": str(home), "cwd": str(sub), "role": role, "original": originals[role]}) + "\n"); hook.stdin.flush()
        want = json.loads(hook.stdout.readline())
        need(want.count("only once") == 1 and want == find(role, "lead" if role == "lead" else "plugin")["effective"], f"a linked project folder, {role}: {want.count('only once')} times")
    J.unlink(); shutil.rmtree(P)

    # ---- the tweak API: add, override, back to the original
    before = (root / "agents" / "builder.md").read_bytes()
    r = tweak("write", text="my own thing")
    a = find("builder", "plugin")
    need(r["ok"] and a["tweaks"]["personal"]["mode"] == "add" and a["tweaks"]["personal"]["body"] == "my own thing" and a["tweaks"]["personal"]["hash"] == r["hash"] and "my own thing" in a["effective"], "a tweak that adds")
    need(tweak("write", text="blind")["current"]["body"] == "my own thing", "a tweak conflict without the present text")
    r = tweak("write", base=r["hash"], text=rep + "instead")
    a = find("builder", "plugin")
    need(a["tweaks"]["personal"]["mode"] == "replace" and a["tweaks"]["personal"]["body"] == "instead" and "takes precedence" not in a["original"] and a["original"] == originals["builder"], "a tweak that replaces")
    need(tweak("delete", base=r["hash"])["ok"] and find("builder", "plugin")["effective"] == originals["builder"], "back to the original")
    need((root / "agents" / "builder.md").read_bytes() == before, "the plugin's own file changed")

    # many saves at once from one version, over two page servers: one is confirmed, and that one is there
    def second(path, body):
        c = http.client.HTTPConnection("127.0.0.1", port2, timeout=8)
        c.request("POST", path, json.dumps(body), {"Content-Type": "application/json", "X-Team-Kit-Token": tok2})
        return json.loads(c.getresponse().read())
    line = srv2.stdout.readline()
    port2 = int(re.search(r"127\.0\.0\.1:(\d+)", line)[1])
    c = http.client.HTTPConnection("127.0.0.1", port2, timeout=8)
    c.request("GET", "/api/whoami", headers={"X-Team-Kit-Plugin": "1"})
    tok2 = json.loads(c.getresponse().read())["token"]
    act("create", "race", description="d", text="0")
    race, tw, ha, hb = home / ".claude" / "agents" / "race.md", P / "breaker.md", find("race", "personal")["hash"], ""
    with ThreadPoolExecutor(16) as ex:
        for i in range(4):
            for path, f, more in (("/api/agents", race, {"action": "save", "name": "race", "hash": ha}), ("/api/tweaks", tw, {"action": "write", "name": "breaker", "base": hb})):
                bodies = [{"session": sid, "scope": "personal", **more, "text": f"{i} by {k}"} for k in range(16)]
                got = list(ex.map(lambda kb: second(path, kb[1]) if kb[0] % 2 else json.loads(req("POST", path, kb[1])[1]), enumerate(bodies)))
                won = [b["text"] for b, g in zip(bodies, got) if g["ok"]]
                need(len(won) == 1 and f.read_text().strip().endswith(won[0]) and all(g.get("conflict") for g in got if not g["ok"]), f"{path}: {len(won)} of 16 saves at once confirmed")
                h = next((g["hash"] for g in got if g["ok"]), "")
                ha, hb = (h, hb) if f is race else (ha, h)
    race.unlink(); tw.unlink()

    # another program holds the lock: a save on either server waits for it, however busy this computer is
    import fcntl
    f = home / ".cache" / "team-kit" / "agents.lock"
    with open(f, "a") as lk, ThreadPoolExecutor(2) as ex:
        fcntl.flock(lk, fcntl.LOCK_EX)
        body = {"session": sid, "scope": "personal", "action": "write", "name": "breaker", "base": "", "text": "waited"}
        got = [ex.submit(lambda: json.loads(req("POST", "/api/tweaks", body)[1])), ex.submit(second, "/api/tweaks", body)]
        time.sleep(.5)
        need(not tw.exists() and not any(g.done() for g in got), "a save went past the lock that another page server holds")
        fcntl.flock(lk, fcntl.LOCK_UN)
        need(sorted(g.result()["ok"] for g in got) == [False, True] and tw.read_text().strip() == "waited", f"two saves after the lock was free: {[g.result() for g in got]}")
    tw.unlink()

    # a removed change is kept, offered and put back
    r = tweak("write", text="kept words")
    (P / "builder.md").chmod(0o600)
    r = tweak("delete", base=r["hash"], backup=True)
    g = view()["removed"]
    need(r["ok"] and len(g) == 1 and g[0]["backup"] == r["backup"] and (g[0]["kind"], g[0]["name"], g[0]["text"]) == ("tweak", "builder", "kept words") and abs(time.time() - g[0]["at"]) < 60, f"a removed change: {r} {g}")
    for wrong in ("", "/etc/passwd", 5, r["backup"].replace("builder", "lead"), r["backup"].replace("personal", "project")):
        need(tweak("write", text="x", restored=wrong)["ok"] is False and not (P / "builder.md").exists(), f"a change put back from {wrong!r}")
    u = tweak("write", text="kept words", restored=r["backup"])
    need(u["ok"] and (P / "builder.md").stat().st_mode & 0o777 == 0o600 and not view()["removed"], f"a change put back: {u}")
    tweak("delete", base=u["hash"])
    need(not view()["removed"], "a delete without backup is offered")

    # ---- own agents
    A = home / ".claude" / "agents"
    new = dict(description='Looks: "things" up # always', text="Do it.\n\n- well \u20ac")
    r = act("create", **new)
    f = A / "helper.md"
    need(r["ok"] and r["path"] == "~/.claude/agents/helper.md" and f.read_text() == '---\nname: helper\ndescription: "Looks: \\"things\\" up # always"\n---\n\nDo it.\n\n- well \u20ac\n', f"create: {r}, {f.exists() and f.read_text()!r}")
    a = find("helper", "personal")
    need(a["type"] == "helper" and a["description"] == new["description"] and a["original"] == a["effective"] == new["text"] and a["editable"] and a["hash"] == r["hash"], f"the new agent: {a}")
    now = files()
    r = act("create", **new)
    need(r.get("conflict") and r["current"]["hash"] == a["hash"], "create over an agent")
    (A / "taken.md").write_text("no frontmatter")
    need(act("create", "taken", **new).get("conflict") and find("taken", "personal") is None, "create over a file that is no agent")
    (A / "taken.md").unlink()
    for name in ("", "Up", "a b", "../x", "a/b", "/etc/x", "a.md", "x" * 41, "-a", "a\n", "\u00e9", "builder", "lead", 5, None, ["a"]):
        need(act("create", name, **new)["ok"] is False, f"create with name {name!r}")
    for more in (dict(text=""), dict(text="  "), dict(description=""), dict(text=5), dict(model="a\nb"), dict(description="a\x00b"), dict(text="\ud800"), dict(text="x" * 70000)):
        need(act("create", "other", **{**new, **more})["ok"] is False, f"create with {str(more)[:40]}")
    need(act("create", "x", "elsewhere", **new)["ok"] is False and act("create", "x", ["personal"], **new)["ok"] is False and act("create", "x", "plugin", **new)["ok"] is False, "unknown scope")
    need(act("create", "x", "project", session=other, **new)["ok"] is False, "a project agent without a project")
    need(act("chmod")["ok"] is False and act("save", hash="", text="x").get("conflict") and act("delete").get("conflict") and act("save", hash="0" * 16, text="x")["current"]["original"] == new["text"], "save or delete without the present hash")
    need(act("save", "gone", hash="x", text="x")["current"] is None, "save of an agent that is gone")
    need(files() == now, "a refused write changed a file")

    # a file written by hand: only what changes is rewritten
    keep = "---\n# mine\nname: mine\ndescription: >\n  Folded\n  text\ntools:\n  - Read\n  - Bash(git *)\ncolor: red\nhooks:\n  Stop:\n    - a: 1\nmodel: 'opus' # big\n---\n\n\nOld body\n\n"
    mine = A / "by hand.md"
    mine.write_text(keep); mine.chmod(0o600)
    a = find("mine", "personal")
    need((a["description"], a["tools"], a["model"], a["original"]) == ("Folded text", "Read, Bash(git *)", "opus", "Old body"), f"reading a file by hand: {a}")
    same = {k: a[k] for k in ("description", "tools", "model", "hash")}
    r = act("save", "mine", **same, text=a["original"])
    need(r["ok"] and mine.read_text() == keep, "saving without a change changed the file")
    r = act("save", "mine", hash=a["hash"], text="New\nbody")
    need(mine.read_text() == keep.replace("Old body\n\n", "New\nbody\n") and mine.stat().st_mode & 0o777 == 0o600, f"save of the text: {mine.read_text()!r}")
    r = act("save", "mine", hash=r["hash"], description="yes", tools="Read, Grep", model="")
    need(r["ok"] and mine.read_text() == "---\n# mine\nname: mine\ndescription: \"yes\"\ntools: Read, Grep\ncolor: red\nhooks:\n  Stop:\n    - a: 1\n---\n\n\nNew\nbody\n", f"save of fields: {r} {mine.read_text()!r}")
    r = act("save", "mine", hash=r["hash"], model="haiku")
    need(mine.read_text().endswith("    - a: 1\nmodel: haiku\n---\n\n\nNew\nbody\n"), "a field that is added")
    need(act("save", "mine", hash=r["hash"], text="")["ok"] is False and act("save", "mine", hash=r["hash"], description="")["ok"] is False, "saving an agent empty")
    win = b"\xef\xbb\xbf---\r\nname: win\r\ndescription: d\r\n---\r\nOne\r\nTwo\r\n"
    (A / "win.md").write_bytes(win)
    r = act("save", "win", hash=find("win", "personal")["hash"], description="e", text="One\nThree")
    need((A / "win.md").read_bytes() == win.replace(b": d", b": e").replace(b"Two", b"Three"), f"Windows line ends: {(A / 'win.md').read_bytes()!r}")
    (A / "short.md").write_text("---\nname: short\ndescription: d\n---")
    need(act("save", "short", hash=find("short", "personal")["hash"], text="body")["ok"] and find("short", "personal")["original"] == "body", "a file that ends at its frontmatter")

    # delete and put back, exactly
    kept = mine.read_bytes()
    r = act("delete", "mine", hash=find("mine", "personal")["hash"])
    back = home / r["backup"][2:]
    need(r["ok"] and not mine.exists() and back.read_bytes() == kept and back.parent == P / "deleted-agents" and not find("mine", "personal"), f"delete: {r}")
    for wrong in ("", None, "~/.claude/agents/helper.md", "/etc/passwd", r["backup"].replace("deleted-agents", "agents/../deleted-agents"), back.name, r["backup"].replace("personal", "project")):
        need(act("restore", "mine", backup=wrong)["ok"] is False, f"restore from {wrong!r}")
    need(act("restore", "helper2", backup=r["backup"])["ok"] is False and act("restore", "mine", "project", backup=r["backup"])["ok"] is False, "restore as another agent")
    u = act("restore", "mine", backup=r["backup"])
    need(u["ok"] and mine.read_bytes() == kept and mine.stat().st_mode & 0o777 == 0o600 and u["hash"] == find("mine", "personal")["hash"], f"restore: {u}")
    need(act("restore", "mine", backup=r["backup"]).get("conflict"), "restore over an agent")

    need(not back.exists() and (back.parent / "put-back" / back.name).read_bytes() == kept, "the copy after a restore")

    # the project: the nearest agents folder up to the git root, and links
    r = act("create", "ours", "project", **new)
    need(r["ok"] and (sub / ".claude" / "agents" / "ours.md").is_file() and find("ours", "project")["editable"], f"create in the project: {r}")
    shutil.rmtree(sub / ".claude")
    (proj / ".claude" / "agents").mkdir(parents=True, exist_ok=True)
    need(act("create", "ours", "project", **new)["ok"] and (proj / ".claude" / "agents" / "ours.md").is_file(), "the project's own agents folder above the session's is not used")
    secret = T / "outside" / "s.md"
    secret.write_text("---\nname: secret\ndescription: d\n---\nsecret")
    (proj / ".claude" / "agents" / "secret.md").symlink_to(secret)
    (A / "secret.md").symlink_to(secret)
    (A / "loop.md").symlink_to(A / "loop.md")
    os.mkfifo(A / "pipe.md")
    (A / "latin.md").write_bytes(b"---\nname: latin\ndescription: d\n---\ncaf\xe9")
    now = files()
    a = find("secret", "personal")
    need(find("secret", "project") is None, "a project link to a file outside it is read")
    need(a and not a["editable"] and act("save", "secret", hash=a["hash"], text="x")["ok"] is False and act("delete", "secret", hash=a["hash"])["ok"] is False, "a link is written")
    need(act("save", "latin", hash=find("latin", "personal")["hash"], text="x")["ok"] is False, "a file that is not UTF-8 is written")
    need(act("create", "loop", **new)["ok"] is False and act("create", "secret", "project", **new)["ok"] is False, "create over a link")
    shutil.rmtree(proj / ".claude" / "agents")
    (proj / ".claude" / "agents").symlink_to(T / "outside")
    need(act("create", "out", "project", **new)["ok"] is False and view()["scopes"]["project"]["why"] and not find("secret", "project") and not (T / "outside" / "out.md").exists(), "a project's agents folder that leads outside is used")

    # only the person's own page
    now, a = files(), find("helper", "personal")
    for path, body in (("/api/agents", {"action": "save", "scope": "personal", "name": "helper", "hash": a["hash"], "text": "evil"}),
                       ("/api/tweaks", {"action": "write", "scope": "personal", "name": "builder", "base": "", "text": "evil"})):
        body["session"] = sid
        for h in ({"Origin": "null"}, {"Origin": "http://127.0.0.1:1"}, {"Origin": "https://evil.example"}, {"Sec_Fetch_Site": "cross-site"}, {"Sec_Fetch_Site": "same-site"}, {"Host": "evil.example"}, {"Content_Type": "text/plain"}):
            need(req("POST", path, body, **h)[0] in (403, 404), f"POST {path} with {h} and the right token")
        need(req("POST", path, body, token=False)[0] == 403 and req("POST", path, body, token=False, X_Team_Kit_Token="x")[0] == 403, f"POST {path} without the token")
        for h in ({"Origin": "null"}, {"Sec_Fetch_Site": "cross-site"}):
            need(req("GET", path, **h)[0] == 403, f"GET {path} with {h}")
        need(req("GET", path, token=False)[0] == 403, f"GET {path} without the token")
    for h in ({"Origin": "null"}, {"Sec_Fetch_Site": "cross-site"}):  # so a page in the side window can't get the token either
        need(req("GET", "/api/whoami", token=False, X_Team_Kit_Plugin="1", **h)[0] == 403 and req("GET", "/", token=False, **h)[0] in ((403,) if "Origin" in h else (200, 403)), f"the token with {h}")
    need(files() == now, "a request of another page changed a file")
    need(not [f for f in files() if f.endswith(".tmp")], "a temporary file is left")
    need("Traceback" not in (T / "err").read_text(), f"the server failed: {(T / 'err').read_text()[-600:]}")
finally:
    for p in (srv, srv2, hook):
        p.kill(); p.wait()

print("\n".join(fails) if fails else f"{n} checks, the hook and the page agree on every text")
sys.exit(bool(fails))
