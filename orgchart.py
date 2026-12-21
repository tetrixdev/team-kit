"""python3 orgchart.py [session-id] [--port 8765]

A live org chart of one Claude Code session in your browser: the lead (the
session) on top, every agent role (definition) below it, and each helper that
was started under its role. Click a card to read its conversation.

Reads only Claude Code's own logs in ~/.claude/projects; changes nothing.
Serves on 127.0.0.1 only. Uses the Python standard library alone.
"""
import json, sys, os, time, re, glob, base64, hashlib, secrets, tempfile, threading, subprocess, platform, datetime as dt
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

HOME = Path.home()
PROJECTS = Path(os.environ.get("TEAM_CHART_PROJECTS") or HOME / ".claude" / "projects")  # override: to look at a copied session
HERE = Path(__file__).resolve().parent


def ts(s):
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def sessions():
    out = []
    for f in PROJECTS.glob("*/*.jsonl"):
        out.append({"id": f.stem, "project": f.parent.name, "mtime": f.stat().st_mtime, "path": str(f)})
    return sorted(out, key=lambda s: -s["mtime"])


def find_session(sid):
    for s in sessions():
        if s["id"] == sid:
            return s
    return None


def read_jsonl(path):
    rows = []
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass
    except OSError:
        pass
    return rows


def text_of(content):
    if isinstance(content, str):
        return content
    parts = []
    for b in content or []:
        if isinstance(b, dict) and b.get("type") == "text":
            parts.append(b.get("text", ""))
    return "\n".join(parts)


def clean(t):
    t = re.sub(r"<system-reminder>.*?</system-reminder>|<local-command-caveat>.*?</local-command-caveat>", "", t or "", flags=re.S)
    return t.strip()


def summarize(rows):
    """Stats over one transcript: first ask, last step, tokens, times."""
    seen, first, last, cwd, ask, last_step, ctx = {}, None, None, None, None, None, 0
    for e in rows:
        t = ts(e.get("timestamp") or "")
        if t:
            first = first or t
            last = t
        cwd = cwd or e.get("cwd")
        m = e.get("message") or {}
        if e.get("type") == "user" and ask is None:
            c = clean(text_of(m.get("content")))
            if c and not note_of(c):  # the first thing really asked, not a command or a notice
                ask = c
        u = m.get("usage")
        if u and m.get("id"):
            seen[m["id"]] = (u.get("output_tokens", 0),
                             u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0))
            ctx = seen[m["id"]][1]
        if e.get("type") == "assistant" and isinstance(m.get("content"), list):
            for b in m["content"]:
                if b.get("type") == "tool_use" and b.get("name") != "VoiceCallRecord":
                    last_step = call_title(b.get("name") or "", b.get("input"))
                elif b.get("type") == "text" and b.get("text", "").strip():
                    last_step = "wrote: " + b["text"].strip()[:120]
    return {
        "first": first, "last": last, "cwd": cwd, "ask": (ask or "")[:400],
        "lastStep": last_step, "outTokens": sum(v[0] for v in seen.values()), "context": ctx,
        "steps": sum(1 for e in rows if e.get("type") == "assistant"),
    }


def frontmatter(path):
    try:
        t = Path(path).read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.match(r"---\n(.*?)\n---", t, re.S)
    if not m:
        return None
    d = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            d[k.strip()] = v.strip()
    return d


def definitions(cwd):
    """Agent roles: this plugin's, the user's, and the project's."""
    defs = {}
    sources = [(HERE / "agents", "team-kit:"), (HOME / ".claude" / "agents", "")]
    if cwd:
        sources.append((Path(cwd) / ".claude" / "agents", ""))
    for folder, prefix in sources:
        for f in sorted(glob.glob(str(folder / "*.md"))):
            fm = frontmatter(f)
            if fm and fm.get("name"):
                key = prefix + fm["name"]
                defs[key] = {"type": key, "name": fm["name"], "description": fm.get("description", ""), "source": str(folder), "file": f}
    return defs


CALL_MARK = re.compile(r"<local-command-stdout>(Started a call|Ended the call)")


def call_state(rows):
    """Whether a voice call is open: the last '/voice call' start with no end after it."""
    state = {"open": False, "since": None}
    for e in rows:
        if e.get("type") == "system" and e.get("subtype") == "local_command":
            m = CALL_MARK.search(str(e.get("content") or ""))
            if m:
                state = {"open": m.group(1) == "Started a call", "since": e.get("timestamp")}
    return state


