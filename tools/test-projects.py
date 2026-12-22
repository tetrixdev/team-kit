"""python3 tools/test-projects.py [plugin dir]   Projects: GET and POST /api/projects, and what the hooks make of them, about 3 s.

Its server has a home folder of its own (nothing of the person's is touched). Checks that what the page shows for the lead
and each member is, character for character, what hooks/register.ts gives in that project's folder; that a session
outside every project gets exactly what it gets without projects; which project a folder belongs to; and that writes keep
to the projects folder, name the version they saw, and can be undone."""
import http.client, json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent).resolve()
fails, n = [], 0


def need(ok, what):
    global n
    n += 1
    if not ok:
        fails.append(str(what)[:600])


tmp = tempfile.TemporaryDirectory()
T = Path(tmp.name).resolve()
home, out, sid = T / "home", T / "elsewhere", "11111111-2222-3333-4444-555555555555"
for d in (home / ".claude", out / "sub", T / "projects" / "p", home / "shop" / "deep" / "er", home / "shopping"):
    d.mkdir(parents=True)
(home / "linked").symlink_to(home / "shop" / "deep")
row = {"type": "user", "cwd": str(home / "shop" / "deep"), "timestamp": "2026-01-01T00:00:00Z", "message": {"role": "user", "content": "hi"}}
(T / "projects" / "p" / f"{sid}.jsonl").write_text(json.dumps(row, separators=(",", ":")) + "\n")
env = {**os.environ, "PATH": f"{root / 'tools' / 'fake'}:{os.environ['PATH']}", "TK_GPU_DIR": str(T / "gpu"), "HOME": str(home), "TEAM_CHART_PROJECTS": str(T / "projects")}
srv, srv2 = (subprocess.Popen([sys.executable, "-I", str(root / "orgchart.py"), sid, "--port", str(p)], stdout=subprocess.PIPE, stderr=open(T / "err", "a"), text=True, env=env)
             for p in (22000 + os.getpid() % 7000, 32000 + os.getpid() % 700))