def session_view(sid):
    s = find_session(sid)
    if not s:
        return {"error": f"no session {sid}"}
    lead_rows = read_jsonl(s["path"])
    lead = summarize(lead_rows)
    title = next((e.get("summary") or e.get("title") for e in lead_rows if e.get("type") in ("summary", "custom-title") and (e.get("summary") or e.get("title"))), None)
    folder = Path(s["path"]).with_suffix("")
    helpers = []
    for meta in sorted((folder / "subagents").glob("agent-*.meta.json")):
        try:
            md = json.loads(meta.read_text())
        except (OSError, ValueError):
            md = {}
        aid = meta.name[len("agent-"):-len(".meta.json")]
        st = summarize(read_jsonl(meta.with_name(f"agent-{aid}.jsonl")))
        now = time.time()
        if md.get("finished"):
            status = "done"
        elif st["last"] and now - st["last"] < 120:
            status = "working"
        else:
            status = "idle"
        helpers.append({"id": aid, "type": md.get("agentType") or "general-purpose", "description": md.get("description", ""),
                        "model": md.get("model"), "depth": md.get("spawnDepth", 1), "status": status, **st})
    defs = definitions(lead["cwd"])
    for h in helpers:  # roles used that have no definition file (built-in types)
        defs.setdefault(h["type"], {"type": h["type"], "name": h["type"], "description": "built-in agent type", "source": "built-in"})
    return {"view": VIEW, "snap": SNAP["seq"], "session": {**s, "path": None}, "title": title, "call": call_state(lead_rows), "lead": lead, "roles": list(defs.values()), "helpers": helpers, "now": time.time()}


def tail(path, n=58):
    t = str(path)
    return t if len(t) <= n else "…" + t[-(n - 1):]


def head(text, n=72):
    t = " ".join(str(text).split())
    return t if len(t) <= n else t[: n - 1] + "…"


def call_title(name, inp):
    """A call named by what it did."""
    inp = inp if isinstance(inp, dict) else {}
    g = lambda *ks: next((str(inp[k]).strip() for k in ks if isinstance(inp.get(k), str) and inp[k].strip()), "")
    if name == "Bash":
        return g("description") or "$ " + head(g("command"))
    if name == "Read":
        return "Read " + tail(g("file_path"))
    if name == "Write":
        return "Wrote " + tail(g("file_path"))
    if name in ("Edit", "MultiEdit", "NotebookEdit"):
        return "Edited " + tail(g("file_path", "notebook_path"))
    if name in ("Grep", "Glob"):
        return "Searched for " + head(g("pattern"), 50)
    if name in ("Agent", "Task"):
        return "Delegated: " + head(g("description", "prompt"))
    if name == "WebSearch":
        return "Searched the web: " + head(g("query"), 50)
    if name == "WebFetch":
        return "Read " + head(g("url"), 60)
    if name == "Skill":
        return "Skill: " + g("skill")
    if name == "ToolSearch":
        return "Loaded tools"
    if name == "SubagentHandback":
        return "Reported back"
    if name == "SendMessage":
        return "Messaged " + g("to")
    if name.startswith("mcp__"):
        parts = name.split("__")
        return f"{parts[-1].replace('_', ' ')} ({parts[1]})" + (": " + head(g("agent", "query", "slug", "title"), 40) if g("agent", "query", "slug", "title") else "")
    return name


NOTE_TAGS = (("<task-notification>", "Background task finished"), ("<command-name>", "Command"),
             ("<local-command", "Command output"), ("Another Claude session sent a message", "Report from a helper"))


def note_of(text):
    for mark, label in NOTE_TAGS:
        if mark in text[:200]:
            if mark == "<command-name>":
                m = re.search(r"<command-name>(.*?)</command-name>.*?(?:<command-args>(.*?)</command-args>)?", text, re.S)
                out = re.search(r"<local-command-stdout>(.*?)</local-command-stdout>", text, re.S)
                return f"{m.group(1)} {m.group(2) or ''}".strip() if m else label, (out.group(1).strip() if out else "")
            if mark == "<task-notification>":
                m = re.search(r"<summary>(.*?)</summary>", text, re.S)
                return (m.group(1).strip() if m else label), ""
            body = re.sub(r"<[^>]+>", "", text).strip()
            return label, body
    return None


def conversation(sid, aid):
    """The chat as rows: words said, and each stretch of tool calls between them as one run."""
    s = find_session(sid)
    if not s:
        return {"error": "no session"}
    only_call = aid == "call"
    aid = "lead" if only_call else aid
    if aid != "lead" and not re.fullmatch(r"[A-Za-z0-9_-]+", aid):
        return {"error": "bad agent id"}
    folder = Path(s["path"]).with_suffix("") / "subagents"
    path = s["path"] if aid == "lead" else str(folder / f"agent-{aid}.jsonl")
    helper_of = {}  # the Agent call that started a helper -> that helper's id
    for meta in folder.glob("agent-*.meta.json"):
        try:
            tid = json.loads(meta.read_text()).get("toolUseId")
        except (OSError, ValueError):
            tid = None
        if tid:
            helper_of[tid] = meta.name[len("agent-"):-len(".meta.json")]
    items, calls, heard, run = [], {}, set(), None

    def add(item):
        nonlocal run
        items.append(item)
        run = None

    for e in read_jsonl(path):
        m = e.get("message") or {}
        kind, when = e.get("type"), e.get("timestamp")
        c = m.get("content")
        if kind == "api-request-blob":  # voice call records travel only in these rows
            for b in c if isinstance(c, list) else []:
                raw = b.get("text") if b.get("type") == "text" else text_of(b.get("content")) if b.get("type") == "tool_result" else ""
                for talk in re.findall(r"<voice-call-talk>\s*(.*?)\s*</voice-call-talk>", raw or "", re.S):
                    if talk not in heard:
                        heard.add(talk)
                        who, _, said = talk.partition(":")
                        items.append({"kind": "voice", "who": who.strip(), "text": said.strip()[:4000]})
            continue
        if kind == "system" and e.get("subtype") == "voice_call_talk":
            for who, said in re.findall(r"^(\w[\w ]*?) \(voice\): (.*)$", str(e.get("content") or ""), re.M):
                talk = f"{who} (voice): {said}"
                if talk not in heard:
                    heard.add(talk)
                    items.append({"kind": "voice", "who": who + " (voice)", "text": said[:4000], "time": when})
            continue
        if kind == "system" and e.get("subtype") == "local_command":
            mk = CALL_MARK.search(str(e.get("content") or ""))
            if mk:
                add({"kind": "note", "text": "Call started" if mk.group(1) == "Started a call" else "Call ended", "detail": "", "time": when})
            continue
        if kind not in ("user", "assistant"):
            continue
        blocks = [{"type": "text", "text": c}] if isinstance(c, str) else (c or [])
        for b in blocks:
            k = b.get("type")
            if k == "text":
                t = clean(b.get("text"))
                if not t or "VoiceCallRecord" in t:
                    continue
                n = note_of(t) if kind == "user" else None
                if n:
                    add({"kind": "note", "text": n[0][:200], "detail": n[1][:4000], "time": when})
                else:
                    add({"kind": kind, "text": t[:8000], "time": when})
            elif k == "tool_use" and b.get("name") != "VoiceCallRecord":
                if run is None:
                    run = {"kind": "tools", "calls": [], "time": when}
                    items.append(run)
                call = {"id": b.get("id"), "name": b.get("name"), "title": call_title(b.get("name") or "", b.get("input")),
                        "input": json.dumps(b.get("input"), ensure_ascii=False, indent=1)[:2000],
                        "result": None, "error": False, "helper": helper_of.get(b.get("id"))}
                run["calls"].append(call)
                calls[call["id"]] = call
            elif k == "tool_result" and b.get("tool_use_id") in calls:
                r = b.get("content")
                r = r if isinstance(r, str) else text_of(r)
                call = calls[b["tool_use_id"]]
                call["result"], call["error"] = clean(r)[:3000], bool(b.get("is_error"))
    # A spoken line the call passed on is also a typed message: show it once, as the message.
    norm = lambda x: " ".join(x.split())[:200]
    typed = {norm(it["text"]) for it in items if it["kind"] == "user"}
    items = [it for it in items if not (it["kind"] == "voice" and it["who"].startswith("User") and norm(it["text"]) in typed)]
    if only_call:
        items = [it for it in items if it["kind"] == "voice" or (it["kind"] == "note" and it["text"].startswith("Call "))]
    for it in items:
        if it["kind"] == "tools":
            it["key"] = it["calls"][0]["id"]
            it["failed"] = sum(1 for x in it["calls"] if x["error"])
            it["running"] = sum(1 for x in it["calls"] if x["result"] is None)
            it["helpers"] = sum(1 for x in it["calls"] if x["helper"])
    return {"items": items[-300:], "total": len(items)}


# ---- Timeline: what each agent spent its time on, and who messaged whom ----

READ_TOOLS = {"Read", "WebFetch", "WebSearch", "Grep", "Glob", "ToolSearch", "Skill"}
EDIT_TOOLS = {"Edit", "MultiEdit", "Write", "NotebookEdit"}
TALK_TOOLS = {"Agent", "Task", "SendMessage", "SubagentHandback", "Workflow", "VoiceCallRecord"}
READ_SHELL = re.compile(r"^(?:cd\s+[^;&|]+?\s*(?:&&|;)\s*)*(grep|rg|find|cat|ls|head|tail|sed\s+-n)\b")


def call_kind(name, inp):
    """What sort of work a tool call is: read, edit, run, talk or ask."""
    if name == "AskUserQuestion":
        return "ask"
    if name in TALK_TOOLS:
        return "talk"
    if name in EDIT_TOOLS:
        return "edit"
    if name in READ_TOOLS or name.startswith("ListMcpResources"):
        return "read"
    if name == "Bash" and READ_SHELL.match(str((inp or {}).get("command") or "").lstrip()):
        return "read"
    return "run"


LOGS = {}  # path -> what was read of it so far; the logs only grow, so each read picks up where the last stopped
LOGS_LOCK = threading.Lock()