hook = subprocess.Popen(["node", "--no-warnings", str(root / "tools" / "hook-stand-in.mjs"), str(root)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)


def ask(cwd, **more):
    hook.stdin.write(json.dumps({"home": str(home), "cwd": str(cwd), "original": "", **more}) + "\n"); hook.stdin.flush()
    return json.loads(hook.stdout.readline())


def req(method, path, body=None, at=None, **headers):
    port, tok = at or main
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request(method, path, json.dumps(body) if body is not None else None, {"Content-Type": "application/json", "X-Team-Kit-Token": tok, **{k.replace("_", "-"): v for k, v in headers.items()}})
    r = c.getresponse()
    b = r.read()
    c.close()
    return r.status, b


def view():
    v = json.loads(req("GET", f"/api/projects?id={sid}")[1])
    return {p["id"]: p for p in v["projects"]}, v


def act(action, id=None, at=None, **more):
    st, b = req("POST", "/api/projects", {"session": sid, "action": action, "id": id, **more}, at=at)
    r = json.loads(b)
    need(st == (409 if r.get("conflict") else 200), f"{action}: status {st}")
    return r


def who(p, name):
    return next((m for m in p["members"] if m["name"] == name), None)


def files():
    return {str(f): f.read_bytes() for d in (home, out) for f in d.rglob("*") if f.is_file() and ".cache" not in f.parts}


local = lambda p: {"machine": "local", "path": str(p)}
K = home / ".claude" / "team-kit"
D = K / "projects"
rep = "---\nmode: replace\n---\n"
ROLES = ["builder", "breaker", "critic", "challenger", "teacher", "reference", "speed", "flow-watcher"]


def everyone(cwd):
    """All a session in this folder gets from the hooks."""
    return [ask(cwd, role=r) for r in ["lead", *ROLES]] + [ask(cwd, type=t, original="x") for t in ("ours", "general-purpose", "Explore", "team-kit:translator")] + [ask(cwd, members=True)]


def same(p, cwd, what):
    """The page's texts against the hook's, in a folder of this project without files of its own."""
    p = view()[0][p]
    need(ask(cwd, role="lead") == p["lead"]["effective"], f"{what}: the lead's text differs: {ask(cwd, role='lead')[-300:]!r} / {p['lead']['effective'][-300:]!r}")
    for m in p["members"]:
        start = m["original"] if m["source"] != "plugin" else plain[m["name"]]
        got = ask(cwd, type=m["type"], original=start)
        if m["state"] == "left_out":
            need(got == {"deny": f"{m['type']} is left out of the project {p['name']}, so it was not started; the person can switch it on again on the Agents page (/team-chart)."}, f"{what}: {m['name']} is left out: {got}")
            continue
        need(got == m["effective"], f"{what}: {m['name']} differs: {got[-300:]!r} / {m['effective'][-300:]!r}")
    return p


try:
    ports = [int(re.search(r"127\.0\.0\.1:(\d+)", s.stdout.readline())[1]) for s in (srv, srv2)]
    main = (ports[0], "")
    main, second = [(p, json.loads(req("GET", "/api/whoami", at=(p, ""), X_Team_Kit_Plugin="1")[1])["token"]) for p in ports]

    # ---- none yet
    ps, v = view()
    need(v["ok"] and v["projects"] == [] and v["current"] is None and v["machines"] == ["local"] and v["removed"] == [] and not D.exists(), f"an empty list: {v}")
    plain = {r: (root / "agents" / f"{r}.md").read_text().split("\n---\n", 1)[1].strip() for r in ROLES}
    # the person's own things for all projects
    (home / ".claude" / "agents").mkdir()
    (home / ".claude" / "agents" / "ours.md").write_text("---\nname: ours\ndescription: Mine\n---\nMy own agent.")
    (home / ".claude" / "agents" / "odd.md").write_text("---\nname: instructions\ndescription: Odd name\n---\nOdd.")
    (home / ".claude" / "agents" / "twin.md").write_text("---\nname: Builder\ndescription: Twin\n---\nTwin.")
    K.mkdir()
    (K / "lead.md").write_text("my lead line"); (K / "critic.md").write_text("my critic line"); (K / "speed.md").write_text(rep + "my speed")
    places = [out / "sub", home, home / "shop" / "deep", home / "shopping", home / "linked"]
    before = [everyone(p) for p in places]
    need(before[0][len(ROLES) + 1] == "x" and before[0][-1] == [], "without projects the person's own agents get something")

    # ---- make one; nothing changes outside its place
    r = act("create", name="  Web shop & Caf\u00e9 ", goal="Order in\ntwo minutes.", instructions="Be kind.\r\n\r\n---\nnot a heading\n---\nEnd.", places=[local("~/shop/"), {"machine": "build server", "path": "~/x y"}, local(home / "shop")])
    pid = r["id"]
    need(r["ok"] and pid == "web-shop-cafe" and sorted(f.name for f in (D / pid).iterdir()) == ["instructions.md", "project.json"], f"create: {r}")
    ps, v = view()
    p = ps[pid]
    need((p["name"], p["goal"], p["instructions"].strip()) == ("Web shop & Caf\u00e9", "Order in\ntwo minutes.", "Be kind.\n\n---\nnot a heading\n---\nEnd."), f"what was typed: {p['name']!r} {p['instructions']!r}")
    need([(x["machine"], x["path"], x["missing"]) for x in p["places"]] == [("local", "~/shop", False), ("build server", "~/x y", False)] and p["effect"] == "place" and p["hash"] == r["hash"], f"places: {p['places']}")
    need(v["current"] == pid and [m["name"] for m in p["members"]] == ROLES + ["instructions", "ours"] and all(m["state"] == "template" for m in p["members"] + [p["lead"]]), f"a new project follows the template: {[(m['name'], m['state']) for m in p['members']]}")
    need(who(p, "critic")["original"].endswith("my critic line") and "my critic line" in who(p, "critic")["effective"] and "Be kind." in who(p, "critic")["effective"] and "Be kind." in p["lead"]["effective"], "original and effective")
    need(who(p, "instructions")["locked"] and not who(p, "ours")["locked"], "an agent whose name can't be a file here")
    for at, was in zip(places, before):
        if at not in (home / "shop" / "deep", home / "linked"):
            need(everyone(at) == was, f"a session in {at} changed, outside every project")
    same(pid, home / "shop" / "deep", "a new project")
    same(pid, home / "linked", "through a link")
    need("Goal: Order in" in ask(home / "shop", role="lead") and "Goal" not in ask(home / "shopping", role="lead"), "a folder whose name only starts the same")

    # ---- the team
    r = act("member", pid, name="critic", text="Judge as a customer.", base="")
    need(r["ok"] and (D / pid / "critic.md").read_text() == "Judge as a customer.", f"a change: {r}")
    need(act("member", pid, name="critic", text="blind", base="")["current"]["body"] == "Judge as a customer.", "a change over one that was not seen")
    need(act("member", pid, name="lead", text=rep + "Lead {{root}} here", base="")["ok"] and act("member", pid, name="speed", text="and faster", base="")["ok"] and act("member", pid, name="ours", text="here too", base="")["ok"], "changes for the lead and an own agent")
    r = act("add", pid, name="translator", description='Texts: "all"\nlanguages', text="Translate.\n", model="haiku", tools="Read, Bash(git a, b)")
    need(r["ok"] and (D / pid / "agents" / "translator.md").is_file(), f"add: {r}")
    need(act("leave_out", pid, name="speed")["ok"] and act("leave_out", pid, name="ours")["ok"] and act("leave_out", pid, name="speed")["hash"] == p["hash"], "leaving out changes the project's hash")
    p = same(pid, home / "shop", "a changed team")
    need([(m["name"], m["state"]) for m in p["members"]] == [(x, {"critic": "changed", "speed": "left_out"}.get(x, "template")) for x in ROLES] + [("instructions", "template"), ("ours", "left_out"), ("translator", "added")], f"states: {[(m['name'], m['state']) for m in p['members']]}")
    need(p["lead"]["state"] == "changed" and who(p, "speed")["change"]["body"] == "and faster" and "and faster" in who(p, "speed")["effective"], "left out and changed: the change is kept")
    L = p["lead"]["effective"]
    need(f"Lead {root} here" in L and "my lead line" not in L and "- Added for this project: `team-kit:translator`: Texts: \"all\" languages" in L and "Left out of this project: `team-kit:speed`, `ours`." in L, f"the lead's text: {L[-900:]}")
    a = ask(home / "shop", members=True)
    need(a == [{"name": "translator", "description": 'Texts: "all"\nlanguages', "prompt": "Translate.", "model": "haiku", "tools": ["Read", "Bash(git a, b)"]}], f"the members a session can start: {a}")
    C = ask(home / "shop", role="critic")
    need(-1 < C.index("my critic line") < C.index("Judge as a customer.") < C.index("## This project") < C.index("Be kind."), "the order of the texts")
    need(act("add", pid, name="translator", description="d", text="t").get("conflict"), "adding twice")
    for bad in ("builder", "ours", "lead", "../x", "a/b", "A", "", None, 5, "x" * 41):
        need(act("add", pid, name=bad, description="d", text="t")["ok"] is False, f"add {bad!r}")
    t = who(p, "translator")
    r = act("member", pid, name="translator", hash=t["hash"], text="Translate well.", description="Texts")
    need(r["ok"] and who(view()[0][pid], "translator")["original"] == "Translate well." and act("member", pid, name="translator", hash=t["hash"], text="x")["current"]["state"] == "added", "changing an added one")
    need(act("leave_out", pid, name="translator")["ok"] is False and act("leave_out", pid, name="lead")["ok"] is False and act("leave_out", pid, name="nobody")["ok"] is False, "leaving out who can't be")
    for at, was in zip(places, before):
        if at not in (home / "shop" / "deep", home / "linked"):
            need(everyone(at) == was, f"leaving out reaches a session in {at}, outside the project")
    need(ask(home / "shop", type="speed", original="x") == "x" and ask(home / "shop", type="general-purpose", original="x") == "x", "leaving out reaches an agent of another kind")
    need("deny" in ask(home / "shop", type="ours", original="x") and "deny" not in ask(home / "shop", type="ours", original="x", resume=True) and ask(home / "shop", type="team-kit:speed", original="x", resume=True) == "x", "one that runs already, or an own agent that is left out")
    need(act("use", pid, name="ours")["ok"] and who(view()[0][pid], "ours")["state"] == "changed" and "here too" in ask(home / "shop", type="ours", original="x"), "used again")

    # the list without texts, and one member with them
    short = json.loads(req("GET", f"/api/projects?id={sid}&texts=0")[1])["projects"][0]
    p = view()[0][pid]
    for m, s in zip([p["lead"], *p["members"]], [short["lead"], *short["members"]]):
        one = json.loads(req("GET", f"/api/projects?id={sid}&project={pid}&member={m['name']}")[1])
        need(one == {"ok": True, "member": m} and s == {k: v for k, v in m.items() if k not in ("original", "effective")}, f"{m['name']} alone, or in the list without texts")
    need({k: v for k, v in short.items() if k not in ("lead", "members")} == {k: v for k, v in p.items() if k not in ("lead", "members")}, "the list without texts leaves out more than texts")
    for bad in (f"project={pid}&member=nobody", f"project={pid}", "project=nothere&member=critic", "project=../projects/x&member=critic"):
        need(json.loads(req("GET", f"/api/projects?id={sid}&{bad}")[1])["ok"] is False, f"GET {bad}")

    # the folder's own files come last, and keep working
    F = home / "shop" / ".claude" / "team-kit"
    F.mkdir(parents=True); (home / "shop" / ".git").mkdir()
    (F / "critic.md").write_text("the folder's critic"); (F / "lead.md").write_text("the folder's lead")
    C, L = ask(home / "shop" / "deep", role="critic"), ask(home / "shop" / "deep", role="lead")
    need(C.index("Judge as a customer.") < C.index("Be kind.") < C.index("## Additions from this folder") < C.index("the folder's critic") and L.index("Left out of") < L.index("the folder's lead"), "the folder's own files are not last")
    p = view()[0][pid]
    need(p["places"][0]["own"] == ["lead", "critic"] and any("~/shop/.claude/team-kit" in x for x in p["notes"]), f"the page doesn't say that the folder has its own: {p['notes']}")
    (F / "lead.md").write_text(rep + "only the folder's lead")
    L = ask(home / "shop", role="lead")
    need("Be kind." in L and L.startswith("only the folder's lead") and "Lead " + str(root) not in L, "a folder that replaces the lead takes the project away")
    shutil.rmtree(home / "shop" / ".claude"); shutil.rmtree(home / "shop" / ".git")

    # ---- places
    need(act("create", name="Twin", places=[local(home / "linked" / ".." / "." )])["field"] == "places" and act("create", name="Twin", places=[local("~/shop")])["field"] == "places", "two projects with one place")
    r = act("create", name="Deep", places=[local("~/linked")], instructions="Only deep.")
    need(r["ok"] and "Only deep." in ask(home / "shop" / "deep" / "er", role="lead") and "Only deep." not in ask(home / "shop", role="lead") and view()[1]["current"] == r["id"], "the longest place wins")
    same("deep", home / "shop" / "deep", "a place inside another")
    r2 = act("save", "deep", hash=r["hash"], places=[local(home / "shop")])
    need(r2.get("field") == "places" and "Web shop" in r2["error"], f"saving a place of another project: {r2}")
    for bad in ("shop", "", "./x", "~bob/x", "/a\nb", "/" + "x" * 1001, "\ud800"):
        need(act("save", "deep", hash=r["hash"], places=[local(bad)])["ok"] is False, f"place {bad!r}")
    for bad in ("-oProxyCommand=x", "a;b", "$(x)", "`x`", "a|b", "", "a\nb", "a'b"):
        need(act("save", "deep", hash=r["hash"], places=[{"machine": bad, "path": "/x"}])["ok"] is False, f"machine {bad!r}")
    for bad in ("x", [1], [{}], {"a": 1}, [{"machine": "local"}], [local("/x")] * 51):
        need(act("save", "deep", hash=r["hash"], places=bad)["ok"] is False, f"places {str(bad)[:40]}")
    r = act("save", "deep", hash=r["hash"], places=[local("~/gone"), {"machine": "user@host-1.example", "path": "/srv/x"}])
    p = view()[0]["deep"]
    need(r["ok"] and p["places"][0]["missing"] and any("~/gone" in x for x in p["notes"]) and p["effect"] == "place", "a folder that is not there")
    r = act("save", "deep", hash=r["hash"], places=[])
    need(r["ok"] and view()[0]["deep"]["effect"] == "later" and "Only deep." not in ask(home / "shop" / "deep", role="lead"), "a project without a place is used")
    whole = act("create", name="Everything", places=[local("/")])
    need("## This project: Everything" in ask(out, role="lead") and "Web shop" in ask(home / "shop", role="lead"), "the place /")
    need(act("delete", "everything", hash=whole["hash"])["ok"] and everyone(out / "sub") == before[0], "after the project is gone, all is as before")

    # ---- names, saving, two tabs
    for name, want in (("../../etc", "etc"), ("\u4f60\u597d", "project"), ("deep", "deep-2"), ("A" * 80, "a" * 34), ("-- x --", "x"), ("CON.", "con"), ("everything", "everything-2")):
        r = act("create", name=name)
        need(r["ok"] and r["id"] == want and view()[0][want]["name"] == name, f"name {name!r}: {r}")
    for bad in ("", "  ", None, 5, "a\nb", "a\x00b", "x" * 81, "\ud800"):
        need(act("create", name=bad)["ok"] is False, f"create with name {bad!r}")
    need(act("create", name="x", goal="g" * 2001)["field"] == "goal" and act("create", name="x", instructions="i" * 20480)["field"] == "instructions" and act("create", name="x", goal=5)["ok"] is False, "too long")
    need(not [f for f in os.listdir(D) if f.startswith(".")], "something half made is left")
    h = view()[0]["deep"]["hash"]
    with ThreadPoolExecutor(8) as ex:
        got = list(ex.map(lambda i: act("save", "deep", at=(main, second)[i % 2], hash=h, goal=f"goal {i}", instructions=f"text {i}"), range(8)))
    won = [i for i, r in enumerate(got) if r["ok"]]
    p = view()[0]["deep"]
    need(len(won) == 1 and p["goal"] == f"goal {won[0]}" and p["instructions"] == f"text {won[0]}\n" and all(r["current"]["id"] == "deep" for r in got if not r["ok"]), f"eight tabs save one version: {won} won")
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(lambda r: act("leave_out", "deep", at=(main, second)[len(r) % 2], name=r), ROLES))
    need(all(who(view()[0]["deep"], r)["state"] == "left_out" for r in ROLES), "leaving out from two tabs at once loses one")
    f = D / "deep" / "project.json"
    f.write_text(json.dumps({**json.loads(f.read_text()), "color": "red"}))
    need(act("order", "deep", order=-1)["ok"] and next(iter(view()[0])) == "deep" and json.loads(f.read_text())["color"] == "red" and act("order", "deep", order=True)["ok"] is False, "order, and a field that isn't known")
    r = act("save", "deep", hash=p["hash"], name="Deeper")
    need(r["ok"] and (view()[0]["deep"]["name"], view()[0]["deep"]["goal"]) == ("Deeper", p["goal"]), "what is not sent stays")

    # ---- odd things on disk: the page and the hook agree, and say so
    now, S = files(), D / pid / "project.json"
    good = S.read_text()
    for bad in ("", "{", "[]", "null", '{"name": 5}', '{"name": " "}', good.replace('"places": [', '"places": [5,'), good.replace('"left_out": [', '"left_out": [5,'), good.replace('"format": 1', '"format": 2'), '{"name": "a", "places": {}}',
                '{"name": "a", "order": true}', '{"name": "a", "goal": null}', "[" * 100000, '{"name": "a", "order": NaN}', " " * 300000 + good):
        S.write_text(bad)
        p, got = view()[0][pid], ask(home / "shop", role="lead", toasts=True, fresh=True)
        need(p["broken"] and p["name"] == pid and "## This project" not in got["got"] and any(pid in str(t) for t in got["toasts"]) and p["lead"]["effective"] == p["lead"]["original"], f"project.json {bad[:40]!r}: {p['broken']}")
        need(act("save", pid, hash=p["hash"], name="x")["ok"] is False and act("leave_out", pid, name="critic")["ok"] is False and S.read_text() == bad, f"a damaged file {bad[:40]!r} is written over")
    S.unlink()
    need(view()[0][pid]["broken"] and "## This project" not in ask(home / "shop", role="lead"), "a missing project.json")
    r = act("delete", pid, hash=view()[0][pid]["hash"])
    need(r["ok"] and act("restore", backup=r["backup"])["ok"], "a damaged project can't be deleted and put back")
    S.write_text("\ufeff" + good)
    same(pid, home / "shop", "a file with a byte order mark")
    S.write_text(good)
    need({k: x for k, x in files().items()} == now, "looking at damaged files changed something")
    (D / pid / "old-role.md").write_text("for someone gone")
    (home / ".claude" / "agents" / "translator.md").write_text("---\nname: translator\ndescription: For all\n---\nAll.")
    p = same(pid, home / "shop", "an added name that the template has now")
    need([(o["kind"], o["name"]) for o in p["orphans"]] == [("change", "old-role"), ("added", "translator")] and who(p, "translator")["source"] == "personal" and ask(home / "shop", members=True) == [] and "in use" in p["orphans"][1]["why"] and not p["notes"], f"orphans: {p['orphans']}")
    r = act("reset", pid, name="old-role", base=p["orphans"][0]["change"]["hash"])
    need(r["ok"] and not (D / pid / "old-role.md").exists(), f"taking away a change for someone gone: {r}")
    (home / ".claude" / "agents" / "translator.md").unlink()
    (D / "Upper").mkdir(); (D / ".hid").mkdir(); (D / "linked").symlink_to(out); (D / "file").write_text("x")
    need(not {"Upper", ".hid", "linked", "file"} & set(view()[0]) and act("save", "linked", hash="x", name="y").get("conflict"), "something that is no project is listed")
    (D / "linked").unlink()
    secret = out / "s.md"
    secret.write_text("---\nname: secret\ndescription: d\n---\nsecret")
    (D / pid / "agents" / "secret.md").symlink_to(secret)
    p = same(pid, home / "shop", "a link among the added members")
    need(not who(p, "secret") and "secret" not in json.dumps(ask(home / "shop", members=True)), "an added member that is a link to elsewhere is used")
    (D / pid / "agents" / "secret.md").unlink()
    for text in ("x" * 30000, "\u20ac\n" * 9000, rep + "looks like a change", "\ufeff \n"):
        (D / pid / "instructions.md").write_text(text)
        p = same(pid, home / "shop", f"instructions {text[:12]!r}")
    (D / pid / "instructions.md").write_text("x" * 30000)
    r = act("save", pid, hash=view()[0][pid]["hash"], name="Shop", instructions="x" * 30000)
    need(r["ok"] and view()[0][pid]["name"] == "Shop", "long instructions made by hand block a new name")
    r = act("save", pid, hash=r["hash"], instructions="Be kind.")

    # ---- taking away and putting back
    whole = files()
    for bad in ("..", "../projects/" + pid, "/etc", pid + "/", pid + "\n", "", "Upper", "nothere", None):
        for action in ("save", "delete", "member", "reset", "leave_out", "add", "remove", "order"):
            need(act(action, bad, hash=r["hash"], name="critic", text="x", description="d", base="", order=1)["ok"] is False, f"{action} in project {bad!r}")
    for bad in ("../critic", "instructions", "project", "a/b", ".", "critic\n", "\ud800", ["x"]):
        need(act("member", pid, name=bad, text="x", base="")["ok"] is False and act("reset", pid, name=bad, base="")["ok"] is (bad == "project"), f"a change for {bad!r}")
    need(files() == whole, "a refused write changed a file")
    keep = {k: v for k, v in files().items() if f"/projects/{pid}/" in k}
    critic, tr = who(view()[0][pid], "critic")["change"], who(view()[0][pid], "translator")
    a, b = act("reset", pid, name="critic", base=critic["hash"]), act("remove", pid, name="translator", hash=tr["hash"])
    c = act("save", pid, hash=view()[0][pid]["hash"], instructions="")
    need(a["ok"] and b["ok"] and c["ok"] and not (D / pid / "instructions.md").exists() and who(view()[0][pid], "critic")["state"] == "template", f"taking away: {a} {b} {c}")
    gone = view()[1]["removed"]
    need({(g["kind"], g["name"], g["project"]) for g in gone} >= {("change", "critic", pid), ("member", "translator", pid), ("change", "instructions", pid)}, f"removed: {[(g['kind'], g['name']) for g in gone]}")
    need(json.loads(req("GET", f"/api/agents?id={sid}")[1])["removed"] == [], "the Agents view offers to undo something of a project")
    d = act("delete", pid, hash=view()[0][pid]["hash"])
    need(d["ok"] and not (D / pid).exists() and act("restore", backup=a["backup"])["ok"] is False and "critic" not in [g["name"] for g in view()[1]["removed"]], "undo inside a deleted project")
    rival = act("create", name="Rival", places=[local("~/shop")])
    x = act("restore", backup=d["backup"])
    need(x["ok"] is False and "Rival" in x["error"], f"putting back a project whose place is taken: {x}")
    act("delete", "rival", hash=rival["hash"])
    need([g for g in view()[1]["removed"] if g["backup"] == d["backup"] and g["kind"] == "project" and g["name"] == "Shop"], "a deleted project is not offered")
    for x in (d, a, b, c):
        need(act("restore", backup=x["backup"])["ok"], f"putting back {x['backup']}")
        need(act("restore", backup=x["backup"])["ok"] is False, "putting back twice")
    need({k: v for k, v in files().items() if f"/projects/{pid}/" in k} == keep, "what was put back is not byte for byte what it was")
    for bad in ("", None, "/etc/passwd", d["backup"], d["backup"] + "/../x", a["backup"].replace("critic", "builder"), "~/.claude/team-kit/deleted-agents/..", 5):
        need(act("restore", backup=bad)["ok"] is False, f"restore from {bad!r}")

    # ---- only the person's own page, and nothing is started
    whole = files()
    for h in ({"Origin": "null"}, {"Origin": "https://evil.example"}, {"Sec_Fetch_Site": "cross-site"}, {"Host": "evil.example"}, {"Content_Type": "text/plain"}):
        need(req("POST", "/api/projects", {"session": sid, "action": "create", "name": "evil"}, **h)[0] in (403, 404), f"POST with {h}")
    need(req("POST", "/api/projects", {"action": "create", "name": "evil"}, at=(main[0], "x"))[0] == 403 and req("GET", "/api/projects", at=(main[0], ""))[0] == 403 and req("GET", "/api/projects", Origin="null")[0] == 403, "without the token, or from another page")
    need(req("POST", "/api/projects", ["x"])[0] == 200 and act("nonsense")["ok"] is False and act("nonsense", pid, name="critic")["ok"] is False and act("create", name=["x"])["ok"] is False and act("save", 5)["ok"] is False, "nonsense")
    need(files() == whole and not list(D.rglob("*.tmp")), "a refused request changed a file, or a temporary file is left")
    need("Traceback" not in (T / "err").read_text(), f"the server failed: {(T / 'err').read_text()[-600:]}")
finally:
    for p in (srv, srv2, hook):
        p.kill(); p.wait()

print("\n".join(fails) if fails else f"{n} checks, the hook and the page agree on every text")
sys.exit(bool(fails))