def log_events(path):
    """The log as compact events, read incrementally: ('a', t, message id, [calls]) for the model's
    output, ('u', t, [tool result ids], said) for what came back or was said to it."""
    path = str(path)
    try:
        size = os.path.getsize(path)
    except OSError:
        return []
    with LOGS_LOCK:
        c = LOGS.get(path)
        if c is None or size < c["off"]:
            c = LOGS[path] = {"off": 0, "events": [], "lock": threading.Lock()}
    with c["lock"]:
        if size == c["off"]:
            return c["events"]
        with open(path, "rb") as fh:
            fh.seek(c["off"])
            data = fh.read(size - c["off"])
        end = data.rfind(b"\n") + 1  # a line still being written is read next time
        c["off"] += end
        for line in data[:end].splitlines():
            if line.startswith(b'{"type":"') and not line.startswith((b'{"type":"user"', b'{"type":"assistant"')):
                continue  # the large request copies and bookkeeping rows say nothing about time spent
            try:
                e = json.loads(line)
            except ValueError:
                continue
            kind = e.get("type")
            if kind not in ("user", "assistant"):
                continue
            t = ts(e.get("timestamp") or "")
            m = e.get("message") or {}
            cont = m.get("content")
            blocks = [{"type": "text", "text": cont}] if isinstance(cont, str) else (cont or [])
            if t is None:
                continue
            if kind == "assistant":
                calls, out = [], False
                for b in blocks:
                    if b.get("type") == "tool_use":
                        name, inp = b.get("name") or "", b.get("input") if isinstance(b.get("input"), dict) else {}
                        msg = None
                        if name == "SendMessage":
                            msg = {"to": str(inp.get("to") or ""), "text": str(inp.get("message") or ""), "summary": str(inp.get("summary") or "")}
                        elif name in ("Agent", "Task"):
                            msg = {"to": None, "text": str(inp.get("prompt") or ""), "summary": str(inp.get("description") or "")}
                        elif name == "SubagentHandback":
                            msg = {"to": None, "text": str(inp.get("message") or ""), "summary": "report"}
                        calls.append({"id": b.get("id"), "name": name, "kind": call_kind(name, inp), "title": call_title(name, inp), "msg": msg})
                        out = True
                    elif b.get("type") == "text" and (b.get("text") or "").strip():
                        out = True
                if out:  # a row with only thinking in it is part of the thinking
                    c["events"].append(("a", t, m.get("id"), calls))
            else:
                results = [b.get("tool_use_id") for b in blocks if b.get("type") == "tool_result"]
                said = not results and any(b.get("type") == "text" and (b.get("text") or "").strip() for b in blocks)
                if results or said:
                    c["events"].append(("u", t, results, said))
        c["events"].sort(key=lambda ev: ev[1])
        return c["events"]


def segments(events, end):
    """Time segments [start, end, kind, title] from the events, up to `end` (None: the last event).
    Between an input and the model's next output it thinks; while a call is out it has that call's
    kind (the call it waits on longest); after it ends its turn it is idle until something arrives."""
    out, pending, prev, prev_kind = [], {}, None, None
    result_at = {}
    for ev in events:
        if ev[0] == "u":
            for rid in ev[2]:
                result_at.setdefault(rid, ev[1])

    def state(reply):
        if pending:
            c = max(pending.values(), key=lambda c: result_at.get(c["id"], float("inf")))
            return c["kind"], c["title"]
        # After a tool result or a call it is surely working; after words said to it only if a
        # reply follows (a local command such as /voice is said to no one).
        if prev_kind in ("result", "out") or (prev_kind == "said-to" and reply):
            return "thinking", ""
        return "idle", ""

    def push(t, reply):
        if prev is not None and t > prev:
            k, title = state(reply)
            if out and out[-1][2] == k and out[-1][3] == title and out[-1][1] == prev:
                out[-1][1] = t
            else:
                out.append([prev, t, k, title])

    msg_id = None
    for ev in events:
        t = ev[1]
        if ev[0] == "a":
            push(t, True)
            if ev[2] != msg_id:
                pending.clear()  # a new reply: calls still out were abandoned
                msg_id = ev[2]
            for c in ev[3]:
                pending[c["id"]] = c
            prev_kind = "out" if ev[3] else "said"
        else:
            push(t, False)
            for rid in ev[2]:
                pending.pop(rid, None)
            prev_kind = "result" if ev[2] else "said-to"
        prev = t
    if end is not None and prev is not None and end > prev:
        push(end, True)  # still open at the end: what it is doing now
    return out


def helper_metas(folder):
    out = {}
    for meta in sorted((folder / "subagents").glob("agent-*.meta.json")):
        try:
            md = json.loads(meta.read_text())
        except (OSError, ValueError):
            md = {}
        out[meta.name[len("agent-"):-len(".meta.json")]] = md
    return out


def timeline(sid, window):
    """Per agent its time segments in the window, and the messages between agents."""
    s = find_session(sid)
    if not s:
        return {"error": f"no session {sid}"}
    folder = Path(s["path"]).with_suffix("")
    metas = helper_metas(folder)
    logs = {"lead": log_events(s["path"])}
    for aid in metas:
        logs[aid] = log_events(folder / "subagents" / f"agent-{aid}.jsonl")
    now = time.time()
    last = max((ev[-1][1] for ev in logs.values() if ev), default=now)
    first = min((ev[0][1] for ev in logs.values() if ev), default=now)
    live = now - last < 3600  # an old session ends at its last event, not now
    end = now if live else last
    start = max(first, end - window) if window else first

    # Who started whom: the Agent call that started a helper is in its caller's log.
    started_by = {}
    by_call = {md.get("toolUseId"): aid for aid, md in metas.items() if md.get("toolUseId")}
    for who, evs in logs.items():
        for ev in evs:
            if ev[0] == "a":
                for c in ev[3]:
                    if c["id"] in by_call:
                        started_by[by_call[c["id"]]] = who
    parent = {aid: (md.get("parentAgentId") if md.get("parentAgentId") in metas else started_by.get(aid, "lead")) for aid, md in metas.items()}

    def resolve(to):
        to = (to or "").strip()
        if to.lower() in ("main", "lead", "team-lead", "user"):
            return "lead"
        if to in metas:
            return to
        for aid, md in metas.items():  # a name or a role instead of an id
            if to and to.lower() in ((md.get("description") or "").lower(), (md.get("agentType") or "").lower()):
                return aid
        return None

    messages, seen = [], set()
    for who, evs in logs.items():
        for ev in evs:
            if ev[0] != "a":
                continue
            for c in ev[3]:
                if not c["msg"] or c["id"] in seen:
                    continue
                if c["name"] in ("Agent", "Task"):
                    to = by_call.get(c["id"])
                    kind = "start"
                elif c["name"] == "SubagentHandback":
                    to, kind = parent.get(who, "lead"), "report"
                else:
                    to, kind = resolve(c["msg"]["to"]), "message"
                if not to or to == who:
                    continue
                seen.add(c["id"])
                messages.append({"id": c["id"], "t": ev[1], "from": who, "to": to, "kind": kind,
                                 "summary": c["msg"]["summary"][:200], "text": c["msg"]["text"][:30000]})
    messages.sort(key=lambda m: m["t"])
    messages = [m for m in messages if start <= m["t"] <= end]

    agents = []
    for aid, evs in logs.items():
        md = metas.get(aid, {})
        done = bool(md.get("finished"))
        segs = segments(evs, None if done else end)
        segs = [[max(a, start), min(b, end), k, ti] for a, b, k, ti in segs if b > start and a < end]
        busy = sum(b - a for a, b, k, _ in segs if k != "idle")
        think = sum(b - a for a, b, k, _ in segs if k == "thinking")
        calls = [x for x in segs if x[2] not in ("idle", "thinking")]
        longest = max(calls, key=lambda x: x[1] - x[0], default=None)
        recent = evs[-1][1] if evs else None
        status = "done" if done else ("working" if recent and now - recent < 120 else "idle")
        agents.append({
            "id": aid, "type": "lead" if aid == "lead" else (md.get("agentType") or "general-purpose"),
            "description": md.get("description", ""), "parent": None if aid == "lead" else parent.get(aid, "lead"),
            "first": evs[0][1] if evs else None, "last": recent, "status": status,
            "busy": busy, "thinking": think,
            "longest": {"secs": longest[1] - longest[0], "title": longest[3], "kind": longest[2]} if longest else None,
            "segs": segs, "active": busy > 0 or any(m["from"] == aid or m["to"] == aid for m in messages),
        })
    # Tree order: the lead, then each helper under whoever started it, in order of starting.
    kids = {}
    for a in agents:
        if a["parent"]:
            kids.setdefault(a["parent"] if a["parent"] in logs else "lead", []).append(a)
    order, by_id = [], {a["id"]: a for a in agents}

    def walk(a, depth):
        a["depth"] = depth
        order.append(a)
        for k in sorted(kids.get(a["id"], []), key=lambda x: x["first"] or 0):
            walk(k, depth + 1)
    walk(by_id["lead"], 0)
    # Show the agents that did something in the window, with whoever started them for context.
    keep = {"lead"}
    for a in order:
        if a["active"]:
            x = a
            while x and x["id"] not in keep:
                keep.add(x["id"])
                x = by_id.get(x["parent"])
    order = [a for a in order if a["id"] in keep]
    for a in order:
        a.pop("active", None)
    messages = [m for m in messages if m["from"] in keep and m["to"] in keep]
    return {"start": start, "end": end, "now": now, "live": live, "window": window, "first": first,
            "agents": order, "messages": messages, "hidden": len(agents) - len(order)}


def session_cwd(sid):
    """The folder the session runs in: on its log's first rows."""
    s = find_session(sid)
    if not s:
        return None
    with open(s["path"], encoding="utf-8", errors="replace") as fh:
        for line, _ in zip(fh, range(200)):
            m = re.search(r'"cwd":"((?:[^"\\]|\\.)*)"', line)
            if m:
                return json.loads('"' + m.group(1) + '"')
    return None


def role_prompt(sid, role):
    """A role's instructions as written: the lead's from lead.md, a helper role's from its definition file."""
    if role == "lead":
        try:
            text = (HERE / "lead.md").read_text(encoding="utf-8").replace("{{root}}", str(HERE))
        except OSError:
            return {"error": "lead.md not found"}
        return {"role": "lead", "name": "Lead", "source": str(HERE / "lead.md"), "text": text}
    d = definitions(session_cwd(sid)).get(role)
    if not d or not d.get("file"):
        return {"role": role, "name": role, "source": "built-in", "text": "This is a built-in agent type: its instructions are part of Claude Code and not on disk."}
    try:
        t = Path(d["file"]).read_text(encoding="utf-8")
    except OSError:
        return {"error": "definition file not readable"}
    body = re.sub(r"\A---\n.*?\n---\n?", "", t, flags=re.S)
    return {"role": role, "name": d["name"], "description": d["description"], "source": d["file"], "text": body.strip()}


# ---- Tweak files: the person's additions to the lead and the roles (README, "Tweaking the prompts") ----
# Only lead.md and <team-kit role>.md, only in the personal folder and the session's project folder;
# the client names a scope and a role, never a path.

TWEAK_MAX = 20 * 1024  # the hook reads this much of each file and cuts the rest
TOKEN = secrets.token_urlsafe(24)  # the page gets it from the served page; writes must send it back


def tweak_names():
    return ["lead"] + sorted(p.stem for p in (HERE / "agents").glob("*.md"))


def project_tweak_dir(cwd):
    """As the hook finds it. Inside a git project: the nearest existing .claude/team-kit from the
    session's folder up to the git root. With no git root above (or only above the home folder):
    the session folder's own, no walking up. None there: <cwd>/.claude/team-kit.
    None when the session runs in the home folder itself (its folder is the personal one)."""
    if not cwd:
        return None
    start = Path(cwd)
    if start == HOME:
        return None
    chain, git, d = [], False, start
    for _ in range(64):
        if d == HOME:
            break
        chain.append(d)
        if (d / ".git").exists():
            git = True
            break
        if d.parent == d:
            break
        d = d.parent
    for d in chain if git else chain[:1]:
        if (d / ".claude" / "team-kit").is_dir():
            return d / ".claude" / "team-kit"
    return start / ".claude" / "team-kit"


def tweak_dirs(sid):
    out = {"personal": HOME / ".claude" / "team-kit"}
    proj = project_tweak_dir(session_cwd(sid))
    if proj and proj.resolve() != out["personal"].resolve():
        out["project"] = proj
    return out


def digest(text):
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16] if text is not None else ""


def tweaks_view(sid):
    names, scopes = tweak_names(), {}
    for scope, d in tweak_dirs(sid).items():
        files = {}
        for n in names:
            f = d / f"{n}.md"
            if f.is_file():
                try:
                    t = f.read_bytes()[: 4 * TWEAK_MAX].decode("utf-8", "replace")
                except OSError:
                    continue
                files[n] = {"text": t, "size": f.stat().st_size, "hash": digest(t)}
        scopes[scope] = {"dir": str(d), "exists": d.is_dir(), "files": files}
    return {"scopes": scopes, "names": names, "max": TWEAK_MAX, "cwd": session_cwd(sid)}


def tweak_write(sid, body):
    """One change: write or delete <name>.md in one scope's folder, or create the personal folder."""
    scope, name, action = body.get("scope"), body.get("name"), body.get("action")
    dirs = tweak_dirs(sid)
    if scope not in dirs:
        return {"ok": False, "error": "unknown scope" if scope != "project" else "this session has no project folder (it runs in the home folder)"}
    d = dirs[scope]
    if action == "init":  # only the empty personal folder: it stops the first-run hint
        if scope != "personal":
            return {"ok": False, "error": "init is for the personal folder only"}
        d.mkdir(parents=True, exist_ok=True)
        return {"ok": True, "dir": str(d)}
    if name not in tweak_names():
        return {"ok": False, "error": "unknown name: use lead or a team-kit role"}
    f = d / f"{name}.md"
    try:
        old = f.read_bytes()[: 4 * TWEAK_MAX].decode("utf-8", "replace") if f.is_file() else None
    except OSError:
        old = None
    # The page must say which version it saw (base: the file's hash; "" or null when there was
    # no file). A file changed since then, or a write that names no version over an existing
    # file, is refused: nothing is overwritten unseen.
    base = body.get("base") or ""
    if not isinstance(base, str) or (f.exists() and (old is None or base != digest(old))) or (not f.exists() and base):
        return {"ok": False, "error": "the file changed since the page read it; reload and try again", "conflict": True}
    if action == "delete":
        if f.is_file():
            f.unlink()
        return {"ok": True, "path": str(f), "deleted": True}
    if action != "write":
        return {"ok": False, "error": "unknown action"}
    text = body.get("text")
    if not isinstance(text, str):
        return {"ok": False, "error": "text must be a string"}
    data = text.encode("utf-8")
    if len(data) > TWEAK_MAX:
        return {"ok": False, "error": f"too big: {len(data)} bytes, the most is {TWEAK_MAX} (20 KB)"}
    d.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{name}.", suffix=".tmp", dir=d)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        mask = os.umask(0); os.umask(mask)
        os.chmod(tmp, 0o666 & ~mask)  # a plain file, as an editor would make it (mkstemp makes it private)
        os.replace(tmp, f)
    except OSError as err:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        return {"ok": False, "error": f"could not write: {err.strerror}"}
    return {"ok": True, "path": str(f), "size": len(data), "hash": digest(text)}


PAGE = HERE / "orgchart.html"


def version():
    """Changes whenever the server's or the page's code changes; the page reloads itself on a new one."""
    return "-".join(str(f.stat().st_mtime_ns) for f in (Path(__file__), PAGE) if f.exists())
DEFAULT = None
PORT = None  # the port this server listens on, set at start
TABS = {"open": 0, "lock": threading.Lock(), "opened_at": 0.0}  # page tabs connected to /api/events


def open_page(sid, panel=None):
    """Opens the page in the person's default browser when no tab has it open; at most once per 30 s."""
    with TABS["lock"]:
        if TABS["open"] > 0 or time.time() - TABS["opened_at"] < 30 or not PORT:
            return False
        TABS["opened_at"] = time.time()
    url = f"http://127.0.0.1:{int(PORT)}/?id={re.sub(r'[^A-Za-z0-9_-]', '', sid or '')}" + ("&panel=setup" if panel == "setup" else "")
    try:
        wsl = "microsoft" in Path("/proc/version").read_text().lower()
    except OSError:
        wsl = False
    if wsl:  # explorer.exe would open File Explorer, not the browser
        cmd, cwd = ["powershell.exe", "-NoProfile", "-Command", f"Start-Process '{url}'"], "/mnt/c"
    elif platform.system() == "Darwin":
        cmd, cwd = ["open", url], None
    else:
        cmd, cwd = ["xdg-open", url], None
    try:
        subprocess.run(cmd, cwd=cwd, timeout=15, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except (OSError, subprocess.SubprocessError):
        return False
VIEW = {"agent": None, "seq": 0}  # what the page should show; set by POST /api/view
SNAP = {"seq": 0, "done": threading.Condition(), "file": None, "size": None}  # screenshots the page takes of itself
SHOTS = HOME / ".cache" / "team-kit" / "shots"


def resolve_view(sid, want):
    """'lead', 'close', an agent id, a role ('builder': its latest helper) or words from a task."""
    w = (want or "").strip().lower()
    if w in ("", "close", "none", "chart"):
        return None, "chart"
    if w in ("call", "voice", "voice call"):
        return "call", "Voice call"
    if w in ("lead", "main", "me"):
        return "lead", "Lead"
    if w in ("setup", "set up", "wizard"):
        return "setup", "the Setup panel"
    v = session_view(sid)
    hs = sorted(v.get("helpers", []), key=lambda h: h.get("last") or 0, reverse=True)
    for h in hs:
        if h["id"].lower() == w:
            return h["id"], h["description"] or h["type"]
    for h in hs:
        if h["type"].lower() == w or h["type"].lower().split(":")[-1] == w:
            return h["id"], h["description"] or h["type"]
    for h in hs:
        if w in (h["description"] or "").lower() or w in h["type"].lower():
            return h["id"], h["description"] or h["type"]
    raise LookupError(f"no helper matches '{want}'; helpers: " + ", ".join(f"{h['type']} ({h['description']})" for h in hs))


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body, ctype="application/json", status=200):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def local_host(self):
        """Only requests addressed to this server by its local name: a page on another site that
        points its own name at 127.0.0.1 (DNS rebinding) sends its own Host and is refused."""
        host = (self.headers.get("Host") or "").strip().lower()
        name, _, port = host.rpartition(":") if host.count(":") == 1 else (host, "", "")
        return name in ("127.0.0.1", "localhost") and (not port or port == str(PORT))

    def token_ok(self):
        return secrets.compare_digest(self.headers.get("X-Team-Kit-Token") or "", TOKEN)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if not self.local_host():
            return self.send_error(403)
        if u.path == "/":
            self.send(PAGE.read_bytes().replace(b"{{TOKEN}}", TOKEN.encode()), "text/html")
        elif u.path == "/api/tweaks":
            if not self.token_ok():
                return self.send_error(403)
            self.send(tweaks_view(q.get("id") or DEFAULT))
        elif u.path == "/vendor/modern-screenshot.js":
            self.send((HERE / "vendor" / "modern-screenshot.js").read_bytes(), "text/javascript")
        elif u.path == "/api/whoami":  # the plugin looks for a server of its session before starting one
            self.send({"app": "team-kit-orgchart", "session": DEFAULT, "pid": os.getpid(), "token": TOKEN if self.headers.get("X-Team-Kit-Plugin") == "1" else None})
        elif u.path == "/api/sessions":
            self.send([{**s, "path": None} for s in sessions()[:40]])
        elif u.path == "/api/session":
            self.send(session_view(q.get("id") or DEFAULT))
        elif u.path == "/api/events":
            self.events(q.get("id") or DEFAULT)
        elif u.path == "/api/timeline":
            try:
                window = max(0, int(float(q.get("window") or 3600)))
            except ValueError:
                window = 3600
            self.send(timeline(q.get("id") or DEFAULT, window))
        elif u.path == "/api/prompt":
            self.send(role_prompt(q.get("id") or DEFAULT, q.get("role", "lead")))
        elif u.path == "/api/conversation":
            self.send(conversation(q.get("id") or DEFAULT, q.get("agent", "lead")))
        else:
            self.send_error(404)

    def events(self, sid):
        """Server-sent events: 'update' the moment the session's logs or the view change."""
        s = find_session(sid)
        if not s:
            return self.send_error(404)
        folder = Path(s["path"]).with_suffix("") / "subagents"

        def stamp():
            files = [Path(s["path"])] + list(folder.glob("agent-*"))
            out = [VIEW["seq"], SNAP["seq"]]
            for f in files:
                try:
                    st = f.stat(); out.append((f.name, st.st_mtime_ns, st.st_size))
                except OSError:
                    pass
            return out

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        last, beat, ver = None, 0.0, None
        with TABS["lock"]:
            TABS["open"] += 1
        try:
            while True:
                if version() != ver:
                    ver = version()
                    self.wfile.write(f"event: hello\ndata: {ver}\n\n".encode()); self.wfile.flush()
                now = stamp()
                if now != last:
                    self.wfile.write(b"event: update\ndata: {}\n\n"); self.wfile.flush(); last = now; beat = time.time()
                elif time.time() - beat > 15:
                    self.wfile.write(b": keep-alive\n\n"); self.wfile.flush(); beat = time.time()
                time.sleep(0.2)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with TABS["lock"]:
                TABS["open"] -= 1

    def snap(self):
        """Asks the open page for a picture of itself and waits for it: the saved file's path."""
        with SNAP["done"]:
            SNAP["seq"] += 1
            want = SNAP["seq"]
            got = SNAP["done"].wait_for(lambda: SNAP["file"] and SNAP["file"][0] == want, timeout=15)
        if not got:
            return self.send({"ok": False, "error": "No open org chart page answered within 15 seconds. Is it open in a browser?"})
        return self.send({"ok": True, "file": SNAP["file"][1], "size": SNAP["size"]})

    def snap_upload(self, body):
        data = str(body.get("png") or "")
        if not data.startswith("data:image/png;base64,"):
            return self.send({"ok": False, "error": "not a png"})
        SHOTS.mkdir(parents=True, exist_ok=True)
        f = SHOTS / time.strftime("chart-%Y%m%d-%H%M%S.png")
        f.write_bytes(base64.b64decode(data.split(",", 1)[1]))
        with SNAP["done"]:
            SNAP["file"], SNAP["size"] = (int(body.get("seq") or 0), str(f)), body.get("size")
            SNAP["done"].notify_all()
        self.send({"ok": True})

    def do_POST(self):
        u = urlparse(self.path)
        # JSON only: a browser page elsewhere cannot send this without asking first.
        if "application/json" not in (self.headers.get("Content-Type") or "") or not self.local_host():
            return self.send_error(404)
        if u.path == "/api/tweaks":
            if not self.token_ok():
                return self.send_error(403)
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n > 4 * TWEAK_MAX + 4096:
                    return self.send({"ok": False, "error": "too big"})
                body = json.loads(self.rfile.read(n) or b"{}")
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
            answer = tweak_write(body.get("session") or DEFAULT, body)
            return self.send(answer, status=409 if answer.get("conflict") else 200)
        if u.path == "/api/quit":  # the session ended: the plugin stops its server
            if not self.token_ok():
                return self.send_error(403)
            self.send({"ok": True})
            threading.Timer(0.2, lambda: os._exit(0)).start()
            return
        if u.path == "/api/snap":
            return self.snap()
        if u.path == "/api/snap-upload":
            try:
                return self.snap_upload(json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0))))
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
        if u.path != "/api/view":
            return self.send_error(404)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            agent, label = resolve_view(body.get("session") or DEFAULT, body.get("agent"))
        except LookupError as err:
            return self.send({"ok": False, "error": str(err)})
        except ValueError:
            return self.send({"ok": False, "error": "bad request"})
        VIEW.update(agent=agent, seq=VIEW["seq"] + 1)
        opened = open_page(body.get("session") or DEFAULT, agent)
        self.send({"ok": True, "showing": label, "openedTab": opened, "tabsOpen": TABS["open"]})


if __name__ == "__main__":
    args = sys.argv[1:]
    port = 8765
    detach = "--detach" in args
    if detach:
        args.remove("--detach")
    if "--port" in args:
        i = args.index("--port"); port = int(args[i + 1]); del args[i:i + 2]
    all_s = sessions()
    if not all_s:
        sys.exit("No Claude Code sessions found in ~/.claude/projects")
    DEFAULT = args[0] if args else all_s[0]["id"]
    for p in range(port, port + 20):  # next free port if this one is taken
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", p), H)
            PORT = p
            break
        except OSError:
            continue
    else:
        sys.exit(f"No free port in {port}-{port + 19}")
    print(f"Org chart for session {DEFAULT}: http://127.0.0.1:{p}/?id={DEFAULT}", flush=True)
    if detach and hasattr(os, "fork"):
        # Outlive the plugin that started it (a plugin reload ends its children): a new session,
        # no tie to its pipes. It ends on /api/quit, or when the session has been still for long.
        if os.fork():
            os._exit(0)
        os.setsid()
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)

    def quit_when_still(hours=12):
        """Ends the server once the session's logs have not changed for `hours` (a fallback when
        the session ended without telling it)."""
        while True:
            time.sleep(600)
            s = find_session(DEFAULT)
            folder = Path(s["path"]).with_suffix("") if s else None
            files = ([Path(s["path"])] + list((folder / "subagents").glob("agent-*.jsonl"))) if s else []
            newest = max((f.stat().st_mtime for f in files if f.exists()), default=0)
            if time.time() - newest > hours * 3600:
                os._exit(0)

    threading.Thread(target=quit_when_still, daemon=True).start()

    def restart_on_change():
        """Runs the new code when orgchart.py changes, on the same port, unless it does not compile."""
        me = Path(__file__)
        seen = me.stat().st_mtime_ns
        while True:
            time.sleep(0.5)
            now = me.stat().st_mtime_ns
            if now == seen:
                continue
            seen = now
            try:
                compile(me.read_text(), str(me), "exec")
            except SyntaxError as err:
                print(f"orgchart.py changed but does not compile ({err}); keeping the running version", flush=True)
                continue
            srv.socket.close()
            os.execv(sys.executable, [sys.executable, "-I", str(me), DEFAULT, "--port", str(p)])

    threading.Thread(target=restart_on_change, daemon=True).start()
    srv.serve_forever()
