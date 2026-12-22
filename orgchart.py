"""python3 orgchart.py [session-id] [--port 8765]

A live org chart of one Claude Code session in your browser: the lead (the
session) on top, every agent role (definition) below it, and each helper that
was started under its role. Click a card to read its conversation.

Reads only Claude Code's own logs in ~/.claude/projects; changes nothing.
Serves on 127.0.0.1 only. Uses the Python standard library alone.
"""
import contextlib, json, sys, os, stat, time, re, glob, select, ipaddress, base64, hashlib, secrets, shutil, socket, tempfile, threading, subprocess, platform, datetime as dt
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode, unquote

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


FOLDS = {}  # (log path, fold class) -> the fold of the log so far and the byte offset it reached
FOLDS_LOCK = threading.Lock()
LINE_END = re.compile(rb"\r\n|\r|\n")  # what reading the log as text (universal newlines) splits on


def fold(path, make, *args):
    """make().view(*args) after make().feed(row) for every JSON row of the log, in order.
    The logs only grow, so each fold is kept per path and fed only the lines added since the last
    call; it starts over when the file shrank or is another file (inode). A last line without a
    line end counts once it parses (a JSON object cannot grow into another one), as it did when
    the whole file was read each time. A file rewritten in place is caught by its mtime changing
    at the same size, or by the bytes just before the offset no longer matching. view() runs
    under the fold's lock and must return objects the caller may keep and change: never the
    fold's own lists or dicts."""
    path = str(path)
    try:
        st = os.stat(path)
    except OSError:
        return make().view(*args)
    key = (path, make)
    with FOLDS_LOCK:
        c = FOLDS.get(key)
        if (c is None or c["file"] != (st.st_dev, st.st_ino) or st.st_size < c["off"]
                or (st.st_size == c["off"] and c["mtime"] not in (None, st.st_mtime_ns))):
            if len(FOLDS) > 512:
                FOLDS.clear()
            c = FOLDS[key] = {"file": (st.st_dev, st.st_ino), "off": 0, "mtime": None, "mark": b"", "acc": make(), "lock": threading.Lock()}
    with c["lock"]:
        if c["acc"] is None:  # dropped by a failed feed while this call waited
            return fold(path, make, *args)
        if st.st_size != c["off"]:
            try:
                with open(path, "rb") as fh:
                    fh.seek(c["off"] - len(c["mark"]))
                    data = fh.read()
            except OSError:
                data = c["mark"]
            if not data.startswith(c["mark"]):  # not the file that was read before: start over
                with FOLDS_LOCK:
                    if FOLDS.get(key) is c:
                        del FOLDS[key]
                c["acc"] = None
                return fold(path, make, *args)
            data, start = data[len(c["mark"]):], c["off"]
            cr = b"\r" in data
            end = max(data.rfind(b"\n"), data.rfind(b"\r") if cr else -1) + 1
            lines = (LINE_END.split(data[:end]) if cr else data[:end].split(b"\n"))[:-1]
            acc = c["acc"]
            try:
                for line in lines:
                    try:
                        row = json.loads(line.decode("utf-8", "replace"))
                    except ValueError:
                        continue
                    if isinstance(row, dict):
                        acc.feed(row)
                c["off"] += end
                if end < len(data):  # a last line with no line end yet
                    try:
                        row = json.loads(data[end:].decode("utf-8", "replace"))
                    except ValueError:
                        row = None  # still being written: read again next time
                    else:
                        if isinstance(row, dict):
                            acc.feed(row)
                        c["off"] += len(data) - end
                used = data if c["off"] - start == len(data) else data[:end]
                c["mark"] = (c["mark"] + used)[-64:]
            except Exception:
                c["acc"] = None  # half fed: drop it; the next call starts over
                with FOLDS_LOCK:
                    if FOLDS.get(key) is c:
                        del FOLDS[key]
                raise
        c["mtime"] = st.st_mtime_ns if c["off"] == st.st_size else None  # read past the stat: not known
        return c["acc"].view(*args)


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


class Summary:
    """Stats over one transcript, fed row by row (see fold): first ask, last step, tokens, times;
    and the session's title and whether a voice call is open (used for the lead's log)."""

    def __init__(self):
        self.seen, self.first, self.last, self.cwd, self.ask, self.last_step, self.ctx, self.steps = {}, None, None, None, None, None, 0, 0
        self.title, self.call = None, {"open": False, "since": None}

    def feed(self, e):
        t = ts(e.get("timestamp") or "")
        if t:
            self.first = self.first or t
            self.last = t
        self.cwd = self.cwd or e.get("cwd")
        m = e.get("message") or {}
        if e.get("type") == "user" and self.ask is None:
            c = clean(text_of(m.get("content")))
            if c and not note_of(c):  # the first thing really asked, not a command or a notice
                self.ask = c
        u = m.get("usage")
        if u and m.get("id"):
            self.seen[m["id"]] = (u.get("output_tokens", 0),
                                  u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0))
            self.ctx = self.seen[m["id"]][1]
        if e.get("type") == "assistant":
            self.steps += 1
            if isinstance(m.get("content"), list):
                for b in m["content"]:
                    if b.get("type") == "tool_use" and b.get("name") != "VoiceCallRecord":
                        self.last_step = call_title(b.get("name") or "", b.get("input"))
                    elif b.get("type") == "text" and b.get("text", "").strip():
                        self.last_step = "wrote: " + b["text"].strip()[:120]
        if self.title is None and e.get("type") in ("summary", "custom-title"):
            self.title = e.get("summary") or e.get("title") or None
        if e.get("type") == "system" and e.get("subtype") == "local_command":  # the last '/voice call' start or end
            mk = CALL_MARK.search(str(e.get("content") or ""))
            if mk and (self.call["open"] or mk.group(1) != "Not on a call"):
                self.call = {"open": mk.group(1) == "Started a call", "since": e.get("timestamp")}

    def view(self):
        return {
            "first": self.first, "last": self.last, "cwd": self.cwd, "ask": (self.ask or "")[:400],
            "lastStep": self.last_step, "outTokens": sum(v[0] for v in self.seen.values()), "context": self.ctx,
            "steps": self.steps,
        }, self.title, dict(self.call)


def frontmatter(path):
    try:
        parts = agent_split(Path(path).read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None
    return {k: v[0] for k, v in parts[2].items()} if parts else None


def definitions(cwd):
    """Agent roles: this plugin's, the user's, and the project's."""
    defs = {}
    here = project_match(cwd)  # the hook adds its members as this plugin's
    sources = [(here["dir"] / "agents", "team-kit:")] if here and not here["broken"] else []
    sources += [(HERE / "agents", "team-kit:"), (HOME / ".claude" / "agents", "")]
    if cwd:
        sources.append((Path(cwd) / ".claude" / "agents", ""))
    for folder, prefix in sources:
        for f in sorted(glob.glob(str(folder / "*.md"))):
            fm = frontmatter(f)
            if fm and fm.get("name"):
                key = prefix + fm["name"]
                defs[key] = {"type": key, "name": fm["name"], "description": fm.get("description", ""), "source": str(folder), "file": f}
    return defs


# A call ended by voice leaves no "Ended the call" row; "Not on a call" (the answer to a later
# '/voice hangup') is then the first sign that it is over.
CALL_MARK = re.compile(r"<local-command-stdout>(Started a call|Ended the call|Not on a call)")


def session_view(sid):
    s = find_session(sid)
    if not s:
        return {"error": f"no session {sid}"}
    lead, title, call = fold(s["path"], Summary)
    folder = Path(s["path"]).with_suffix("")
    helpers = []
    for meta in sorted((folder / "subagents").glob("agent-*.meta.json")):
        try:
            md = json.loads(meta.read_text())
        except (OSError, ValueError):
            md = {}
        aid = meta.name[len("agent-"):-len(".meta.json")]
        st = fold(meta.with_name(f"agent-{aid}.jsonl"), Summary)[0]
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
    return {"view": VIEWS.get(s["id"], {"agent": None, "seq": 0}), "snap": SNAP["seqs"].get(s["id"], 0), "session": {**s, "path": None}, "title": title, "call": call, "lead": lead, "roles": list(defs.values()), "helpers": helpers, "now": time.time()}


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


# A tag, not any "<": in "(`<` → `<\\`)" a plain <[^>]+> runs on into the text and takes its start away.
TAG = re.compile(r"<[/\\]*[A-Za-z][^<>]*>")


def send_failed(b):
    """Whether a SendMessage result says it did not arrive: an unknown name comes back as
    {"success":false,...} without is_error."""
    c = b.get("content")
    c = c if isinstance(c, str) else text_of(c)
    return bool(b.get("is_error")) or bool(re.match(r'\s*\{\s*"success"\s*:\s*false\b', c or ""))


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
            body = TAG.sub("", text).strip()
            return label, body
    return None


class Conversation:
    """The chat rows of one log, fed row by row (see fold). A tool call's helper (the helper its
    Agent call started) is filled in by view(), from the meta files as they are now."""

    def __init__(self):
        self.items, self.calls, self.heard, self.run = [], {}, set(), None
        self.on_call = False
        self.said = []  # (time, text) of what was typed on this page (see "Typing to Claude on the page")

    def add(self, item):
        self.items.append(item)
        self.run = None

    def feed(self, e):
        items, calls, heard, add = self.items, self.calls, self.heard, self.add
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
            return
        if kind == "system" and e.get("subtype") == "voice_call_talk":
            for who, said in re.findall(r"^(\w[\w ]*?) \(voice\): (.*)$", str(e.get("content") or ""), re.M):
                talk = f"{who} (voice): {said}"
                if talk not in heard:
                    heard.add(talk)
                    items.append({"kind": "voice", "who": who + " (voice)", "text": said[:4000], "time": when})
            return
        if kind == "system" and e.get("subtype") == "local_command":
            mk = CALL_MARK.search(str(e.get("content") or ""))
            if mk and (self.on_call or mk.group(1) != "Not on a call"):
                self.on_call = mk.group(1) == "Started a call"
                add({"kind": "note", "text": "Call started" if self.on_call else "Call ended", "detail": "", "time": when})
            return
        origin, at = e.get("origin"), e.get("attachment")
        if kind == "attachment" and isinstance(at, dict) and at.get("type") == "queued_command" and at.get("commandMode") == "prompt":
            # Typed while Claude was working, and read inside the running turn: the log has it as an attachment.
            origin, c = at.get("origin"), at.get("prompt")
            if isinstance(origin, dict) and (origin.get("kind") == "human" or origin.get("asUser") is True):
                kind = "user"
        if kind not in ("user", "assistant"):
            return
        page = isinstance(origin, dict) and origin.get("kind") == "plugin" and origin.get("name") == "team-kit" and origin.get("asUser") is True
        if page:
            self.said.append((when, c if isinstance(c, str) else text_of(c)))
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
                    add({"kind": kind, "text": t[:8000], "time": when, **({"via": True} if page else {})})
            elif k == "tool_use" and b.get("name") != "VoiceCallRecord":
                if self.run is None:
                    self.run = {"kind": "tools", "calls": [], "time": when}
                    items.append(self.run)
                call = {"id": b.get("id"), "name": b.get("name"), "title": call_title(b.get("name") or "", b.get("input")),
                        "input": json.dumps(b.get("input"), ensure_ascii=False, indent=1)[:2000],
                        "result": None, "error": False, "helper": None}
                self.run["calls"].append(call)
                calls[call["id"]] = call
            elif k == "tool_result" and b.get("tool_use_id") in calls:
                r = b.get("content")
                r = r if isinstance(r, str) else text_of(r)
                call = calls[b["tool_use_id"]]
                call["result"], call["error"] = clean(r)[:3000], send_failed(b) if call["name"] == "SendMessage" else bool(b.get("is_error"))

    def view(self, helper_of):
        """Copies of the rows, for the caller to change. helper_of None: only what was typed on this page."""
        if helper_of is None:
            return list(self.said)
        return [{**it, "calls": [{**x, "helper": helper_of.get(x["id"])} for x in it["calls"]]} if it["kind"] == "tools" else dict(it)
                for it in self.items]


def conversation(sid, aid, after=None, before=None):
    """The chat as rows: words said, and each stretch of tool calls between them as one run.
    Each row carries `t` (epoch seconds; a row without its own time has the one before it).
    With `after`/`before` only the rows in [after, before) come back (for the timeline)."""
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
    items = fold(path, Conversation, helper_of)
    # A spoken line the call passed on is also a typed message: show it once, as the message.
    norm = lambda x: " ".join(x.split())[:200]
    typed = {norm(it["text"]) for it in items if it["kind"] == "user"}
    if not only_call:  # the call alone keeps the person's spoken lines: there no typed copy shows
        items = [it for it in items if not (it["kind"] == "voice" and it["who"].startswith("User") and norm(it["text"]) in typed)]
    if only_call:
        items = [it for it in items if it["kind"] == "voice" or (it["kind"] == "note" and it["text"].startswith("Call "))]
    for it in items:
        if it["kind"] == "tools":
            it["key"] = it["calls"][0]["id"]
            it["failed"] = sum(1 for x in it["calls"] if x["error"])
            it["running"] = sum(1 for x in it["calls"] if x["result"] is None)
            it["helpers"] = sum(1 for x in it["calls"] if x["helper"])
    t = None
    for it in items:
        t = ts(it.get("time") or "") or t
        it["t"] = t
    if s["id"] == DEFAULT and aid == "lead":
        say_rows(items)
    if after is not None or before is not None:
        lo, hi = after or 0, before or float("inf")
        sel = [it for it in items if it["t"] is not None and lo <= it["t"] < hi]
        return {"items": sel[-2000:], "total": len(sel)}
    return {"items": items[-300:], "total": len(items)}


# ---- Timeline: what each agent spent its time on, and who messaged whom ----

READ_TOOLS = {"Read", "WebFetch", "WebSearch", "Grep", "Glob", "ToolSearch", "Skill"}
EDIT_TOOLS = {"Edit", "MultiEdit", "Write", "NotebookEdit"}
TALK_TOOLS = {"Agent", "Task", "SendMessage", "SubagentHandback", "Workflow", "VoiceCallRecord"}
READ_SHELL = re.compile(r"^(?:cd\s+[^;&|]+?\s*(?:&&|;)\s*)*(grep|rg|find|cat|ls|head|tail|sed\s+-n)\b")
# A shell command that mostly waits (sleep N, wait, tail -f, a polling loop) is running, not reading,
# even when it ends by reading a file: "sleep 100; cat out" is a long wait with a short read.
# Quoted text is dropped first and only the first word of each command counts, so "grep 'sleep 5' notes"
# and "cat wait.txt" stay reads.
WAIT_WORDS = {"sleep", "wait", "watch", "inotifywait", "while", "until"}
LEAD_WORDS = {"do", "then", "else", "!", "time", "nohup", "sudo", "exec"}


def waits(cmd):
    """Whether a shell command mostly waits: a command starting with sleep, wait, watch, a loop, or tail -f."""
    # a heredoc body is data, not commands: keep "cat <<EOF", drop the lines up to the end word
    cmd = re.sub(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)", lambda m: m.group(0).split("\n", 1)[0], cmd, flags=re.S)
    # quoted text becomes a placeholder word and a # comment (outside quotes, at a word start) goes
    cmd = re.sub(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"|(?<![^\s;&|(])#[^\n]*",
                 lambda m: "" if m.group(0)[0] == "#" else " Q ", cmd)
    for part in re.split(r"[;&|\n(){}`]+", cmd):
        words = part.split()
        while words and (words[0] in LEAD_WORDS or "=" in words[0] and not words[0].startswith("-")):
            words = words[1:]
        if words and words[0] == "timeout":  # timeout [-s SIG] N cmd ...
            words = words[1:]
            while words and words[0].startswith("-"):
                words = words[1:]
            words = words[1:]
        if not words:
            continue
        if words[0] in WAIT_WORDS:
            return True
        if words[0] == "tail" and any(re.fullmatch(r"-[^-]*[fF]\w*|--follow(=\S*)?", w) for w in words[1:]):
            return True
    return False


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
    cmd = str((inp or {}).get("command") or "") if name == "Bash" else ""
    cmd = re.sub(r"^(?:\s*#[^\n]*(?:\n|$))*", "", cmd).lstrip()  # leading comment lines say nothing
    if cmd and READ_SHELL.match(cmd) and not waits(cmd):
        return "read"
    return "run"


# A slash command as logged: its tags (also its output and the caveat before it), or as typed ("/voice call"; not a path);
# and the bookkeeping row Claude Code adds before a message or notification ("tools used before summary")
QUIET_ROW = re.compile(r"\s*(?:<(?:command-(?:name|message)|local-command-\w+)>|<system-reminder>\s*<tools-used-before-summary>|/[a-z][\w:-]*(?:\s|$))")
LOGS = {}  # path -> what was read of it so far; the logs only grow, so each read picks up where the last stopped
LOGS_LOCK = threading.Lock()


def log_events(path):
    """The log as compact events, read incrementally: ('a', t, message id, [calls], stop reason) for the
    model's output, ('u', t, [tool result ids], said, [ids of failed results], no message?) for what came back or was said to it."""
    path = str(path)
    try:
        size = os.path.getsize(path)
    except OSError:
        return []
    with LOGS_LOCK:
        c = LOGS.get(path)
        if c is None or size < c["off"]:
            c = LOGS[path] = {"off": 0, "events": [], "sends": set(), "lock": threading.Lock()}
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
                            c["sends"].add(b.get("id"))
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
                    c["events"].append(("a", t, m.get("id"), calls, m.get("stop_reason")))
            else:
                results = [b.get("tool_use_id") for b in blocks if b.get("type") == "tool_result"]
                said = not results and any(b.get("type") == "text" and (b.get("text") or "").strip() for b in blocks)
                if results or said:
                    errs = [b.get("tool_use_id") for b in blocks if b.get("type") == "tool_result" and (b.get("is_error") or b.get("tool_use_id") in c["sends"] and send_failed(b))]
                    # rows that start no work by themselves: a task notification, a slash command, the summary after a compaction
                    note = not results and ((e.get("origin") or {}).get("kind") == "task-notification" or bool(e.get("isCompactSummary"))
                                            or all(QUIET_ROW.match(b.get("text") or "") for b in blocks if b.get("type") == "text"))
                    c["events"].append(("u", t, results, said, errs, note))
        c["events"].sort(key=lambda ev: ev[1])
        return c["events"]


def segments(events, end):
    """Time segments [start, end, kind, title, call id or None] from the events, up to `end` (None: the last event).
    Between an input and the model's next output it thinks; while a call is out it has that call's
    kind (the call it waits on longest); after it ends its turn it is idle until something arrives.
    One reply is logged as several rows (its text, then each call): between them it is still writing."""
    out, pending, prev, prev_kind = [], {}, None, None
    result_at = {}
    for ev in events:
        if ev[0] == "u":
            for rid in ev[2]:
                result_at.setdefault(rid, ev[1])

    def state(reply, said_to=False, writing=False):
        # Words said to it right after a tool result, with no reply of its own in between, mean
        # its turn had ended there (a helper's final report call, an interrupt): it was idle.
        if said_to and prev_kind == "result" and not pending:
            return "idle", "", None
        if pending:
            c = max(pending.values(), key=lambda c: result_at.get(c["id"], float("inf")))
            return c["kind"], c["title"], c["id"]
        # After a tool result or a call it is surely working; after words said to it only if a
        # reply follows (a local command such as /voice is said to no one).
        # After its own words only if that same reply goes on.
        if prev_kind in ("result", "out") or (prev_kind in ("said-to", "noticed") and reply) or writing:
            return "thinking", "", None
        return "idle", "", None

    def push(t, reply, said_to=False, writing=False):
        if prev is not None and t > prev:
            k, title, cid = state(reply, said_to, writing)
            if out and out[-1][2] == k and out[-1][3] == title and out[-1][4] == cid and out[-1][1] == prev:
                out[-1][1] = t
            else:
                out.append([prev, t, k, title, cid])

    msg_id = stop = None
    for ev in events:
        t = ev[1]
        if ev[0] == "a":
            push(t, True, writing=ev[2] is not None and ev[2] == msg_id)
            stop = ev[4]
            if ev[2] != msg_id:
                pending.clear()  # a new reply: calls still out were abandoned
                msg_id = ev[2]
            for c in ev[3]:
                pending[c["id"]] = c
            prev_kind = "out" if ev[3] else "said"
        else:
            push(t, False, not ev[2])
            for rid in ev[2]:
                pending.pop(rid, None)
            # A task notification, local command or summary after its turn had ended (or before its first) is
            # often never answered: noticed, not yet at work.
            if ev[5] and (prev_kind in (None, "noticed") or prev_kind == "said" and stop != "tool_use"):
                prev_kind = "noticed"
            else:
                prev_kind = "result" if ev[2] else "said-to"
        prev = t
    if end is not None and prev is not None and end > prev:
        # still open at the end: what it is doing now (words of a reply that will end in a call: writing that call)
        # A message said to it will be answered; such a row counts only once something of its own follows.
        push(end, prev_kind != "noticed", writing=prev_kind == "said" and stop == "tool_use")
    return out


OUT_SHOW = 4096  # what a bar's popup shows of a tool's output: about this much of its start and end


def agent_log(sid, aid):
    """The log file of an agent of this session (the lead's, or a helper's by its id); None if unknown."""
    s = find_session(sid)
    if not s or (aid != "lead" and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", aid or "")):
        return None
    p = Path(s["path"]) if aid == "lead" else Path(s["path"]).with_suffix("") / "subagents" / f"agent-{aid}.jsonl"
    return p if p.is_file() else None


def cut_text(text, keep=OUT_SHOW):
    """The start and the end of a long text, with how many characters (and lines) were left out between them."""
    if len(text) <= keep:
        return text
    head, tail = text[: keep // 2], text[-keep // 2:]
    mid = text[keep // 2: -keep // 2]
    lines = mid.count("\n")
    more = f" ({lines:,} line{'' if lines == 1 else 's'})" if lines else ""
    return f"{head}\n… {len(mid):,} characters{more} left out …\n{tail}"


def tool_result(sid, aid, use):
    """What a tool call of this agent returned: its text (cut to OUT_SHOW), whether it failed and
    how long it took. Only ids found in this agent's own log; the page sends ids, never paths."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", use or ""):
        return {"error": "bad id"}
    path = agent_log(sid, aid)
    if not path:
        return {"error": "no such agent"}
    data = path.read_bytes()
    # Other rows name the id too (Claude Code's data-flow records list tool ids), so keep looking
    # until the row that really is the call, and the one that really is its result.
    call = log_row(data, f'"id":"{use}"', "assistant", "tool_use", "id", use)
    started = ts(call[0].get("timestamp") or "") if call else None
    found = log_row(data, f'"tool_use_id":"{use}"', "user", "tool_result", "tool_use_id", use)
    if not found:
        return {"pending": bool(call), "error": None if call else "no such call"}
    row, b = found
    c = b.get("content")
    text = c if isinstance(c, str) else "\n".join(x.get("text", "") if x.get("type") == "text" else f"[{x.get('type')}]" for x in c or [] if isinstance(x, dict))
    done = ts(row.get("timestamp") or "")
    return {"text": cut_text(text), "chars": len(text), "isError": bool(b.get("is_error")),
            "secs": round(done - started, 1) if done and started else None}


def log_row(data, needle, kind, block, field, use):
    """The first row of this type whose content has a block of this type with field == use, and that block."""
    key, i = needle.encode(), 0
    while (i := data.find(key, i)) >= 0:
        end = data.find(b"\n", i)
        end = len(data) if end < 0 else end
        ln, i = data[data.rfind(b"\n", 0, i) + 1: end], end
        try:
            row = json.loads(ln.decode("utf-8", "replace"))
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get("type") != kind:
            continue
        for b in (row.get("message") or {}).get("content") or []:
            if isinstance(b, dict) and b.get("type") == block and b.get(field) == use:
                return row, b
    return None


class Written:
    """The agent's own words with their times, [(time, text)], and its replies, fed row by row (see fold).
    One reply (API response) is logged as several rows with the same message id and the same usage:
    it is one entry here, so its tokens count once."""

    def __init__(self):
        self.rows, self.replies = [], {}

    def feed(self, e):
        t = ts(e.get("timestamp") or "") if e.get("type") == "assistant" else None
        if t is None:
            return
        m = e.get("message") or {}
        u = m.get("usage") if isinstance(m.get("usage"), dict) else {}
        r = self.replies.setdefault(m.get("id") or e.get("uuid") or t, {"first": t, "last": t, "opens": False, "thought": 0, "notes": [], "calls": [], "tokens": None, "thinking": None})
        last, r["last"] = r["last"], t
        det = u.get("output_tokens_details")
        n, k = u.get("output_tokens"), det.get("thinking_tokens") if isinstance(det, dict) else None
        if isinstance(n, int) and isinstance(k, int):  # an older log has no split: then no tokens at all
            r["tokens"], r["thinking"] = n, k
        for b in m.get("content") or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and (b.get("text") or "").strip():
                self.rows.append((t, b["text"].strip()))
            elif b.get("type") in ("thinking", "redacted_thinking"):
                if t == r["first"]:
                    r["opens"] = True  # it began with thinking: from the start of the stretch to here
                r["thought"] += max(0, t - last)
                if (b.get("thinking") or "").strip():
                    r["notes"].append((t, b["thinking"].strip()))
            elif b.get("type") == "tool_use":
                r["calls"].append(b.get("name") or "a tool")

    def view(self, t0, t1):
        """What was written from t0 to just after t1, and the replies with a row in (t0, t1]."""
        return ([w for t, w in self.rows if t0 <= t <= t1 + 2],
                [{**r, "notes": list(r["notes"]), "calls": list(r["calls"])} for r in self.replies.values() if r["first"] <= t1 and r["last"] > t0])


def written_text(sid, aid, t0, t1):
    """What the agent did in a stretch without a call out (t0 to t1): its text, what its thinking
    blocks say (mostly nothing: a summary or a progress note at best), and `did`: seconds and tokens
    of thinking and of writing, and the calls it ended in. Tokens are null when the log has none."""
    path = agent_log(sid, aid)
    if not path:
        return {"error": "no such agent"}
    words, replies = fold(path, Written, t0, t1)
    text = "\n\n".join(words)
    notes = "\n\n".join(w for r in replies for t, w in r["notes"] if t0 < t <= t1)
    new = [r for r in replies if r["first"] > t0]  # a reply counts in the stretch it began in
    did = None
    if new:
        think, start = 0, t0
        for r in new:
            think += r["thought"] + (max(0, r["first"] - start) if r["opens"] else 0)
            start = r["last"]
        counted = all(r["tokens"] is not None for r in new)
        did = {"thinkSecs": round(think, 1), "writeSecs": round(new[-1]["last"] - t0 - think, 1),
               "thinkTokens": sum(r["thinking"] for r in new) if counted else None,
               "writeTokens": sum(r["tokens"] - r["thinking"] for r in new) if counted else None,
               "calls": new[-1]["calls"]}
    return {"text": cut_text(text), "chars": len(text), "notes": cut_text(notes), "did": did, "more": bool(replies) and not new}


def helper_metas(folder):
    out = {}
    for meta in sorted((folder / "subagents").glob("agent-*.meta.json")):
        try:
            md = json.loads(meta.read_text())
        except (OSError, ValueError):
            md = {}
        out[meta.name[len("agent-"):-len(".meta.json")]] = md
    return out


def timeline(sid, window, before=None):
    """Per agent its time segments in the window ending at `before` (default: now or the session's
    end), and the messages between agents. Every agent comes back with its lifetime, also when it
    did nothing in the window, so the page can lay out its columns the same way for every window.
    Segments that cross the window's edges come back whole."""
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
    edge = end  # where open segments end: the live end, whatever the window
    if before is not None:
        end = max(first, min(end, before))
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
    failed = {i for evs in logs.values() for ev in evs if ev[0] == "u" for i in ev[4]}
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
                                 "summary": c["msg"]["summary"][:200], "text": c["msg"]["text"][:30000], "failed": c["id"] in failed})
    messages.sort(key=lambda m: m["t"])
    messages = [m for m in messages if start <= m["t"] <= end]

    agents = []
    for aid, evs in logs.items():
        md = metas.get(aid, {})
        done = bool(md.get("finished"))
        segs = segments(evs, None if done else edge)
        segs = [x for x in segs if x[1] > start and x[0] <= end]
        busy = sum(min(b, end) - max(a, start) for a, b, k, *_ in segs if k != "idle")
        think = sum(min(b, end) - max(a, start) for a, b, k, *_ in segs if k == "thinking")
        calls = [x for x in segs if x[2] not in ("idle", "thinking")]
        longest = max(calls, key=lambda x: x[1] - x[0], default=None)
        recent = evs[-1][1] if evs else None
        status = "done" if done else ("working" if recent and now - recent < 120 else "idle")
        agents.append({
            "id": aid, "type": "lead" if aid == "lead" else (md.get("agentType") or "general-purpose"),
            "description": md.get("description", ""), "parent": None if aid == "lead" else parent.get(aid, "lead"),
            "first": evs[0][1] if evs else None, "last": recent, "status": status, "done": done,
            "busy": busy, "thinking": think,
            "longest": {"secs": longest[1] - longest[0], "title": longest[3], "kind": longest[2]} if longest else None,
            "segs": segs, "errs": [[ev[1], i] for ev in evs if ev[0] == "u" and start <= ev[1] <= end for i in (ev[4] if len(ev) > 4 else [])],
            "active": busy > 0 or any(m["from"] == aid or m["to"] == aid for m in messages),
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
    hidden = sum(1 for a in order if not a.pop("active", None))
    # The last thing that happened before the window, so the page can skip an empty stretch in one step.
    prev = max((ev[1] for evs in logs.values() for ev in evs if ev[1] < start), default=None)
    return {"start": start, "end": end, "now": now, "live": live, "window": window, "first": first,
            "edge": edge, "prev": prev, "agents": order, "messages": messages, "hidden": hidden}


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
    chain = project_chain(cwd)
    for d in chain:
        if (d / ".claude" / "team-kit").is_dir():
            return d / ".claude" / "team-kit"
    return chain[0] / ".claude" / "team-kit" if chain else None


def project_chain(cwd):
    """The folders a session's project files may be in, nearest first: from its folder up to the git root;
    outside git only its folder. Empty for the home folder."""
    if not cwd or Path(cwd) == HOME:
        return []
    chain, d = [], Path(cwd)
    for _ in range(64):
        if d == HOME:
            break
        chain.append(d)
        if (d / ".git").exists():
            return chain
        if d.parent == d:
            break
        d = d.parent
    return chain[:1]


def tweak_dirs(sid):
    out = {"personal": HOME / ".claude" / "team-kit"}
    proj = project_tweak_dir(session_cwd(sid))
    if proj and proj.resolve() != out["personal"].resolve():
        out["project"] = proj
    return out


def tweak_read(f):
    """One tweak file as it stands: None when there is none, else its text, a hash of its bytes, link (the
    file it stands for, when it is a link) and why: the reason it can't be changed safely from the page, or None."""
    if not os.path.exists(f):
        return None
    link = str(f.resolve()) if f.is_symlink() else None
    try:
        if not f.is_file():
            raise OSError(0, "not a plain file")
        with open(f, "rb") as fh:
            raw = fh.read(4 * TWEAK_MAX + 1)
        size = f.stat().st_size
    except OSError as err:
        return {"text": "", "size": 0, "hash": "unread", "link": link, "why": f"the file can't be read ({err.strerror})"}
    why, text = None, raw.decode("utf-8", "replace")
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError:
        why = "the file is not UTF-8 text, so saving it here would damage some letters. Save it as UTF-8 in your editor first"
    if len(raw) > 4 * TWEAK_MAX:
        why = f"the file is too big to change here (over {4 * TWEAK_MAX // 1024} KB)"
    elif not os.access(f, os.W_OK):
        why = "the file is read-only"
    return {"text": text, "size": size, "hash": digest(raw), "link": link, "why": why}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()[:16]


def tweaks_view(sid):
    names, scopes = tweak_names(), {}
    for scope, d in tweak_dirs(sid).items():
        files = {n: t for n in names if (t := tweak_read(d / f"{n}.md"))}
        scopes[scope] = {"dir": str(d), "exists": d.is_dir(), "files": files}
    return {"scopes": scopes, "names": names, "max": TWEAK_MAX, "cwd": session_cwd(sid)}


def put_file(f, data, old):
    """Writes f whole or not at all: a temporary file beside it, then a rename. old: it replaces the file that is
    there and keeps its owner, mode and access list; else no file may be there. Returns what went wrong, or None."""
    tmp = None
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        to = f.resolve()  # a link stays a link: the file it stands for gets the text
        fd, tmp = tempfile.mkstemp(prefix=f".{f.stem}.", suffix=".tmp", dir=to.parent)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        if old:
            was, new = to.stat(), os.stat(tmp)
            if (was.st_uid, was.st_gid) != (new.st_uid, new.st_gid):
                os.chown(tmp, was.st_uid, was.st_gid)
            shutil.copystat(to, tmp)
            os.utime(tmp)
        else:
            mask = os.umask(0); os.umask(mask)
            os.chmod(tmp, 0o666 & ~mask)  # a plain file, as an editor would make it (mkstemp makes it private)
            if os.path.lexists(to):
                raise FileExistsError(0, "a file of that name is there already")
        os.replace(tmp, to)
    except (OSError, RuntimeError) as err:  # RuntimeError: a link that leads to itself
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        return f"could not write: {getattr(err, 'strerror', None) or err}"
    return None


WRITE_LOCK = threading.Lock()


@contextlib.contextmanager
def writing():
    """One change at a time to the tweak and agent files, over all page servers of this person: from looking at the
    hash to the rename, so of several saves from the same version only the first is taken. Gives False when
    another one keeps it for too long. A computer that can't lock files has the lock inside this server only."""
    with WRITE_LOCK:
        fd, free = None, True
        try:
            import fcntl
            f = HOME / ".cache" / "team-kit" / "agents.lock"
            f.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(f, os.O_CREAT | os.O_RDWR | os.O_CLOEXEC, 0o600)
            end = time.monotonic() + 5
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() > end:
                        free = False
                        break
                    time.sleep(0.01)
        except (ImportError, OSError):
            pass
        try:
            yield free
        finally:
            if fd is not None:
                os.close(fd)


# What the page removes is kept here first, own agents and tweak files alike, until it is put back (then it goes to
# put-back/ inside). A name says when, which scope and which folder (a hash), so it only goes back where it was.
AGENT_BIN = HOME / ".claude" / "team-kit" / "deleted-agents"  # not in ~/.cache, which may be cleared
BACKUP = re.compile(r"(\d{8}-\d{6})(?:-(\d+))?-(personal|project)-([0-9a-f]{16})-([^/\\\0]+\.md)")


def backup_make(f, scope, raw):
    """Keeps a copy of f, about to be removed. Returns (its path, None) or (None, what went wrong)."""
    stem = f"{scope}-{digest(os.fsencode(f.parent))}-{f.name}"
    stamp, n = time.strftime("%Y%m%d-%H%M%S"), 0
    while os.path.lexists(kept := AGENT_BIN / f"{stamp}{f'-{n}' if n else ''}-{stem}"):
        n += 1
    err = put_file(kept, raw, False)
    if err:
        return None, f"not removed, because the backup failed: {err}"
    try:
        kept.chmod(f.stat().st_mode & 0o777)
    except OSError:
        pass
    return kept, None


def backup_find(ref, scope):
    """(the kept file, its name's parts) for what the page calls it, or (None, None)."""
    m = BACKUP.fullmatch((ref or "").rpartition("/")[2]) if isinstance(ref, str) else None
    return (AGENT_BIN / m[0], m) if m and m[3] == scope and ref == home_short(AGENT_BIN / m[0]) else (None, None)


def backup_used(kept):
    try:
        (AGENT_BIN / "put-back").mkdir(exist_ok=True)
        kept.rename(AGENT_BIN / "put-back" / kept.name)
    except OSError:
        pass  # it is offered once more


def removed_view(sid):
    """The last thing removed per agent and scope that this session can put back, newest first."""
    places = {(s, digest(os.fsencode(d))): ("tweak", d) for s, d in tweak_dirs(sid).items()}
    places.update({(s, digest(os.fsencode(d))): ("own", d) for s, ds in agent_scopes(sid).items() for d in ds})
    out, seen, names = [], set(), tweak_names()
    own = {s: agent_files(sid, s) for s in agent_scopes(sid)}
    found = [m for f in AGENT_BIN.glob("*.md") if (m := BACKUP.fullmatch(f.name))]
    for m in sorted(found, key=lambda m: (m[1], int(m[2] or 0)), reverse=True):
        kind, d = places.get((m[3], m[4]), (None, None))
        if not kind or (m[4], m[5]) in seen:
            continue
        seen.add((m[4], m[5]))
        kept, name = AGENT_BIN / m[0], m[5][:-3]
        try:
            if kind == "own":
                a = agent_file(kept, "backup")
                if not a:
                    continue
                name = a["name"]
                if name in own[m[3]]:
                    continue  # there is an agent of that name again
            elif name not in names:
                continue
            raw = kept.read_bytes()
            if os.path.exists(d / m[5]) and (d / m[5]).read_bytes() == raw:
                continue  # it is there again
            at = time.mktime(time.strptime(m[1], "%Y%m%d-%H%M%S"))
        except (OSError, ValueError, OverflowError):
            continue
        out.append({"kind": kind, "scope": m[3], "name": name, "backup": home_short(kept), "text": raw.decode("utf-8", "replace"), "at": at})
    return out


def tweak_write(sid, body):
    """One change: write or delete <name>.md in one scope's folder. backup: keep the text that is there now first.
    restored: this text puts that backup back. The caller holds writing()."""
    scope, name = body.get("scope"), body.get("name")
    dirs = tweak_dirs(sid)
    if scope not in dirs:
        return {"ok": False, "error": "unknown scope" if scope != "project" else "this session has no project folder (it runs in the home folder)"}
    if name not in tweak_names():
        return {"ok": False, "error": "unknown name: use lead or a team-kit role"}
    return tweak_change(dirs[scope], scope, name, body)


def tweak_change(d, scope, name, body):
    """tweak_write for one folder and a name that was checked."""
    action = body.get("action")
    f = d / f"{name}.md"
    old = tweak_read(f)
    # The page must say which version it saw (base: the file's hash; "" or null when there was
    # no file). A file changed since then, or a write that names no version over an existing
    # file, is refused: nothing is overwritten unseen.
    base = body.get("base") or ""
    if base != (old["hash"] if old else ""):
        return {"ok": False, "error": "the file changed since the page read it; reload and try again", "conflict": True, "current": tweak_view(f)}
    if old and old["why"]:
        return {"ok": False, "error": old["why"]}
    if action not in ("write", "delete"):
        return {"ok": False, "error": "unknown action"}

    def keep():
        kept, err = backup_make(f, scope, old["text"].encode("utf-8")) if old and body.get("backup") else (None, None)
        return {"backup": home_short(kept)} if kept else {}, err
    if action == "delete":
        more, err = keep()
        if err:
            return {"ok": False, "error": err}
        try:
            if old:
                f.unlink()
        except OSError as e:
            return {"ok": False, "error": f"could not delete: {e.strerror}"}
        return {"ok": True, "path": str(f), "deleted": True, **more}
    kept = None
    if body.get("restored") is not None:
        kept, m = backup_find(body["restored"], scope)
        if not kept or m[4] != digest(os.fsencode(d)) or m[5] != f.name or not kept.is_file():
            return {"ok": False, "error": "the backup is gone, or is not of this file"}
    text = body.get("text")
    if not isinstance(text, str):
        return {"ok": False, "error": "text must be a string"}
    try:
        data = text.encode("utf-8")
    except UnicodeEncodeError:
        return {"ok": False, "error": "the text holds half an emoji, which can't be stored: take it out and save again"}
    # A file made by hand may be longer than the page saves: what could be removed can be put back.
    if len(data) > TWEAK_MAX + (kept.stat().st_size if kept else 0):
        return {"ok": False, "error": f"too big: {len(data)} bytes, the most is {TWEAK_MAX} (20 KB)"}
    more, err = keep()
    err = err or put_file(f, data, bool(old))
    if err:
        return {"ok": False, "error": err}
    if kept:
        try:
            if not old:
                f.chmod(kept.stat().st_mode & 0o777)
        except OSError:
            pass
        backup_used(kept)
    return {"ok": True, "path": str(f), "size": len(data), "hash": digest(data), **more}


# ---- Agent types: the lead, the plugin's roles, and the person's own agent files (README, "Agent types") ----
# tweak_apply and agent_effective build what hooks/register.ts builds (parseTweak, readTweaks, splitTweaks and
# its two hooks); tools/test-agents.py runs both on the same files and fails on any difference.

AGENT_MAX = 64 * 1024  # the most of an own agent file that is shown or written
JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def file_cut(f, label):
    """(the text of a file as the hook reads it, at most TWEAK_MAX of it; a note when it was cut)"""
    try:
        if not f.is_file():
            return "", []
        size = f.stat().st_size
        with open(f, "rb") as fh:
            raw = fh.read(TWEAK_MAX).decode("utf-8", "replace")
    except OSError:
        return "", []
    if size <= TWEAK_MAX:
        return raw.strip(JS_SPACE), []
    raw = re.sub("\ufffd\\Z", "", raw[:max(raw.rfind("\n"), 0) or len(raw)])
    return raw.strip(JS_SPACE), [f"{label} is {int(size / 1024 + 0.5)} KB; team-kit read only its first {TWEAK_MAX // 1024} KB and cut the rest."]


def tweak_apply(f, label):
    """One tweak file as the hook takes it: {label, text, replace, notes}, or None when missing or empty."""
    text, cut = file_cut(f, label)
    replace, notes = False, []
    fm = re.match(r"---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(\r?\n|\Z)", text, re.S)
    if fm:
        head = re.sub("\r\n?|\u2028|\u2029", "\n", fm[1])
        m = re.search(f"^[{JS_SPACE}]*mode[{JS_SPACE}]*:[{JS_SPACE}]*(.*?)[{JS_SPACE}]*$", head, re.I | re.M)
        mode = re.sub(r"""^["']|["']\Z""", "", m[1] if m else "").strip(JS_SPACE).lower()
        if mode == "replace":
            replace = True
        elif mode and mode not in ("add", "addition", "append"):
            notes.append(f'{label}: "mode: {m[1]}" was not understood (use "replace", or leave mode out to add); it was added as an addition.')
        text = text[fm.end():]
    text = text.strip(JS_SPACE)
    if not text:
        return None
    return {"label": label, "text": text, "replace": replace, "notes": notes + cut}


def tweak_view(f):
    """tweak_read plus what the hook makes of it: mode (add or replace) and body (without the frontmatter)."""
    t, got = tweak_read(f), tweak_apply(f, "")
    return t and {**t, "mode": "replace" if got and got["replace"] else "add", "body": got["text"] if got else ""}


def agent_effective(role, original, dirs, project=None, team=None):
    """What the lead, or a new helper of a team-kit role, gets: its instructions and what the tweak files make of
    them. A role's own instructions always stay (a hook can't take them away); a replacement comes after them,
    in the task, and says that it goes first. project: its goal and instructions come after its changes; the lead
    also gets who is added or left out (team). A folder's own files (the hook puts them last) are not in dirs then."""
    base, adds, notes = None, [], []
    for scope, d in dirs.items():
        label = "personal, ~/.claude/team-kit" if scope == "personal" else f"project {project['name']}, {home_short(d)}" if scope == "team" else f"this project, {d}"
        t = tweak_apply(d / f"{role}.md", f"{label}/{role}.md")
        if t:
            notes += t["notes"]
            if t["replace"]:
                base, adds = t, []
            else:
                adds.append(t)
        if scope != "team" and role in ("lead", "challenger") and (d / "explorer.md").exists():
            notes.append(f"{label}/explorer.md is not read: the Explorer role was renamed to Challenger. Rename the file to challenger.md.")
    added, block = "\n\n".join(f"### From {t['label']}\n\n{t['text']}" for t in adds), ""
    if project:
        block, more = project_block(project, team)
        notes += more
        block = f"\n\n{block}"
    noted = "\n\n## Notes from team-kit about these files\n\nTell the person, they may not know:\n" + "\n".join(f"- {n}" for n in notes) if notes else ""
    if role == "lead":
        own_text = base and base["text"].replace("{{root}}", str(HERE))
        text = f"{own_text}\n\n(These lead instructions come from {base['label']}, which replaces team-kit's own.)" if base else original
        if adds:
            text += f"\n\n## Additions from this team\n\nStanding instructions this team added to the lead's own, from their tweak files.\n\n{added}"
        return text + block + noted
    if not (base or adds or notes or block):
        return original
    text = (original + "\n\n---\n\n# Standing instructions from this team\n\n"
            f"These are not part of the task above. They are this team's standing instructions for the {role} role, "
            "added by team-kit from the team's own files.")
    if base:
        text += (" The first set replaces your role's built-in instructions: where they differ, these take precedence.\n\n"
                 f"## Your role's instructions (from {base['label']})\n\n{base['text']}")
    elif adds or block:
        text += " They add to your role's built-in instructions."
    if adds:
        text += f"\n\n## Additions from this team\n\n{added}"
    return text + block + noted


def agent_split(text):
    """An agent file's parts: (head, body, fields). head: everything up to and with the closing ---; body: the
    rest; fields: {key: (value, first line, line after)}, with the lines counted in head. None: no frontmatter."""
    m = re.match("\ufeff?---[ \\t]*\\r?\\n(?:.*?\\n)??---[ \\t]*(?:\\r?\\n|\\Z)", text, re.S)
    if not m:
        return None
    lines, fields, key = m[0].split("\n"), {}, None
    end = next(i for i in range(len(lines) - 1, 0, -1) if lines[i].startswith("---"))
    for i in range(1, end):
        k = re.match(r"([A-Za-z_][\w-]*)[ \t]*:(?=\s|\Z)", lines[i])
        if k:
            key = k[1]
            fields[key] = (lines[i][k.end():].strip(), i, i + 1)
        elif key and re.match(r"[ \t]+\S|-[ \t]", lines[i]):  # more of the same value: a list, or a folded text
            v, a, _ = fields[key]
            fields[key] = (v + "\n" + lines[i].strip(), a, i + 1)
        elif lines[i].strip():
            key = None
    return m[0], text[m.end():], {k: (agent_value(v), a, b) for k, (v, a, b) in fields.items()}


def agent_value(v):
    """The plain text of one simple YAML value: quoted, folded, or a list (joined with commas)."""
    first, *more = v.split("\n")
    if re.fullmatch(r"[|>][-+\d]*", first):
        return ("\n" if first[0] == "|" else " ").join(more).strip()
    if not first and more and all(x.startswith("-") for x in more):
        return ", ".join(agent_value(x[1:].strip()) for x in more)
    one = " ".join([first, *more]).strip()
    one = re.sub(r"""\A("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s+#.*""", r"\1", one)  # a comment after a quoted text
    if one[:1] == "[" and one[-1:] == "]":
        return ", ".join(agent_value(x.strip()) for x in one[1:-1].split(",") if x.strip())
    if len(one) > 1 and one[0] == one[-1] == '"':
        try:
            return str(json.loads(one))
        except ValueError:
            return one[1:-1]
    if len(one) > 1 and one[0] == one[-1] == "'":
        return one[1:-1].replace("''", "'")
    return re.split(r"\s#", one, maxsplit=1)[0].strip()


def agent_scopes(sid):
    """Where own agent files are, nearest folder first: {scope: [folders]}. New ones go in the nearest that is there."""
    out = {"personal": [HOME / ".claude" / "agents"]}
    chain = [d / ".claude" / "agents" for d in project_chain(session_cwd(sid))]
    if chain:
        out["project"] = [d for d in chain if d.is_dir()] or chain[:1]
    return out


def agent_outside(d, scope):
    """Why a project's agents folder is not used: it leads out of the project (a link in a copied project)."""
    if scope == "project" and not d.resolve().is_relative_to(d.parent.parent.resolve()):
        return "the project's agents folder is a link to a place outside the project"
    return None


def agent_file(f, scope):
    """One own agent file, or None when it is not an agent (no name in its frontmatter)."""
    try:
        link = f.is_symlink()
        if agent_outside(f.parent, scope) or (scope == "project" and link and not f.resolve().is_relative_to(f.parent.resolve())):
            return None
        if not f.is_file():
            return None
        with open(f, "rb") as fh:
            raw = fh.read(AGENT_MAX + 1)
    except (OSError, RuntimeError):
        return None
    text, why = raw.decode("utf-8", "replace"), None
    if link:
        why = "the file is a link; change the file it stands for"
    elif len(raw) > AGENT_MAX:
        why = f"the file is too big to change here (over {AGENT_MAX // 1024} KB)"
    elif raw.decode("utf-8", "ignore").encode() != raw:
        why = "the file is not UTF-8 text, so saving it here would damage some letters"
    elif not os.access(f, os.W_OK):
        why = "the file is read-only"
    parts = agent_split(text)
    if not parts or not parts[2].get("name", ("",))[0]:
        return None
    return {"file": f, "raw": raw, "parts": parts, "why": why, "name": parts[2]["name"][0]}


def agent_files(sid, scope):
    """The own agents of one scope: {name: agent_file}. Two of one name: the nearest folder's, first by file name."""
    return agent_files_in(agent_scopes(sid).get(scope, []), scope)


def agent_files_in(dirs, scope):
    out = {}
    for d in dirs:
        for f in sorted(d.glob("*.md")):
            a = agent_file(f, scope)
            if a:
                out.setdefault(a["name"], a)
    return out


def home_short(p):
    p, home = str(p), str(HOME)
    return "~" + p[len(home):] if p == home or p.startswith(home + os.sep) else p


def agent_view(a, source):
    """An own or a plugin agent file as the page gets it."""
    get = lambda k: a["parts"][2].get(k, ("",))[0]
    body = a["parts"][1].strip()
    return {"type": a["name"], "name": a["name"], "source": source, "description": get("description"), "model": get("model"),
            "tools": get("tools"), "original": body, "effective": body, "tweaks": {"personal": None, "project": None},
            "editable": not a["why"], "why": a["why"], "hash": digest(a["raw"]), "path": home_short(a["file"])}


AGENT_OURS = "team-kit's own file, which an update replaces; add to it or override it instead"


def lead_view():
    raw = (HERE / "lead.md").read_bytes()
    return {"type": "lead", "name": "lead", "source": "lead", "description": "The main conversation with you", "model": "", "tools": "", "editable": False, "why": AGENT_OURS,
            "original": raw.decode("utf-8", "replace").replace("{{root}}", str(HERE)), "hash": digest(raw), "path": home_short(HERE / "lead.md")}


def agents_view(sid):
    dirs, agents = tweak_dirs(sid), []
    try:
        agents.append(lead_view())
    except OSError:
        pass
    for f in sorted((HERE / "agents").glob("*.md")):
        a = agent_file(f, "plugin")
        if a:
            agents.append({**agent_view(a, "plugin"), "type": f"team-kit:{a['name']}"})
    for a in agents:
        a.update(editable=False, why=AGENT_OURS, effective=agent_effective(a["name"], a["original"], dirs), tweaks={"personal": None, "project": None})
        for scope, d in dirs.items():
            a["tweaks"][scope] = tweak_view(d / f"{a['name']}.md")
    scopes = {}
    for scope, ds in agent_scopes(sid).items():
        scopes[scope] = {"dir": home_short(dirs[scope]) if scope in dirs else None, "agentsDir": home_short(ds[0]), "why": agent_outside(ds[0], scope)}
        agents += [agent_view(a, scope) for _, a in sorted(agent_files(sid, scope).items())]
    return {"agents": agents, "scopes": scopes, "max": AGENT_MAX, "tweakMax": TWEAK_MAX, "root": str(HERE), "removed": removed_view(sid)}


def yaml_text(v):
    """One line of YAML that reads back as this text."""
    plain = re.fullmatch(r"[^\W\d_][\w .,;()/*+-]*", v) and v.lower() not in ("true", "false", "null", "yes", "no", "on", "off", "y", "n")
    return v if plain else json.dumps(v, ensure_ascii=False)


def agent_compose(old, fields, text):
    """The file with these fields and this text. old: agent_split of the file now, or None. Every line of the
    frontmatter that does not change stays as it is, byte for byte; an empty value takes its field out."""
    head, body, have = old or ("---\n---\n", "\n", {})
    lines = head.split("\n")
    cr = "\r" if lines[0].endswith("\r") else ""
    end = next(i for i in range(len(lines) - 1, 0, -1) if lines[i].startswith("---"))
    changed = {k: [f"{k}: {yaml_text(v)}{cr}"] if v else [] for k, v in fields.items() if v != have.get(k, ("",))[0]}
    lines[end:end] = [x for k, new in changed.items() if k not in have for x in new]
    for k in sorted(changed.keys() & have.keys(), key=lambda k: -have[k][1]):  # from below: the places above stay right
        lines[have[k][1]:have[k][2]] = changed[k]
    head = "\n".join(lines)
    if text is not None and text != body.strip():
        body = body[:len(body) - len(body.lstrip())] + text.replace("\n", cr + "\n") + cr + "\n"
        if not head.endswith("\n"):  # the file ended at its closing ---
            head += cr + "\n"
    return head + body


def agent_write(sid, body):
    """One change to an own agent file: create, save, delete, or restore a deleted one. The page names a scope and an
    agent; the file is looked up here, never taken from the page. The caller holds writing()."""
    scope = body.get("scope")
    dirs = agent_scopes(sid).get(scope) if isinstance(scope, str) else None
    if not dirs:
        return {"ok": False, "error": "this session has no project folder (it runs in the home folder)" if scope == "project" else "unknown scope"}
    return agent_change(dirs, scope, body)


def agent_change(dirs, scope, body):
    """agent_write for the agent files in these folders; a new one goes in the first."""
    no = lambda why, **more: {"ok": False, "error": why, **more}
    name, action = body.get("name"), body.get("action")
    if action not in ("create", "save", "delete", "restore"):
        return no("unknown action")
    if not isinstance(name, str) or not name:
        return no("the agent needs a name")
    if any(v is not None and not isinstance(v, str) for v in (body.get(k) for k in ("description", "model", "tools", "text", "hash", "backup"))):
        return no("every field must be text")
    fields = {k: body[k].strip() for k in ("description", "model", "tools") if body.get(k) is not None}
    text = body["text"].replace("\r\n", "\n").replace("\r", "\n").strip() if body.get("text") is not None else None
    if re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "".join(fields.values())) or re.search(r"\n", fields.get("model", "") + fields.get("tools", "")):
        return no("the description, model or tools hold a character that can't be stored")
    old = agent_files_in(dirs, scope).get(name)
    now = lambda: agent_view(old, scope) if old else None
    if action in ("create", "restore"):
        if old:
            return no("there is already an agent of that name", conflict=True, current=now())
        f, data, mode = dirs[0] / f"{name}.md", None, None
        if action == "restore":
            kept, m = backup_find(body.get("backup"), scope)
            d = next((d for d in dirs if m and digest(os.fsencode(d)) == m[4]), None)
            if not m:
                return no("that is not a backup of this agent")
            if not d:
                return no("that agent was deleted from another folder; the file is still at " + home_short(kept))
            a = agent_file(kept, "backup")
            if not a or a["why"] or a["name"] != name:
                return no("the backup is gone, or is not of this agent")
            f, data, mode = d / m[5], a["raw"], kept.stat().st_mode & 0o777
        elif not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", name):
            return no("a name has only lowercase letters, digits and hyphens, at most 40, and starts with a letter or digit")
        elif name in tweak_names():
            return no("that is the name of one of team-kit's own agents; add to it or override it instead")
        elif not fields.get("description") or not text:
            return no("an agent needs a description (it tells Claude when to use it) and instructions")
        if agent_outside(f.parent, scope):
            return no(agent_outside(f.parent, scope))
        if os.path.lexists(f):
            return no("there is already a file of that name", conflict=True, current=None)
    else:
        if not old or (body.get("hash") or "") != digest(old["raw"]):
            return no("the file changed since the page read it; reload and try again" if old else "that agent is not there any more",
                      conflict=True, current=now())
        if old["why"]:
            return no(old["why"])
        f, data, mode = old["file"], None, None
    if action == "delete":
        kept, err = backup_make(f, scope, old["raw"])
        if err:
            return no(err)
        try:
            f.unlink()
        except OSError as e:
            return no(f"could not delete: {e.strerror}")
        return {"ok": True, "deleted": True, "path": home_short(f), "backup": home_short(kept)}
    if data is None:
        if old and (fields.get("description") == "" or text == ""):
            return no("an agent needs a description and instructions")
        if action == "create":
            fields = {"name": name, **fields}
        try:
            data = agent_compose(old and old["parts"], fields, text).encode("utf-8")
        except UnicodeEncodeError:
            return no("the text holds half an emoji, which can't be stored: take it out and save again")
        if len(data) > AGENT_MAX:
            return no(f"too big: {len(data)} bytes, the most is {AGENT_MAX} ({AGENT_MAX // 1024} KB)")
        made = agent_split(data.decode())
        if not made or any(made[2].get(k, ("",))[0] != v for k, v in {"name": name, **fields}.items()):
            return no("this frontmatter can't be changed safely here; edit the file itself")
    err = put_file(f, data, bool(old)) if not old or data != old["raw"] else None
    if err:
        return no(err)
    if mode is not None:
        f.chmod(mode)
    if action == "restore":
        backup_used(kept)
    return {"ok": True, "path": home_short(f), "hash": digest(data)}


# ---- Projects: a goal, own instructions, a team and places (README, "Projects") ----
# Personal, never in a project's own folder: ~/.claude/team-kit/projects/<id>/ holds project.json, instructions.md,
# lead.md and <role>.md (changes for this project, in the format of the tweak files) and agents/<name>.md (members
# added here). The template is what the Agents view shows. project_read, project_match and project_block give what
# hooks/register.ts gives (readProject, findProject, projectBlock); tools/test-projects.py compares the two.

PROJECTS_DIR = HOME / ".claude" / "team-kit" / "projects"
PROJECT_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
PROJECT_FORMAT = 1
PROJECT_MAX = 256 * 1024  # the most of a project.json that is read
MEMBER_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
OWN_FILES = ("lead", "instructions")  # these names in a project's folder are not an agent's


def project_dirs():
    """{id: folder}. Only plain names, and nothing that leads out of the projects folder."""
    try:
        names = sorted(n for n in os.listdir(PROJECTS_DIR) if PROJECT_ID.fullmatch(n))
        return {n: PROJECTS_DIR / n for n in names if (PROJECTS_DIR / n).is_dir() and os.path.realpath(PROJECTS_DIR / n) == os.path.join(os.path.realpath(PROJECTS_DIR), n)}
    except OSError:
        return {}


def project_json(raw):
    """A project.json's fields, checked: what is not as it should be raises ValueError, so nothing is guessed."""
    def never(x):
        raise ValueError(x)
    if len(raw) > PROJECT_MAX:
        raise ValueError("too big")
    try:
        d = json.loads(raw.decode("utf-8").removeprefix("\ufeff"), parse_constant=never)
    except RecursionError:
        raise ValueError("nested too deep")
    text = lambda v: isinstance(v, str)
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    if not isinstance(d, dict) or not text(d.get("name")) or not d["name"].strip(JS_SPACE) or not text(d.get("goal", "")):
        raise ValueError("no name, or a goal that is not text")
    if not num(d.get("format", 1)) or d.get("format", 1) > PROJECT_FORMAT:
        raise ValueError("made by a newer version of team-kit")
    places, out = d.get("places", []), d.get("left_out", [])
    if not isinstance(places, list) or not all(isinstance(p, dict) and text(p.get("machine")) and text(p.get("path")) for p in places):
        raise ValueError("places")
    if not isinstance(out, list) or not all(map(text, out)):
        raise ValueError("left_out")
    if not num(d.get("order", 0)):
        raise ValueError("order")
    return d


def project_read(pid, d):
    """A project as its files say. broken: why its project.json can't be used (then only its texts are known)."""
    p = {"id": pid, "dir": d, "name": pid, "goal": "", "places": [], "left_out": [], "order": 0, "raw": b"", "json": {}, "broken": None}
    try:
        with open(d / "project.json", "rb") as fh:
            p["raw"] = fh.read(PROJECT_MAX + 1)
        j = p["json"] = project_json(p["raw"])
        p.update(name=j["name"].strip(JS_SPACE), goal=j.get("goal", "").strip(JS_SPACE), places=j.get("places", []), left_out=list(dict.fromkeys(j.get("left_out", []))), order=j.get("order", 0))
    except FileNotFoundError:
        p["broken"] = "Its project.json is missing, so this project is not used."
    except OSError as e:
        p["broken"] = f"Its project.json can't be read ({e.strerror}), so this project is not used."
    except ValueError as e:
        p["broken"] = "It was made by a newer version of team-kit, so this one doesn't use it." if "newer" in str(e) else "Its project.json is damaged, so this project is not used."
    p["instructions"] = tweak_read(d / "instructions.md")
    return p


def projects_read():
    return sorted((project_read(i, d) for i, d in project_dirs().items()), key=lambda p: (p["order"], p["id"]))


def project_hash(p):
    """Of what a save changes: name, goal, places and instructions. Leaving someone out is not a change of those."""
    if p["broken"]:
        return digest(p["raw"])
    return digest(json.dumps([p["name"], p["goal"], [[x["machine"], x["path"]] for x in p["places"]], (p["instructions"] or {}).get("hash", "")]).encode())


def place_real(path):
    """Where a place on this computer really is, or None when it is no whole path."""
    if path == "~" or path.startswith("~/"):
        path = str(HOME) + path[1:]
    return os.path.realpath(re.sub(r"\A/+", "/", path)) if os.path.isabs(path) else None


def project_match(cwd):
    """The project whose place on this computer holds this folder: the longest one; of two the same, the first by id."""
    best, most = None, -1
    if not cwd:
        return None
    here = os.path.realpath(cwd)
    for p in sorted(projects_read(), key=lambda p: p["id"]):
        for x in p["places"]:
            at = place_real(x["path"]) if x["machine"] == "local" else None
            if at and (here == at or here.startswith(at.rstrip(os.sep) + os.sep)) and len(at) > most:
                best, most = p, len(at)
    return best


def template_members():
    """{name: agent_view} of the plugin's roles, in their usual order, then the person's own agents for everything."""
    order, out = list(ROLE_ICONS), {}
    for f in sorted((HERE / "agents").glob("*.md"), key=lambda f: (order.index(f.stem) if f.stem in order else len(order), f.stem)):
        a = agent_file(f, "plugin")
        if a:
            out[a["name"]] = {**agent_view(a, "plugin"), "type": f"team-kit:{a['name']}", "editable": False, "why": AGENT_OURS}
    ours = {n.lower() for n in out} | {"lead"}
    for n, a in sorted(agent_files_in([HOME / ".claude" / "agents"], "personal").items()):
        if n.lower() not in ours:  # of two with one name only team-kit's can be told apart in a project
            out[n] = agent_view(a, "personal")
    return out


def member_locked(name, m):
    if m["source"] == "personal" and (name.lower() in OWN_FILES or not MEMBER_NAME.fullmatch(name)):
        return "This agent's name can't be used as a file name, so a project can't change it. Rename the agent first."
    return None


def project_added(p, template):
    """(the members added in this project {name: agent_file}, those that can't be used: the template has the name, or
    the file is too big)"""
    have, taken = agent_files_in([p["dir"] / "agents"], "project"), {n.lower() for n in template} | {"lead"}
    good = lambda n: n.lower() not in taken and MEMBER_NAME.fullmatch(n) and len(have[n]["raw"]) <= AGENT_MAX
    return {n: a for n, a in sorted(have.items()) if good(n)}, {n: a for n, a in sorted(have.items()) if not good(n)}


def one_line(s):
    return re.sub(f"[{JS_SPACE}]+", " ", s).strip(JS_SPACE)


def project_block(p, team=None):
    """The part about the project in what the lead (with team: its team's changes) and each member gets."""
    text, notes = file_cut(p["dir"] / "instructions.md", f"the instructions of project {p['name']}")
    out = f"## This project: {one_line(p['name'])}\n\nThe person set this project up; it holds for the folder this session works in. It is kept in {home_short(p['dir'])}."
    if p["goal"]:
        out += f"\n\nGoal: {p['goal']}"
    if text:
        out += f"\n\n### Instructions for this project\n\n{text}"
    if team and (team["added"] or team["left_out"]):
        out += "\n\n### The team in this project\n"
        out += "".join(f"\n- Added for this project: `team-kit:{n}`: {one_line(d)}" for n, d in team["added"])
        if team["left_out"]:
            out += "\n- Left out of this project: " + ", ".join(f"`{t}`" for t in team["left_out"]) + ". These can't be started here; the person can switch one on again on the Agents page."
    return out, notes


def project_team(p, template, added):
    return {"added": [(n, agent_view(a, "added")["description"]) for n, a in added.items()], "left_out": [template[n]["type"] for n in p["left_out"] if n in template]}


def project_view(p, template, lead, texts=True):
    """A project as the page gets it: every member with the template's text (original) and what it gets here (effective).
    Without texts those two are left out: for a list of 20 projects they are 3 MB, and the page shows one at a time."""
    d, home = p["dir"], {"personal": HOME / ".claude" / "team-kit"}
    added, clash = project_added(p, template)
    team, notes = project_team(p, template, added), []

    def member(name, a, kind):
        can = kind != "added" and not member_locked(name, a)  # an added one's file is its own: nothing to change beside it
        change = tweak_view(d / f"{name}.md") if can else None
        state = "added" if kind == "added" else "left_out" if name in p["left_out"] and kind != "lead" else "changed" if change and change["body"] else "template"
        out = {**{k: v for k, v in a.items() if k not in ("tweaks", "original", "effective")}, "state": state, "change": change, "locked": member_locked(name, a) if kind == "own" else None}
        if not texts:
            return out
        base = agent_effective(name, a["original"], home) if kind in ("lead", "role") else a["original"]
        dirs = {**(home if kind != "own" else {}), **({"team": d} if can else {})}
        return {**out, "original": base, "effective": base if p["broken"] else agent_effective(name, a["original"], dirs, p, team if kind == "lead" else None)}
    members = [member(n, a, "role" if a["source"] == "plugin" else "own") for n, a in template.items()]
    members += [member(n, {**agent_view(a, "added"), "type": f"team-kit:{n}"}, "added") for n, a in added.items()]
    places = []
    for x in p["places"]:
        at, own = place_real(x["path"]) if x["machine"] == "local" else None, []
        folder = project_tweak_dir(at) if at else None
        if folder:
            own = [n for n in tweak_names() if (t := tweak_apply(folder / f"{n}.md", "")) and t["text"]]
        if own:
            notes.append(f"{x['path']} has changes of its own in {home_short(folder)} ({', '.join(own)}). They still work there, after this project's.")
        gone = x["machine"] == "local" and not (at and os.path.isdir(at))
        if gone:
            notes.append(f"There is no folder {x['path']} on this computer.")
        places.append({"machine": x["machine"], "path": x["path"], "missing": gone, "own": own})
    # The page shows these with their text, so they are not in notes too.
    orphans = [{"kind": "change", "name": f.stem, "why": "the template has no such member any more", "change": t} for f in sorted(d.glob("*.md")) if f.stem not in OWN_FILES and f.stem not in template and MEMBER_NAME.fullmatch(f.stem) and (t := tweak_view(f))]
    same = {n.lower() for n in template} | {"lead"}
    orphans += [{"kind": "added", "name": n, "why": "the template has a member of this name now, which is the one in use" if n.lower() in same else "its name can't be used, or its file is too big", "entry": {**agent_view(a, "added"), "state": "added"}} for n, a in clash.items()]
    return {"id": p["id"], "name": p["name"], "goal": p["goal"], "places": places, "instructions": (p["instructions"] or {}).get("text", ""), "hash": project_hash(p), "order": p["order"],
            "effect": "place" if any(x["machine"] == "local" for x in places) else "later", "broken": p["broken"], "notes": ([p["broken"]] if p["broken"] else []) + notes, "dir": home_short(d),
            "lead": member("lead", lead, "lead"), "members": members, "orphans": orphans}


def project_member_view(pid, name):
    """One member of a project (or its lead) with its texts: what the page asks for when it opens one."""
    d = project_dirs().get(pid)
    p = d and project_view(project_read(pid, d), template_members(), lead_view())
    m = next((m for m in [p["lead"], *p["members"]] if m["name"] == name), None) if p else None
    return {"ok": True, "member": m} if m else {"ok": False, "error": "that agent is not there any more" if p else "that project is not there any more"}


def projects_view(sid, texts=True):
    template, lead, here = template_members(), lead_view(), project_match(session_cwd(sid))
    projects = projects_read()
    machines = ["local"] + [s["name"] for s in res_sources(session_cwd(sid))[0] if s["kind"] == "machine" and s.get("ssh") and s["name"] != "local"]
    return {"ok": True, "current": here and here["id"], "partner": {"later": True}, "machines": machines, "max": AGENT_MAX, "tweakMax": TWEAK_MAX, "dir": home_short(PROJECTS_DIR),
            "projects": [project_view(p, template, lead, texts) for p in projects], "removed": projects_removed(projects)}


def projects_removed(projects):
    """What was removed from the projects and can be put back, newest first: a project, a change, an added member."""
    whole = digest(os.fsencode(PROJECTS_DIR))
    places = {digest(os.fsencode(p["dir"])): ("change", p) for p in projects}
    places.update({digest(os.fsencode(p["dir"] / "agents")): ("member", p) for p in projects})
    out, seen, ids = [], set(), {p["id"] for p in projects}
    try:
        names = os.listdir(AGENT_BIN)
    except OSError:
        return []
    found = [m for n in names if (m := BACKUP.fullmatch(n) or PROJECT_BACKUP.fullmatch(n)) and m[3] == "project"]
    for m in sorted(found, key=lambda m: (m[1], int(m[2] or 0)), reverse=True):
        kept, key = AGENT_BIN / m[0], (m[4], m[5])
        kind, p = ("project", None) if m[4] == whole and not m[5].endswith(".md") else places.get(m[4], (None, None))
        if not kind or key in seen:
            continue
        seen.add(key)
        try:
            at = time.mktime(time.strptime(m[1], "%Y%m%d-%H%M%S"))
            if kind == "project":
                if m[5] in ids or not kept.is_dir():
                    continue
                was = project_read(m[5], kept)
                pid, title, name, text = m[5], was["name"], was["name"], (was["instructions"] or {}).get("text", "")
            else:
                pid, title, name, text = p["id"], p["name"], m[5][:-3], kept.read_bytes().decode("utf-8", "replace")
                if os.path.lexists(p["dir"] / ("agents" if kind == "member" else "") / m[5]):
                    continue  # there is something in its place again
        except (OSError, ValueError, OverflowError):
            continue
        out.append({"kind": kind, "project": pid, "projectName": title, "name": name, "backup": home_short(kept), "text": text, "at": at})
    return out


PROJECT_BACKUP = re.compile(r"(\d{8}-\d{6})(?:-(\d+))?-(project)-([0-9a-f]{16})-([a-z0-9][a-z0-9-]{0,39})")
MACHINE = re.compile(r"[^\W_][\w .@:-]{0,79}")  # a name to show and to look up; no letter a shell would act on


def project_clean(body):
    """(the fields of a create or save that were given, checked; what is wrong with them: (sentence, field) or None)"""
    out = {}
    for k, most in (("name", 80), ("goal", 2000), ("instructions", None)):
        v = body.get(k)
        if v is None:
            continue
        if not isinstance(v, str):
            return out, (f"the {k} must be text", k)
        v = v.replace("\r\n", "\n").replace("\r", "\n").strip(JS_SPACE)
        try:
            v.encode("utf-8")
        except UnicodeEncodeError:
            return out, (f"the {k} hold{'s' if k != 'instructions' else ''} half an emoji, which can't be stored: take it out and save again", k)
        if re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", v) or k == "name" and re.search("[\n\t\u2028\u2029]", v):
            return out, (f"the {k} hold{'s' if k != 'instructions' else ''} a character that can't be stored", k)
        if most and len(v) > most:
            return out, (f"the {k} is too long: at most {most} letters", k)
        out[k] = v
    if out.get("name") == "":
        return out, ("a project needs a name", "name")
    if body.get("places") is not None:
        ps, places = body["places"], []
        if not isinstance(ps, list) or len(ps) > 50:
            return out, ("the places must be a list of at most 50", "places")
        for p in ps:
            m, at = (p.get("machine"), p.get("path")) if isinstance(p, dict) else (None, None)
            if not isinstance(m, str) or not isinstance(at, str):
                return out, ("a place needs a machine and a folder", "places")
            m, at = m.strip(), at.strip()
            if not MACHINE.fullmatch(m):
                return out, (f"{m[:80]!r} can't be the name of a machine", "places")
            if not re.match(r"/|~(/|\Z)|[A-Za-z]:[\\/]", at) or len(at) > 1000 or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]", at) or m == "local" and not place_real(at):
                return out, (f"{at[:80]!r} is not a whole folder path: start it with / or ~/", "places")
            one = {"machine": m, "path": at.rstrip("/") or "/"}
            if place_key(one) not in map(place_key, places):
                places.append(one)
        out["places"] = places
    return out, None


def instructions_big(text):
    size = len(text.encode("utf-8")) + 1
    return f"the instructions are too big: {size} bytes, the most is {TWEAK_MAX} (20 KB)" if size > TWEAK_MAX else None


def place_key(p):
    """Two places with the same key are one folder. On another machine only the spelling can be compared."""
    return (p["machine"], place_real(p["path"]) if p["machine"] == "local" else p["path"].rstrip("/") or "/")


def project_place_taken(places, but):
    """Another project that has one of these places: in both, it would not be clear which one a session is in."""
    keys = {place_key(p): p["path"] for p in places}
    for o in projects_read():
        for p in o["places"] if o["id"] != but else ():
            if place_key(p) in keys:
                return f"{keys[place_key(p)]} is a place of the project {o['name']!r} already; a folder can be in one project only"
    return None


def project_data(j):
    return (json.dumps(j, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def project_id(name):
    """A folder name for a new project: from its name, and never one that is there or can still be put back."""
    import unicodedata
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    stem = re.sub(r"[^a-z0-9]+", "-", plain).strip("-")[:34].strip("-") or "project"
    kept = {m[5] for f in AGENT_BIN.glob("*-project-*") if (m := PROJECT_BACKUP.fullmatch(f.name))}
    n, pid = 1, stem
    while os.path.lexists(PROJECTS_DIR / pid) or pid in kept:
        n += 1
        pid = f"{stem}-{n}"
    return pid


def project_write(sid, body):
    """One change to the projects. The page names a project and a member; the files are looked up here, never taken
    from the page. Nothing is started by it. The caller holds writing()."""
    no = lambda why, **more: {"ok": False, "error": why, **more}
    action, name = body.get("action"), body.get("name")
    if any(v is not None and not isinstance(v, str) for v in (body.get(k) for k in ("id", "hash", "base", "backup" if action == "restore" else "id"))):
        return no("every field must be text")
    if action in ("create", "save"):
        new, wrong = project_clean(body)
        if wrong:
            return no(wrong[0], field=wrong[1])
    if action == "create":
        if not new.get("name"):
            return no("a project needs a name", field="name")
        taken = project_place_taken(new.get("places", []), None)
        if taken:
            return no(taken, field="places")
        if instructions_big(new.get("instructions", "")):
            return no(instructions_big(new["instructions"]), field="instructions")
        pid = project_id(new["name"])
        order = max([p["order"] for p in projects_read()], default=0)
        j = {"format": PROJECT_FORMAT, "id": pid, "name": new["name"], "goal": new.get("goal", ""), "places": new.get("places", []), "left_out": [], "order": int(order) + 1}
        tmp = None
        try:  # whole or not at all: made under a name that is no project's, then renamed
            PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
            tmp = Path(tempfile.mkdtemp(prefix=".new-", dir=PROJECTS_DIR))
            tmp.chmod(0o755)
            err = put_file(tmp / "project.json", project_data(j), False) or new.get("instructions") and put_file(tmp / "instructions.md", (new["instructions"] + "\n").encode(), False)
            if err:
                raise OSError(0, err)
            tmp.rename(PROJECTS_DIR / pid)
        except OSError as e:
            if tmp:
                shutil.rmtree(tmp, ignore_errors=True)
            return no(f"could not make the project: {e.strerror}")
        return {"ok": True, "id": pid, "hash": project_hash(project_read(pid, PROJECTS_DIR / pid))}
    if action == "restore":
        return project_restore(body.get("backup"))
    pid = body.get("id")
    d = project_dirs().get(pid)
    if not d:
        return no("that project is not there any more", conflict=True, current=None)
    p, template = project_read(pid, d), template_members()
    whole = lambda: project_view(project_read(pid, d), template, lead_view())
    if action in ("save", "delete") and (body.get("hash") or "") != project_hash(p):
        return no("the project changed since the page read it; reload and try again", conflict=True, current=whole())
    if action == "delete":
        stem, stamp, n = f"project-{digest(os.fsencode(PROJECTS_DIR))}-{pid}", time.strftime("%Y%m%d-%H%M%S"), 0
        while os.path.lexists(kept := AGENT_BIN / f"{stamp}{f'-{n}' if n else ''}-{stem}"):
            n += 1
        try:
            AGENT_BIN.mkdir(parents=True, exist_ok=True)
            d.rename(kept)
        except OSError as e:
            return no(f"could not delete: {e.strerror}")
        return {"ok": True, "deleted": True, "backup": home_short(kept)}
    if p["broken"]:
        return no(p["broken"] + " Repair that file, or delete the project (it can be put back).")

    def put_json(**changes):
        data = project_data({**p["json"], "format": p["json"].get("format", PROJECT_FORMAT), **changes})
        if len(data) > PROJECT_MAX:
            return "the project is too big"
        return put_file(d / "project.json", data, True) if data != p["raw"] else None
    if action == "save":
        taken = project_place_taken(new.get("places", []), pid)
        if taken:
            return no(taken, field="places")
        f, old, more = d / "instructions.md", p["instructions"], {}
        text = new.pop("instructions", None)
        if text is not None and text != (old["text"].replace("\r\n", "\n").strip(JS_SPACE) if old else ""):
            if old and old["why"]:
                return no(old["why"], field="instructions")
            if instructions_big(text):
                return no(instructions_big(text), field="instructions")
            if text:
                err = put_file(f, (text + "\n").encode("utf-8"), bool(old))
            else:
                kept, err = backup_make(f, "project", f.read_bytes())
                if not err:
                    more["backup"] = home_short(kept)
                    f.unlink()
            if err:
                return no(err)
        err = put_json(**new)
        return no(err) if err else {"ok": True, "id": pid, "hash": project_hash(project_read(pid, d)), **more}
    if action == "order":
        n = body.get("order")
        if not isinstance(n, (int, float)) or isinstance(n, bool) or not abs(n) < 1e9:
            return no("the order must be a number")
        err = put_json(order=n)
        return no(err) if err else {"ok": True, "id": pid, "hash": project_hash(p)}
    if not isinstance(name, str) or not name:
        return no("which agent?")
    added, clash = project_added(p, template)
    if action in ("leave_out", "use"):
        if action == "leave_out" and name not in template:
            return no("an agent that was added here is taken away with remove" if name in added else "there is no such agent in the template")
        out = [n for n in p["left_out"] if n != name] if action == "use" else p["left_out"] + [name] * (name not in p["left_out"])
        err = put_json(left_out=out)
        return no(err) if err else {"ok": True, "id": pid, "hash": project_hash(p)}
    if action == "add" or action == "remove" or action == "member" and name in added:
        if action == "add" and (name.lower() in {n.lower() for n in template} or name == "lead"):
            return no("the template has an agent of that name; change it in this project instead", field="name")
        answer = agent_change([d / "agents"], "project", {**body, "action": {"add": "create", "remove": "delete", "member": "save"}[action]})
        if answer.get("current"):
            answer["current"] = {**answer["current"], "source": "added", "state": "added", "type": f"team-kit:{name}"}
        return answer
    if action == "member" and name != "lead":
        if name not in template:
            return no("that agent is not there any more", conflict=True, current=None)
        if member_locked(name, template[name]):
            return no(member_locked(name, template[name]))
    if action in ("member", "reset"):
        if name.lower() == "instructions" or not MEMBER_NAME.fullmatch(name):
            return no("there is no such agent")
        return tweak_change(d, "project", name, {"text": body.get("text"), "base": body.get("base"), "backup": body.get("backup") or action == "reset", "action": "write" if action == "member" else "delete"})
    return no("unknown action")


def project_restore(ref):
    """Puts back what a backup holds: a project with all its files, a change, or an added member; never over something."""
    no = lambda why, **more: {"ok": False, "error": why, **more}
    base = (ref or "").rpartition("/")[2]
    m = PROJECT_BACKUP.fullmatch(base)
    if m and m[4] == digest(os.fsencode(PROJECTS_DIR)) and ref == home_short(AGENT_BIN / base):
        kept, to = AGENT_BIN / base, PROJECTS_DIR / m[5]
        if not kept.is_dir() or kept.is_symlink():
            return no("the backup is gone, or was put back already")
        if os.path.lexists(to):
            return no("there is a project in that folder again", conflict=True, current=None)
        was = project_read(m[5], kept)
        taken = project_place_taken(was["places"], None)
        if taken:
            return no(taken + ". Take it out of that project first", field="places")
        try:
            PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
            kept.rename(to)
        except OSError as e:
            return no(f"could not put it back: {e.strerror}")
        return {"ok": True, "id": m[5], "hash": project_hash(project_read(m[5], to))}
    kept, m = backup_find(ref, "project")
    if not kept or not kept.is_file():
        return no("the backup is gone, or was put back already")
    for pid, d in project_dirs().items():
        for sub in ("", "agents"):
            if digest(os.fsencode(d / sub)) != m[4]:
                continue
            to, name = d / sub / m[5], m[5][:-3]
            if sub:
                a = agent_file(kept, "backup")
                if not a:
                    return no("the backup is not of an agent")
                name = a["name"]
                if name.lower() in {n.lower() for n in template_members()} or name in agent_files_in([d / sub], "project"):
                    return no("there is an agent of that name again", conflict=True, current=None)
            if os.path.lexists(to):
                return no("there is something in its place again", conflict=True, current=None if sub else tweak_view(to))
            raw = kept.read_bytes()
            err = put_file(to, raw, False)
            if err:
                return no(err)
            try:
                to.chmod(kept.stat().st_mode & 0o777)
            except OSError:
                pass
            backup_used(kept)
            return {"ok": True, "id": pid, "name": name, "hash": digest(raw)}
    return no("the project it belongs to is not there; put that back first")


# ---- Resources: the team's machines and outside services (README, "Resources") ----
# One list of sources, kept per starting folder: <start folder>/.claude/team-kit/resources.json
# (start folder = the session's folder, or its git root inside a git project; the nearest existing
# .claude/team-kit wins, as for the tweak files). A personal ~/.claude/team-kit/resources.json is
# read too (the project's entry wins on the same name) and only written when asked for.
# Each entry is a machine (local, or {"ssh": "user@host"}) or a service ({"command": "..."} that
# prints JSON {"used", "limit", "unit", "note", "reset"}, or a list of those, or {"items": [...]}).
# Every source and meter is a "load" (goes up and down under a cap: CPU, a service's concurrency; the
# strips over time) or a "budget" (only fills until a reset or a top-up: Claude usage, credits, a
# monthly quota; the circles in the header). A machine is a load, except its disk space, a budget
# without a circle: its header pill shows it. A service says so with "measure", on the entry or in its
# JSON (the JSON wins); without it, a meter with a reset is a budget. "period" ("week", "5h", seconds)
# is how long a budget's window lasts, for the mark on its ring. See measured().
# Built in, with no entry: this machine ("local") and Claude's own usage ("claude"); an entry
# {"name": "local", "disabled": true} hides one. Nothing is installed on a machine: one shell
# command per check, its output read here. A command from a project file runs only once approved
# on this computer (~/.cache/team-kit/approved.json; resources_edit records it when it adds one),
# so a cloned project cannot run commands just by being opened.

RES_FILE = "resources.json"
APPROVED = HOME / ".cache" / "team-kit" / "approved.json"
MACHINE_EVERY, SERVICE_EVERY, CLAUDE_EVERY = 30, 60, 300  # seconds between checks
MACHINE_TIMEOUT, SERVICE_TIMEOUT, CLAUDE_TIMEOUT = 20, 20, 60
SSH_TARGET = re.compile(r"^(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._-]*\Z")  # no leading '-' (user or host): never an ssh option
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2"]

# The one way this server runs nvidia-smi, here and over ssh. When the driver hangs (WSL's /dev/dxg),
# an nvidia-smi sits in state D, no signal ends it, and each new one adds to the pile. So: at most one
# at a time per computer over all page servers. It runs detached and holds a file lock itself (inherited
# fd 9), so a stuck one keeps the lock for as long as it exists, whoever started it; ~/.cache/team-kit/gpu.lock
# says its pid and start. Any older nvidia-smi in state D (looked up in /proc by name) blocks too.
# After trouble it waits 60 s, then 120, ... up to 600; an answer resets that. Nobody waits for the card:
# gpu_start starts a question, gpu_read prints the newest answer (or why there is none).
GPU_SH = r"""
LC_ALL=C; export LC_ALL
G=${TK_GPU_DIR:-$HOME/.cache/team-kit}; GP=${TK_GPU_PROC:-/proc}; GX=
for n in nvidia-smi /usr/lib/wsl/lib/nvidia-smi; do command -v "$n" >/dev/null 2>&1 && { GX=$n; break; }; done
g_now() { date +%s; }
g_state() { UNTIL=0; N=0; STUCK=0; [ -f "$G/gpu.state" ] && read -r UNTIL N STUCK < "$G/gpu.state"; UNTIL=${UNTIL:-0}; N=${N:-0}; STUCK=${STUCK:-0}; }
g_save() { echo "$1 $2 $3" > "$G/gpu.state.$$" && mv -f "$G/gpu.state.$$" "$G/gpu.state"; }
g_trouble() { N=$((N + 1)); w=$((N > 10 ? 600 : 60 * N)); g_save $(($(g_now) + w)) $N 0; }
# "old": one hangs in state D for 10 s or more; "new": one is in D this moment (also a healthy one can be)
g_hung() {
  up=$(cut -d. -f1 /proc/uptime 2>/dev/null); hz=$(getconf CLK_TCK 2>/dev/null || echo 100); r=
  for c in $(grep -lx nvidia-smi "$GP"/[0-9]*/comm 2>/dev/null); do
    d=${c%/comm}
    a=$(cat "$d/stat" "$d"/task/*/stat 2>/dev/null | sed 's/^.*) //' | awk -v u="${up:-0}" -v h="$hz" '$1 == "D" { print (u - $20 / h >= 10) ? "old" : "new"; exit }')
    [ "$a" = old ] && { echo old; return; }
    [ -n "$a" ] && r=$a
  done
  echo $r
}
g_ask() {  # in the background: <name> <arguments>
  k=$1; shift
  exec 9>>"$G/gpu.lock" || exit
  if ! flock -w 2 9; then
    read -r p t < "$G/gpu.lock"
    [ $(($(g_now) - ${t:-0})) -ge 12 ] && { g_state; [ "$STUCK" = 1 ] || g_save "$UNTIL" "$N" 1; }
    exit
  fi
  h=$(g_hung); g_state
  [ "$h" = old ] && { [ "$STUCK" = 1 ] || g_save "$UNTIL" "$N" 1; exit; }
  [ -n "$h" ] && exit
  [ "$STUCK" = 1 ] && { g_trouble; exit; }  # the stuck one is gone: now the wait starts
  [ "$UNTIL" -gt "$(g_now)" ] && exit
  # (the shell's own pid: it stays until the nvidia-smi under it has ended)
  echo "$(sh -c 'echo $PPID') $(g_now)" > "$G/gpu.lock"
  if timeout -k 1 1 true 2>/dev/null; then timeout -k 1 8 "$GX" "$@"; else timeout 8 "$GX" "$@"; fi > "$G/gpu.$k.new" 2>&1; rc=$?
  g_state
  case $rc in 124|137|143) g_trouble; exit;; esac
  g_save 0 0 0; mv -f "$G/gpu.$k.new" "$G/gpu.$k"
}
gpu_start() {
  [ -n "$GX" ] && command -v flock >/dev/null 2>&1 || return 0
  mkdir -p "$G"
  (trap '' HUP; g_ask "$@") </dev/null >/dev/null 2>&1 &
}
gpu_read() {  # <name>: the answer when it is at most 90 s old
  [ -n "$GX" ] || return 0
  command -v flock >/dev/null 2>&1 || { echo "the graphics card is not asked: no flock on this machine"; return; }
  g_state; m=$(date -r "$G/gpu.$1" +%s 2>/dev/null || echo 0)
  if [ "$STUCK" = 0 ] && [ "$UNTIL" -le "$(g_now)" ] && [ $(($(g_now) - m)) -le 90 ] ; then cat "$G/gpu.$1"
  elif [ "$STUCK" = 1 ] || [ "$UNTIL" -gt "$(g_now)" ] || [ "$(g_hung)" = old ]; then echo "the graphics card doesn't answer"
  else echo "no answer from the graphics card yet"; fi
}
"""

# The standard machine check: plain POSIX sh, run locally or as `ssh <target> sh -s`.
MACHINE_SH = GPU_SH + r"""
gpu_start machine --query-gpu=name,utilization.gpu,memory.used,memory.total,power.draw --format=csv,noheader,nounits
echo "@uname"; uname -sn
echo "@nproc"; nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null
echo "@load"; cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg 2>/dev/null
echo "@stat1"; head -1 /proc/stat 2>/dev/null
sleep 1
echo "@stat2"; head -1 /proc/stat 2>/dev/null
echo "@mem"; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo 2>/dev/null || { echo "MemTotalBytes: $(sysctl -n hw.memsize 2>/dev/null)"; vm_stat 2>/dev/null; }
echo "@disk"; df -Pk / 2>/dev/null | tail -1
echo "@gpu"
gpu_read machine
echo "@act"  # counters since boot of the real disks and network cards (those with hardware behind them)
v=; { read -r v < /proc/sys/kernel/osrelease; } 2>/dev/null
case "$v" in *[Mm]icrosoft*) ;; *) if [ -r /proc/uptime ]; then
  read -r up v < /proc/uptime; echo "clock $up"
  for d in /sys/block/*/device; do
    b=${d%/device}; case "${b##*/}" in sr*|fd*|zram*|"*") continue;; esac
    { read -r v < "$b/stat"; } 2>/dev/null && echo "disk ${b##*/} $v"
  done
  for d in /sys/class/net/*/device; do
    [ -e "$d" ] || continue; n=${d%/device}; s=; i=; o=
    { read -r s < "$n/speed"; read -r i < "$n/statistics/rx_bytes"; read -r o < "$n/statistics/tx_bytes"; } 2>/dev/null
    echo "net ${n##*/} $i $o ${s:-0}"
  done
fi;; esac
echo "@end"
"""


def parse_machine(out):
    """The machine check's output as numbers: cpu % (over one second), load, memory and disk in
    bytes, and one entry per NVIDIA GPU (util %, memory in MiB, watts when the card tells)."""
    sec, cur = {}, None
    for line in out.splitlines():
        if line.startswith("@"):
            cur = line[1:].strip(); sec[cur] = []
        elif cur:
            sec[cur].append(line)
    if "end" not in sec:
        raise ValueError("the check did not finish: " + (out.strip()[-200:] or "no output"))
    d = {"cpu": None, "load": None, "cpus": None, "mem": None, "disk": None, "gpus": []}
    un = (sec.get("uname") or [""])[0].split()
    d["os"], d["host"] = (un[0] if un else ""), (un[1] if len(un) > 1 else "")
    try:
        d["cpus"] = int((sec.get("nproc") or [""])[0])
    except ValueError:
        pass
    nums = re.findall(r"\d+(?:\.\d+)?", " ".join(sec.get("load") or []))
    if len(nums) >= 3:
        d["load"] = [float(x) for x in nums[:3]]
    a, b = sec.get("stat1") or [], sec.get("stat2") or []
    if a and b and a[0].startswith("cpu ") and b[0].startswith("cpu "):
        x, y = [int(v) for v in a[0].split()[1:]], [int(v) for v in b[0].split()[1:]]
        idle = lambda v: v[3] + (v[4] if len(v) > 4 else 0)
        tot = sum(y) - sum(x)
        if tot > 0:
            d["cpu"] = round(100 * (1 - (idle(y) - idle(x)) / tot), 1)
    mem = {}
    for line in sec.get("mem") or []:
        m = re.match(r"(\w+):\s+(\d+)", line)
        if m:
            mem[m.group(1)] = int(m.group(2))
    if "MemTotal" in mem and "MemAvailable" in mem:  # Linux, in kB
        d["mem"] = {"total": mem["MemTotal"] * 1024, "used": (mem["MemTotal"] - mem["MemAvailable"]) * 1024}
    elif mem.get("MemTotalBytes"):  # macOS: free + inactive + speculative pages count as available
        txt = "\n".join(sec.get("mem") or [])
        page = int((re.search(r"page size of (\d+)", txt) or [0, 4096])[1])
        pages = lambda k: int((re.search(rf"{k}:\s+(\d+)", txt) or [0, 0])[1])
        avail = (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative")) * page
        d["mem"] = {"total": mem["MemTotalBytes"], "used": max(0, mem["MemTotalBytes"] - avail)}
    disk = (sec.get("disk") or [""])[0].split()
    if len(disk) >= 6 and disk[1].isdigit():
        d["disk"] = {"total": int(disk[1]) * 1024, "used": int(disk[2]) * 1024, "free": int(disk[3]) * 1024, "mount": disk[5]}
    for line in sec.get("gpu") or []:
        p = [x.strip() for x in line.split(",")]
        if len(p) == 5 and all(re.fullmatch(r"\d+(?:\.\d+)?", x) for x in p[1:4]):
            g = {"name": p[0], "util": float(p[1]), "memUsed": float(p[2]), "memTotal": float(p[3])}
            if re.fullmatch(r"\d+(?:\.\d+)?", p[4]):  # "[N/A]" on cards that do not measure it
                g["watts"] = float(p[4])
            d["gpus"].append(g)
        elif line.strip():
            d["gpuError"] = line.strip()[:200]
    d["act"] = linux_act(sec.get("act") or [])  # raw counters with device names: check_machine takes them out
    return d


# ---- Disk and network activity: counters since boot, two checks apart, so a value is the average over
# the whole time between them. One form for all sources: {"clock": s, "disks": {id: (busy s, bytes
# read, bytes written)}, "nets": {id: (bytes in, bytes out, link in Mbit/s or None)}}. The ids are
# device names; only activity()'s totals go on to the page. macOS has no busy time to read: none.

def linux_act(lines):
    out = {"clock": None, "disks": {}, "nets": {}}
    for line in lines:
        p = line.split()
        try:
            if p[0] == "clock":
                out["clock"] = float(p[1])
            elif p[0] == "disk":  # /sys/block/*/stat: sectors of 512 bytes, field 10 = ms with work in hand
                out["disks"][p[1]] = (int(p[11]) / 1000, int(p[4]) * 512, int(p[8]) * 512)
            elif p[0] == "net":
                out["nets"][p[1]] = (int(p[2]), int(p[3]), int(p[4]) if int(p[4]) > 0 else None)
        except (ValueError, IndexError):  # a card without counters
            continue
    return out if out["clock"] is not None else None


class WinLoad:
    """The real disks and cards of the Windows around a WSL Linux, from winload.ps1. One such process per
    computer: the page server that holds the file lock runs it and shares each sample in a file, the
    others read that. Nothing waits for Windows: it is asked in a thread and a check takes the newest
    sample. After no answer nothing new starts before the old process is gone, on Linux (poll) and on
    Windows (the script's own name lock: "busy"), and never sooner than 10 minutes, doubling to 12 hours.
    TK_WINLOAD=0 switches it off (the tests do)."""
    ON = os.environ.get("TK_WINLOAD") != "0"
    DIR = HOME / ".cache" / "team-kit"  # winload.lock, winload.json (the last sample), winload.state (pause)
    ANSWER = 12  # seconds; the script stops itself after 8 s in one sample
    LOCK = threading.Lock()
    proc = lock_fd = thread = None

    @classmethod
    def here(cls):
        try:
            return cls.ON and "microsoft" in Path("/proc/sys/kernel/osrelease").read_text().lower()
        except OSError:
            return False

    @classmethod
    def command(cls):
        script = subprocess.run(["wslpath", "-w", str(HERE / "winload.ps1")], capture_output=True, text=True, timeout=5, check=True).stdout.strip()
        return ["/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script]

    @classmethod
    def latest(cls):
        """The newest sample of this computer when it is under 2 minutes old, else None."""
        with cls.LOCK:
            if cls.thread is None or not cls.thread.is_alive():
                cls.thread = threading.Thread(target=cls.turn, daemon=True)
                cls.thread.start()
            t = cls.thread
        t.join(timeout=1)  # normally it answers within 0.05 s
        try:
            got = json.loads((cls.DIR / "winload.json").read_text())
            return got["sample"] if 0 <= time.time() - got["at"] < 120 else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    @classmethod
    def turn(cls):
        import fcntl
        try:
            if cls.lock_fd is None:
                cls.DIR.mkdir(parents=True, exist_ok=True)
                fd = os.open(cls.DIR / "winload.lock", os.O_CREAT | os.O_RDWR, 0o600)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:  # another page server asks Windows
                    os.close(fd)
                    return
                cls.lock_fd = fd
            state = cls.DIR / "winload.state"
            try:
                until, n = json.loads(state.read_text())
            except (OSError, ValueError, TypeError):
                until, n = 0, 0
            if time.time() < until:
                return
            sample = cls.ask()
            if sample == "busy":
                write_json(state, [time.time() + 60, n])
            elif sample is None:
                write_json(state, [time.time() + min(600 * 2 ** min(n, 7), 43200), n + 1])
            else:
                write_json(cls.DIR / "winload.json", {"at": time.time(), "sample": sample})
                if n:
                    write_json(state, [0, 0])
        except Exception:  # never in the way of the check
            pass

    @classmethod
    def ask(cls):
        """One sample, "busy" (one is still alive on Windows) or None (no PowerShell, not allowed, no answer)."""
        try:
            if cls.proc is not None and cls.proc.poll() is not None:
                cls.end()
            elif cls.proc is not None and cls.proc.stdin.closed:  # told to go, still there
                kill_group(cls.proc.pid)
                return None
            if cls.proc is None:
                cls.proc = subprocess.Popen(cls.command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=child_env(), start_new_session=True)
                with CHILDREN_LOCK:
                    CHILDREN.add(cls.proc.pid)
            cls.proc.stdin.write(b"\n"); cls.proc.stdin.flush()
        except BrokenPipeError:  # it may have said "busy" and gone
            pass
        except (OSError, subprocess.SubprocessError):
            cls.end()
            return None
        buf, end = b"", time.time() + cls.ANSWER
        while not re.search(rb"(?m)^end\r?\n", buf):
            if not select.select([cls.proc.stdout], [], [], max(0, end - time.time()))[0]:
                break
            chunk = os.read(cls.proc.stdout.fileno(), 65536)
            if not chunk:
                break
            buf += chunk
        else:
            out = {"clock": None, "disks": {}, "nets": {}}
            for p in (line.split() for line in buf.decode("ascii", "replace").splitlines()):
                if p == ["busy"]:
                    cls.end()
                    return "busy"
                if p[:1] == ["disk"]:  # busy = its own clock less its idle time
                    out["disks"][p[1]] = ((int(p[3]) - int(p[2])) / 1e7, int(p[4]), int(p[5]))
                elif p[:1] == ["net"]:
                    out["nets"][p[1]] = (int(p[2]), int(p[3]), int(p[4]) / 1e6 if 0 < int(p[4]) < 1e13 else None)
                elif p[:1] == ["clock"]:
                    out["clock"] = int(p[1]) / 1000
            if out["clock"] is not None:
                return out
        cls.end()
        return None

    @classmethod
    def end(cls):
        """Closes its stdin (that ends it on Windows), then its Linux side; one that stays is kept as `proc`."""
        p = cls.proc
        if p is None:
            return
        try:
            p.stdin.close()
        except OSError:
            pass
        try:
            p.wait(timeout=1)
        except subprocess.TimeoutExpired:
            kill_group(p.pid)
            try:
                p.wait(timeout=2)
            except subprocess.TimeoutExpired:
                return
        p.stdout.close()
        with CHILDREN_LOCK:
            CHILDREN.discard(p.pid)
        cls.proc = None


ACT_LAST = {}  # ssh target or "local" -> its last counters and what they gave


def activity(a, b, longest):
    """What the busiest disk and the busiest network card did between two samples: {"diskIO": {busy %,
    read and write in MB/s}, "net": {in, out, link in Mbit/s}}; nothing after a restart, a gap longer than
    `longest` seconds, or for a device that was not there before."""
    out, secs = {}, b["clock"] - a["clock"] if a and b else 0
    if not 1 <= secs <= longest:
        return out
    disks = [[y - x for x, y in zip(a["disks"][k], v)] for k, v in b["disks"].items() if k in a["disks"]]
    disks = [d for d in disks if min(d[1:]) >= 0]
    if disks:
        busy, r, w = max(disks)
        out["diskIO"] = {"busy": round(max(0.0, min(100.0, 100 * busy / secs)), 1), "read": round(r / secs / 1e6, 2), "write": round(w / secs / 1e6, 2)}
    nets = [(v[0] - a["nets"][k][0], v[1] - a["nets"][k][1], v[2]) for k, v in b["nets"].items() if k in a["nets"]]
    nets = [n for n in nets if min(n[:2]) >= 0]
    if nets:
        i, o, link = max(nets, key=lambda n: max(n[:2]))
        out["net"] = {"in": round(i * 8 / secs / 1e6, 2), "out": round(o * 8 / secs / 1e6, 2), "link": round(link) if link else None}
    return out


def child_env():
    """The environment for commands this server runs: without the variables that tie a process to
    the Claude Code session that started the server."""
    return {k: v for k, v in os.environ.items() if k not in ("CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_ENTRYPOINT")}


OUT_MAX = 1024 * 1024  # the most of a command's output that is read; the rest is drained and dropped
CHILDREN = set()  # process groups of the commands running now: killed on timeout and when the server stops
CHILDREN_LOCK = threading.Lock()


def kill_group(pid):
    import signal
    try:
        os.killpg(pid, signal.SIGKILL)
    except (OSError, AttributeError):
        pass


def kill_children():
    """Ends every command this server started and that still runs (the whole process group of each)."""
    with CHILDREN_LOCK:
        pids = list(CHILDREN)
    for pid in pids:
        kill_group(pid)


def server_log(port, rotate_only=False):
    """~/.cache/team-kit/server-<port>.log, moved to .log.1 once it passes about 1 MB (one old copy
    kept). Returns an fd open for appending, or with rotate_only, re-points fds 1 and 2 at a fresh file
    when it rotated."""
    f = HOME / ".cache" / "team-kit" / f"server-{port}.log"
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        rotated = f.exists() and f.stat().st_size > 1_000_000
        if rotated:
            os.replace(f, f.with_name(f.name + ".1"))
        if rotate_only and not rotated:
            return None
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        if rotate_only:
            for n in (1, 2):
                os.dup2(fd, n)
            os.close(fd)
            return None
        return fd
    except OSError:
        return None if rotate_only else os.open(os.devnull, os.O_RDWR)


def log_life(what):
    """One line in the server's log on each start and stop: time, process, reason. Written straight to
    the fd, so a signal in the middle of a print can write it too. A start without a stop before it
    means a kill that no process can log (SIGKILL, out of memory, power)."""
    try:
        os.write(2, f"{time.strftime('%F %T')} server {os.getpid()} {what}\n".encode("utf-8", "replace"))
    except OSError:
        pass


def stopping(restart=False):
    """What the server does on every way out: take the page off the tailnet (not for a restart,
    which keeps it on), end its commands, keep the resource history."""
    if not restart and REMOTE.get("on"):
        try:
            remote_off()
        except Exception:
            pass
    net_stop()
    kill_children()
    try:
        hist_save(force=True)
    except Exception:
        pass


# Remote mode: the page on the person's own tailnet through `tailscale serve` (never Funnel), on an
# HTTPS port of its own (from REMOTE_PORTS) so no other serve entry is touched. Only requests that
# tailscale serve forwards for the login that owns this machine get in; see H.host_ok.
REMOTE = {"on": False, "dns": None, "owner": None, "https": None, "url": None}
REMOTE_PORTS = range(8443, 8463)


def tailscale(*args, timeout=15):
    code, out, err = run_cmd(["tailscale", *args], timeout)
    if code != 0:
        msg = (err or out).strip()
        if "denied" in msg.lower():
            msg += " -- run once: sudo tailscale set --operator=$USER (lets your user change Tailscale's serve settings)"
        raise RuntimeError(f"tailscale {' '.join(args)}: {msg[:400]}")
    return out


def serve_entries():
    """{https port: proxy target} of this machine's tailscale serve settings, and the ports in use."""
    st = json.loads(tailscale("serve", "status", "--json") or "{}") or {}
    used = {int(p) for p in (st.get("TCP") or {})}
    ours = {}
    for hostport, web in (st.get("Web") or {}).items():
        for path, h in ((web or {}).get("Handlers") or {}).items():
            if path == "/" and isinstance(h, dict) and h.get("Proxy"):
                ours[int(hostport.rsplit(":", 1)[-1])] = h["Proxy"].rstrip("/")
    return ours, used


def remote_on():
    """Serves this page on the tailnet; the link, or raises with what went wrong."""
    me = json.loads(tailscale("status", "--json") or "{}")
    me_self = me.get("Self") or {}
    dns = str(me_self.get("DNSName") or "").rstrip(".").lower()
    owner = ((me.get("User") or {}).get(str(me_self.get("UserID"))) or {}).get("LoginName")
    if not dns or not owner:
        raise RuntimeError("Tailscale is not logged in here (no name or owner for this machine)")
    target = f"http://127.0.0.1:{PORT}"
    entries, used = serve_entries()
    port = next((p for p, t in entries.items() if t == target), None)  # already served (a restart)
    if port is None:
        port = next((p for p in REMOTE_PORTS if p not in used), None)
        if port is None:
            raise RuntimeError(f"no free HTTPS port in {REMOTE_PORTS.start}-{REMOTE_PORTS.stop - 1} in tailscale serve")
        tailscale("serve", "--bg", f"--https={port}", target, timeout=30)
    REMOTE.update(on=True, dns=dns, owner=owner, https=port, url=f"https://{dns}:{port}/?id={DEFAULT}")
    return REMOTE["url"]


def remote_off():
    """Removes only this server's serve entry (the one proxying to its own port)."""
    REMOTE.update(on=False, url=None)
    target = f"http://127.0.0.1:{PORT}"
    for port, t in serve_entries()[0].items():
        if t == target:
            tailscale("serve", f"--https={port}", "off", timeout=30)


def run_cmd(argv, timeout, stdin=None, cwd=None):
    """(exit code, stdout, stderr) of a command in its own process group. On timeout the whole group
    is killed (a hung ssh, and what a script started). At most OUT_MAX of each stream is kept;
    a cut stream ends with a note."""
    try:
        p = subprocess.Popen(argv, stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, cwd=cwd, env=child_env(), start_new_session=True)
    except OSError as err:
        raise RuntimeError(f"could not run {argv[0]}: {err.strerror}")
    with CHILDREN_LOCK:
        CHILDREN.add(p.pid)
    got = {}

    def read(name, fh):
        buf, cut = bytearray(), False
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            if len(buf) < OUT_MAX:
                buf += chunk[: OUT_MAX - len(buf)]
            cut = cut or len(buf) >= OUT_MAX and bool(chunk)
        got[name] = buf.decode("utf-8", "replace") + (f"\n[cut: more than {OUT_MAX // 1024} KB of output]" if cut else "")

    def write():
        try:
            p.stdin.write(stdin.encode()); p.stdin.close()
        except OSError:
            pass
    threads = [threading.Thread(target=read, args=(n, fh), daemon=True) for n, fh in (("out", p.stdout), ("err", p.stderr))]
    if stdin is not None:
        threads.append(threading.Thread(target=write, daemon=True))
    for t in threads:
        t.start()
    try:
        p.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        kill_group(p.pid)  # still unreaped, so the group id is still its own
        p.wait()
        raise RuntimeError(f"no answer within {timeout} s (stopped it)")
    finally:
        for t in threads:
            t.join(timeout=2)
        with CHILDREN_LOCK:
            CHILDREN.discard(p.pid)
    return p.returncode, got.get("out", ""), got.get("err", "")


def check_machine(src):
    argv = ["ssh", *SSH_OPTS, src["ssh"], "sh", "-s"] if src.get("ssh") else ["sh", "-s"]
    rc, out, err = run_cmd(argv, MACHINE_TIMEOUT, stdin=MACHINE_SH)
    if "@end" not in out:
        raise RuntimeError((err.strip() or out.strip() or f"exit {rc}")[-300:])
    data = parse_machine(out)
    act, key = data.pop("act"), src.get("ssh") or "local"
    if not src.get("ssh") and WinLoad.here():
        act = WinLoad.latest()
    last, got = ACT_LAST.get(key) or (None, {})
    if not (act and last and act["clock"] == last["clock"]):  # the same sample again (another server asks Windows): the same answer
        last, got = act, activity(last, act, 3 * res_every({"kind": "machine", **src}) + 60)
    ACT_LAST[key] = last, got
    data.update(got)
    return data


METERS_MAX = 20  # meters shown per service card; the rest is counted


MEASURES = ("load", "budget")
PERIODS = {"hour": 3600, "day": 86400, "week": 7 * 86400, "month": 30 * 86400, "year": 365 * 86400}
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
RESET_TEXT = re.compile(r"^(?:([a-z]{3})[a-z]*\.? (\d{1,2})(?:,? (\d{4}))?)?(?:,| at)? *(?:(\d{1,2})(?::(\d\d))? ?(am|pm)?)? *(?:\(([\w/+-]+)\))?$", re.I)


def reset_at(text, now):
    """The moment a "reset" text names, as epoch seconds, or None: an ISO date or time, epoch seconds,
    "Dec 27, 3pm (Europe/Amsterdam)", "Jan 1" or "3:59pm" (the next one after `now`)."""
    text = str(text or "").strip()
    try:
        v = float(text)
        return v / 1000 if v > 1e12 else v if v > 1e9 else None
    except ValueError:
        pass
    try:
        return dt.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        pass
    m = RESET_TEXT.match(text)
    if not m or not (m[1] or m[4]) or (m[1] and m[1].lower() not in MONTHS) or (m[4] and not (m[5] or m[6])):
        return None
    try:
        zone = None
        if m[7]:
            import zoneinfo
            zone = zoneinfo.ZoneInfo(m[7])
        base = dt.datetime.fromtimestamp(now, zone)
        hour = int(m[4] or 0)
        if m[6]:
            hour = hour % 12 + (12 if m[6].lower() == "pm" else 0)
        at = base.replace(hour=hour, minute=int(m[5] or 0), second=0, microsecond=0)
        if not m[1]:
            return (at if at.timestamp() >= now else at + dt.timedelta(days=1)).timestamp()
        month, day = MONTHS.index(m[1].lower()) + 1, int(m[2])
        if m[3]:
            return at.replace(year=int(m[3]), month=month, day=day).timestamp()
        at = at.replace(month=month, day=day)
        return (at if at.timestamp() >= now - 86400 else at.replace(year=at.year + 1)).timestamp()
    except (ValueError, KeyError, OverflowError, OSError):  # no such day, hour or time zone
        return None


def has_reset(meters, since, now):
    """Whether a budget reset between a check and now: what that check said no longer counts."""
    return any(since < (m.get("resetAt") or 0) <= now for m in meters or [])


def period_secs(v, reset=None):
    """A budget's period in seconds: a number, "week", "monthly", "5h", "30 days"; None when it is not
    one. A month is the calendar month before the reset, when that is known."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v) if 0 < v < 1e10 else None
    m = re.match(r"^(\d+(?:\.\d+)?)? *(h|hour|d|day|dai|w|week|month|y|year)(?:s|ly)?$", str(v or "").strip().lower())
    if not m:
        return None
    n, unit = float(m[1] or 1), {"h": "hour", "d": "day", "dai": "day", "w": "week", "y": "year"}.get(m[2], m[2])
    if unit == "month" and n == 1 and reset:
        end = dt.datetime.fromtimestamp(reset)
        last = end.replace(day=1) - dt.timedelta(days=1)  # the last day of the month before
        return reset - last.replace(day=min(end.day, last.day)).timestamp()
    return n * PERIODS[unit] or None


def measured(src, data, now):
    """The check's answer with every meter told apart: measure (load or budget) and, for a budget, the
    moment it resets and how long its period is, when known."""
    if src["kind"] == "machine":
        return {**data, "measure": "load", "measures": series_measures("machine", data)}
    at = data.get("at") if isinstance(data.get("at"), (int, float)) else now
    meters = []
    for m in data.get("meters") or []:
        m = dict(m)
        if src["kind"] == "claude":
            m["measure"] = "budget"
            m["period"] = "week" if m["label"].startswith("week") else "5h" if m["label"].startswith("session") else None
        elif m.get("measure") not in MEASURES:
            m["measure"] = src.get("measure") or ("budget" if m.get("reset") else "load")
        m["resetAt"] = reset_at(m.get("reset"), at)
        m["period"] = period_secs(m.get("period"), m["resetAt"])
        meters.append(m)
    kinds = {m["measure"] for m in meters}
    return {**data, "meters": meters, "measure": "budget" if kinds == {"budget"} else "load"}


def series_measures(kind, data):
    """measure per series of hist_point(): what the page draws over time and what it does not."""
    if kind == "machine":
        # Disk is the space used: it only fills until someone clears it. Its reads and writes would be a load.
        return {**{k: "load" for k in ("CPU", "GPU", "Mem", "GPU W", "DiskIO", "DiskIO R", "DiskIO W", "Net in", "Net out", "Net link")}, "Disk": "budget"}
    return {str(m.get("label") or "")[:40]: m["measure"] for m in data.get("meters") or []}


def source_measure(src, data, hist):
    """load or budget for a whole source, also before (or without) an answer: what it said last."""
    if src["kind"] in ("machine", "claude"):
        return "load" if src["kind"] == "machine" else "budget"
    if data:
        return data.get("measure") or "load"
    known = set(((hist or {}).get("measure") or {}).values())
    return src.get("measure") or ("budget" if known == {"budget"} else "load")


def meters_of(obj):
    """A service command's JSON as meters: one object, a list, or {"items": [...]}. A number may be
    given as a string ("12.5"); anything else that is not a number is an error, never a silent blank."""
    items = obj.get("items") if isinstance(obj, dict) and isinstance(obj.get("items"), list) else obj if isinstance(obj, list) else [obj]
    out = []
    for i, it in enumerate(items):
        if not isinstance(it, dict):
            continue
        label = str(it.get("label") or it.get("name") or "")[:80]

        def num(k):
            v = it.get(k)
            if v is None or v == "":
                return None
            if isinstance(v, str):
                try:
                    v = float(v.strip().replace(",", ""))
                except ValueError:
                    v = None
            if isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) < float("inf"):  # NaN and Infinity fail too
                return float(v)
            raise RuntimeError(f"{label or f'item {i + 1}'}: {k} is not a number: {json.dumps(it.get(k))[:60]}")
        out.append({"label": label, "used": num("used"), "limit": num("limit"),
                    "unit": str(it.get("unit") or "")[:20], "reset": str(it.get("reset") or it.get("resets") or "")[:80],
                    "note": str(it.get("note") or "")[:200],
                    "measure": it.get("measure") if it.get("measure") in MEASURES else None, "period": it.get("period")})
    if not out:
        raise RuntimeError("the command printed no JSON object with used/limit")
    return out


def check_service(src):
    argv = ["ssh", *SSH_OPTS, src["ssh"], src["command"]] if src.get("ssh") else ["sh", "-c", src["command"]]
    rc, out, err = run_cmd(argv, SERVICE_TIMEOUT, cwd=src.get("cwd"))
    if rc != 0:
        raise RuntimeError(f"exit {rc}: " + (err.strip() or out.strip())[-300:])
    text = out.strip()
    try:
        obj = json.loads(text if text.startswith(("{", "[")) else text.splitlines()[-1])
    except (ValueError, IndexError):
        raise RuntimeError("not JSON: " + text[:200])
    meters = meters_of(obj)
    return {"meters": meters[:METERS_MAX], "more": max(0, len(meters) - METERS_MAX)}


USAGE_LINE = re.compile(r"^\s*(Current [^:]+):\s*(\d+(?:\.\d+)?)\s*%\s*used(.*)$")


def parse_usage(text):
    """Claude Code's /usage text: one meter per 'Current ...: N% used · ... · resets ...' line."""
    meters = []
    for line in text.splitlines():
        m = USAGE_LINE.match(line)
        if m:
            parts = [p.strip() for p in m.group(3).split("·") if p.strip()]
            reset = next((p[len("resets "):] for p in parts if p.startswith("resets ")), "")
            note = " · ".join(p for p in parts if not p.startswith("resets "))
            meters.append({"label": m.group(1)[len("Current "):].strip(), "used": float(m.group(2)), "limit": 100.0,
                           "unit": "%", "reset": reset, "note": note})
    return meters


def usage_estimate(hours=5):
    """Fallback when /usage cannot be read: output tokens of this session's logs in the last hours."""
    s = find_session(DEFAULT)
    if not s:
        return None
    files = [Path(s["path"])] + list(Path(s["path"]).with_suffix("").glob("subagents/agent-*.jsonl"))
    since, seen = time.time() - hours * 3600, {}
    for f in files:
        try:
            if f.stat().st_mtime < since:
                continue
            with open(f, "rb") as fh:
                for line in fh:
                    if not line.startswith(b'{"type":"assistant"') or b'"output_tokens"' not in line:
                        continue
                    try:
                        e = json.loads(line)
                    except ValueError:
                        continue
                    t, m = ts(e.get("timestamp") or ""), e.get("message") or {}
                    if t and t >= since and m.get("id"):
                        seen[m["id"]] = (m.get("usage") or {}).get("output_tokens", 0)
        except OSError:
            continue
    return sum(seen.values())


def check_claude(src):
    """Claude Code's own /usage, read with `claude -p --no-session-persistence /usage`: a local
    command, so no model call and no tokens, and no session is saved. Falls back to an estimate."""
    work = HOME / ".cache" / "team-kit" / "usage"  # a folder of its own, so no project's settings apply
    cache = work / "last.json"
    try:  # a recent answer, also from an earlier server: /usage runs at most every 5 minutes
        c = json.loads(cache.read_text())
        if isinstance(c, dict) and isinstance(c.get("at"), (int, float)) and 0 <= time.time() - c["at"] < CLAUDE_EVERY and c.get("meters") \
                and not has_reset([{"resetAt": reset_at(m.get("reset"), c["at"])} for m in c["meters"]], c["at"], time.time()):
            return c
    except (OSError, ValueError):
        pass
    exe = shutil.which("claude")
    if exe:
        work.mkdir(parents=True, exist_ok=True)
        try:
            rc, out, e2 = run_cmd([exe, "-p", "--no-session-persistence", "/usage"], CLAUDE_TIMEOUT, cwd=str(work))
            meters = parse_usage(out)
            if meters:
                first = next((l.strip() for l in out.splitlines() if l.strip()), "")
                ans = {"meters": meters, "route": "claude -p /usage", "note": first[:160], "at": time.time()}
                try:
                    write_json(cache, ans)
                except OSError:
                    pass
                return ans
            err = "/usage showed no limits: " + (out.strip() or e2.strip())[:200]
        except RuntimeError as x:
            err = str(x)
        if os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"):  # a setup-token sign-in chats but may not read usage
            err = "usage can't be read with a long-lived token (CLAUDE_CODE_OAUTH_TOKEN); sign in with `claude` on this machine to see it. (" + err[:160] + ")"
    else:
        err = "claude is not on this server's PATH"
    n = usage_estimate()
    if n is None:
        raise RuntimeError(err)
    return {"meters": [{"label": "this session, last 5 h", "used": float(n), "limit": None, "unit": "output tokens",
                        "reset": "", "note": "estimate from the logs, not Claude's limit"}],
            "estimate": True, "route": "estimate from the logs", "note": f"Claude's /usage could not be read: {err}"}


def approval_key(scope_dir, command, ssh):
    """What one approval covers: this project folder, this exact command and this exact ssh target
    (a machine: no command). Any change to either needs a new approval. It cannot cover what a
    command runs, such as a script in the project: see README."""
    return hashlib.sha256(json.dumps([str(scope_dir), command or "", ssh or ""]).encode()).hexdigest()[:24]


def needs_approval(e):
    """A project-file entry that would make this computer run something or log in somewhere."""
    return bool(e.get("command") or e.get("ssh"))


def approve(scope_dir, e):
    write_json(APPROVED, sorted(approved_keys() | {approval_key(scope_dir, e.get("command"), e.get("ssh"))}))


def approved_keys():
    try:
        d = json.loads(APPROVED.read_text())
        return set(x for x in d if isinstance(x, str)) if isinstance(d, list) else set()
    except (OSError, ValueError):
        return set()


def read_res_file(path):
    """(entries, the whole file, error) of one resources.json; a missing file is empty."""
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], {}, None
    except OSError as err:
        return [], {}, f"{path}: {err.strerror}"
    try:
        d = json.loads(raw) if raw.strip() else {}
    except ValueError as err:
        return [], {}, f"{path}: not valid JSON ({err})"
    if isinstance(d, list):
        d = {"sources": d}
    if not isinstance(d, dict) or not isinstance(d.get("sources", []), list):
        return [], {}, f"{path}: expected {{\"sources\": [...]}}"
    return [e for e in d.get("sources", []) if isinstance(e, dict)], d, None


def res_project_dir(cwd):
    """The start folder's .claude/team-kit: the nearest existing one up to the git root (as for the
    tweak files); with none yet, the git root's (or, outside git, the session folder's own)."""
    found = project_tweak_dir(cwd)
    if not found or found.is_dir():
        return found
    d = Path(cwd)
    for _ in range(64):
        if d == HOME or d.parent == d:
            break
        if (d / ".git").exists():
            return d / ".claude" / "team-kit"
        d = d.parent
    return found


def res_dirs(cwd):
    out = {"personal": HOME / ".claude" / "team-kit"}
    proj = res_project_dir(cwd)
    if proj and proj.resolve() != out["personal"].resolve():
        out["project"] = proj
    return out


ICON_FILE = "icons.json"  # agent type -> an emoji or an image file in the same folder (personal, then project)
ICON_MAX = 64 * 1024
ICON_TYPES = {".svg": "image/svg+xml", ".png": "image/png"}


def icon_entries(sid):
    """{agent type: (scope, value)} from icons.json in the personal and project tweak folders
    (project wins), and the problems found. A file is {"type": "emoji or file"} or {"icons": {...}}."""
    out, errors = {}, []
    for scope, d in res_dirs(session_cwd(sid)).items():
        f = d / ICON_FILE
        try:
            if f.stat().st_size > ICON_MAX:
                errors.append(f"{f}: over {ICON_MAX // 1024} KB, not read")
                continue
            raw = f.read_text(encoding="utf-8")
        except FileNotFoundError:
            continue
        except OSError as err:
            errors.append(f"{f}: {err.strerror}")
            continue
        try:
            m = json.loads(raw) if raw.strip() else {}
        except ValueError as err:
            errors.append(f"{f}: not valid JSON ({err})")
            continue
        m = m.get("icons", m) if isinstance(m, dict) else None
        if not isinstance(m, dict):
            errors.append(f"{f}: expected {{\"agent-type\": \"emoji or file\"}}")
            continue
        for k, v in m.items():
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip():
                out[k.strip()[:80]] = (scope, v.strip())
    return out, errors


def one_grapheme(v):
    """Whether v is one visible character as a person sees it: a letter or an emoji, with its
    combining marks, variation selector, skin tone, keycap, tags, zero-width-joined parts, or a
    flag (two regional indicators). Text, spaces and control characters are not."""
    import unicodedata
    if not v or len(v) > 40 or unicodedata.category(v[0])[0] in "CZM":
        return False
    ri = lambda c: 0x1F1E6 <= ord(c) <= 0x1F1FF
    i, n = 1, len(v)
    flag = ri(v[0])
    while i < n:
        c, o = v[i], ord(v[i])
        if v[i - 1] == "\u200d" and unicodedata.category(c) == "So":
            pass  # the next part of a zero-width-joined emoji
        elif unicodedata.combining(c) or unicodedata.category(c) in ("Mn", "Me") or 0xFE00 <= o <= 0xFE0F or o == 0x200D \
                or 0x1F3FB <= o <= 0x1F3FF or o == 0x20E3 or 0xE0020 <= o <= 0xE007F:
            pass
        elif flag and ri(c) and i == 1:
            pass
        else:
            return False
        i += 1
    return v[-1] != "\u200d"


def icon_file(sid, scope, value):
    """The image file a logo names, only inside its own tweak folder, of a known kind and size; else None."""
    d = res_dirs(session_cwd(sid)).get(scope)
    if not d or "://" in value or Path(value).suffix.lower() not in ICON_TYPES:
        return None
    try:
        base, f = d.resolve(), (d / value).resolve()
        if base not in f.parents or not f.is_file() or f.stat().st_size > ICON_MAX:
            return None
    except (OSError, ValueError):
        return None
    return f


FA_DIR = HERE / "vendor" / "fontawesome"
FA_FONTS = {"s": "fa-solid-900.woff2", "r": "fa-regular-400.woff2", "b": "fa-brands-400.woff2"}
FA_STYLE = {"fa-solid": "s", "fas": "s", "solid": "s", "fa-regular": "r", "far": "r", "regular": "r",
            "fa-brands": "b", "fab": "b", "brands": "b"}
ROLE_ICONS = {"lead": "flag", "builder": "hammer", "breaker": "bug", "critic": "eye", "challenger": "code-branch",
              "teacher": "graduation-cap", "reference": "book", "speed": "bolt", "flow-watcher": "filter"}
FA = {}


def fa_icons():
    """Every Font Awesome Free icon name: [codepoint, styles], read once (vendor/fontawesome/icons.json)."""
    if "icons" not in FA:
        try:
            d = json.loads((FA_DIR / "icons.json").read_text())
            FA.update(icons=d.get("icons") or {}, version=d.get("version") or "")
        except (OSError, ValueError):
            FA.update(icons={}, version="")
    return FA["icons"]


def fa_lookup(v):
    """A Font Awesome icon from "hammer", "fa-hammer", "fa-solid fa-hammer", "far fa-eye" or
    "fa-brands fa-github": ({"fa": codepoint, "style": s|r|b}, None), or (None, why not)."""
    parts = v.strip().lower().split()
    styles = [FA_STYLE[p] for p in parts if p in FA_STYLE]
    names = [p for p in parts if p not in FA_STYLE]
    if len(names) != 1 or len(styles) > 1 or not re.fullmatch(r"(fa-)?[a-z0-9-]+", names[0]):
        return None, "not a Font Awesome icon name"
    name = names[0][3:] if names[0].startswith("fa-") and names[0][3:] in fa_icons() else names[0]
    ic = fa_icons().get(name)
    if not ic:
        return None, f"no Font Awesome Free icon named {name!r} (see https://fontawesome.com/search?ic=free)"
    style = styles[0] if styles else ic[1][0]
    if style not in ic[1]:
        return None, f"{name!r} has no free {dict(s='solid', r='regular', b='brands')[style]} style (it has: {', '.join(dict(s='solid', r='regular', b='brands')[c] for c in ic[1])})"
    return {"fa": ic[0], "style": style}, None


def icons_view(sid):
    """The logo of each agent type: the plugin's own roles (a Font Awesome icon each), then what
    icons.json assigns: a Font Awesome name, one emoji or character, or an image served by /api/icon."""
    out = {("lead" if r == "lead" else "team-kit:" + r): fa_lookup(n)[0] for r, n in ROLE_ICONS.items()}
    out = {k: v for k, v in out.items() if v}
    ent, errors = icon_entries(sid)
    for k, (scope, v) in ent.items():
        if Path(v).suffix.lower() in ICON_TYPES:
            f = icon_file(sid, scope, v)
            if f:
                out[k] = {"src": f"/api/icon?{urlencode({'id': sid, 'type': k, 'v': int(f.stat().st_mtime)})}"}
            else:
                errors.append(f"{ICON_FILE} ({scope}): {k}: {v!r} is not an .svg or .png file of at most {ICON_MAX // 1024} KB inside {res_dirs(session_cwd(sid))[scope]}")
            continue
        if one_grapheme(v):  # "a" or "7" is that character, not the Font Awesome icon of it
            out[k] = {"emoji": v}
            continue
        ic, why = fa_lookup(v)
        if ic:
            out[k] = ic
        else:
            errors.append(f"{ICON_FILE} ({scope}): {k}: {v!r}: {why}; give a Font Awesome name, one emoji or character, or a .svg/.png file name")
    return {"icons": out, "errors": errors, "fa": FA.get("version", "")}


# ---- Network speed: the maximum the network strip is measured against (README, "Network speed") ----
# The network card's own speed is often far above the internet connection's, so the real maximum is
# measured (speedtest.py) or typed in. Kept per computer in ~/.claude/team-kit/net.json:
# {"down_mbps", "up_mbps", "source": "test"|"person", "at", "tests": [[from, to], ...]}; Mbit/s =
# 10^6 bits a second, null = not known, "tests" = when tests ran (also failed ones), so the strip can
# name its own peaks. A test starts only on a request with the write token: it uses data and calls an
# outside service. One at a time on this computer (a lock file), with a pause after each.
NET_FILE = HOME / ".claude" / "team-kit" / "net.json"
NET_LOCK_FILE = HOME / ".cache" / "team-kit" / "net-test.lock"
NET_SERVICE = {"name": "Cloudflare's speed test", "host": "speed.cloudflare.com"}
NET_CAP_MB = 500  # the most data one test uses, both directions together
NET_PAUSE = 60  # seconds from the end of one test to the next
NET_LONGEST = 40  # seconds; a test takes about 10, more only when connecting is slow
NET = {"lock": threading.RLock(), "proc": None, "run": None, "stop": False}  # run: the test now, or the last one of this server
NET_READ = {"stamp": None, "net": None}


def net_number(v):
    return round(float(v), 2) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v <= 1_000_000 else None


def read_net():
    """net.json with checked values, or None without a usable file. Every value can be None: after a
    first test that failed there is only "tests"."""
    try:
        st = NET_FILE.stat()
        stamp = (st.st_mtime_ns, st.st_size, st.st_ino)
        if NET_READ["stamp"] == stamp:
            return NET_READ["net"]
        d = json.loads(NET_FILE.read_text("utf-8"))
        if not isinstance(d, dict):
            raise ValueError
    except (OSError, ValueError):
        return None
    down, up = net_number(d.get("down_mbps")), net_number(d.get("up_mbps"))
    is_num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    net = {"down_mbps": down, "up_mbps": up,
           "source": d.get("source") if d.get("source") in ("test", "person") and (down or up) else None,
           "at": d["at"] if is_num(d.get("at")) and (down or up) else None,
           "tests": [t for t in (d.get("tests") if isinstance(d.get("tests"), list) else [])
                     if isinstance(t, list) and len(t) == 2 and all(map(is_num, t)) and t[0] <= t[1]][-20:]}
    NET_READ.update(net=net, stamp=stamp)
    return net


def net_save(test=None, **values):
    """Changes net.json; what is not given stays as it was. Open pages hear of it with the resources."""
    old = read_net() or {"down_mbps": None, "up_mbps": None, "source": None, "at": None, "tests": []}
    write_json(NET_FILE, {**old, **values, "tests": (old["tests"] + ([test] if test else []))[-20:]})
    with RES["lock"]:
        RES["seq"] += 1


def net_view():
    net, run = read_net(), NET["run"]
    last = net["tests"][-1][1] if net and net["tests"] else 0
    return {"net": net, "run": run, "service": NET_SERVICE, "capMb": NET_CAP_MB, "file": str(NET_FILE),
            "wait": max(0, min(NET_PAUSE, round(last + NET_PAUSE - time.time())))}


def net_locked():
    """The lock that keeps other page servers of this computer from testing at the same time (it goes
    with the process that holds it), or None when one of them is testing."""
    NET_LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    fh = open(NET_LOCK_FILE, "w")
    try:
        import fcntl
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except ImportError:  # Windows: one test per page server
        pass
    except OSError:
        fh.close()
        return None
    return fh


def net_test():
    """Starts a test in the background; an error text when it can't."""
    with NET["lock"]:
        if NET["run"] and NET["run"]["running"]:
            return "a test is already running"
        wait = net_view()["wait"]
        if wait:
            return f"the last test has just ended; the next one can start in {wait} s"
        lock = net_locked()
        if not lock:
            return "a test is already running, started from another org chart page on this computer"
        try:
            proc = subprocess.Popen([sys.executable, "-I", str(HERE / "speedtest.py"), "--cap-mb", str(NET_CAP_MB)], env=child_env(),
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        except OSError as err:
            lock.close()
            return f"the test could not start: {err.strerror}"
        run = {"running": True, "phase": "down", "done": 0, "mbps": None, "started": time.time(), "ended": None, "ok": None, "error": None, "result": None}
        NET.update(proc=proc, run=run, stop=False)
        with CHILDREN_LOCK:
            CHILDREN.add(proc.pid)
        threading.Thread(target=net_follow, args=(proc, run, lock), daemon=True).start()
    return None


def net_follow(proc, run, lock):
    """Reads the test's progress to its end and saves the result; without one the old values stay."""
    end, late = None, threading.Timer(NET_LONGEST, kill_group, (proc.pid,))
    late.daemon = True
    late.start()
    try:
        for line in proc.stdout:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if "ok" in d:
                end = d
            else:
                run.update(phase=d.get("phase"), done=d.get("done"), mbps=d.get("mbps"))
        proc.wait()
    finally:
        late.cancel()
        with CHILDREN_LOCK:
            CHILDREN.discard(proc.pid)
        net_ended(run, end)
        lock.close()


def net_ended(run, end):
    with NET["lock"]:
        if not run["running"]:
            return
        now = time.time()
        if NET["stop"]:
            end = {"ok": False, "error": "stopped"}
        elif not end:
            end = {"ok": False, "error": "too slow to finish" if now - run["started"] >= NET_LONGEST - 1 else "the test ended without a result"}
        down, up = net_number(end.get("down_mbps")), net_number(end.get("up_mbps"))
        ok = bool(end["ok"] and down and up)
        test = [round(run["started"], 1), round(now, 1)]
        error = None if ok else str(end.get("error") or "no result")
        try:
            net_save(test, **({"down_mbps": down, "up_mbps": up, "source": "test", "at": round(now)} if ok else {}))
        except OSError as err:
            ok, error = False, f"could not save the result in {NET_FILE}: {err.strerror}"
        run.update(running=False, ended=now, ok=ok, error=error,
                   result={"down_mbps": down, "up_mbps": up, "used_mb": end.get("used_mb"), "note": end.get("note")} if ok else None)


def net_stop():
    """Ends a running test (Stop, or the server goes); its seconds are still written down."""
    with NET["lock"]:
        run, proc = NET["run"], NET["proc"]
        if not run or not run["running"]:
            return
        NET["stop"] = True
        kill_group(proc.pid)
        net_ended(run, None)


def net_act(body):
    """POST /api/net: test, stop, or set (numbers by hand; null or "" = not known; with "keep" a
    number that is not given stays: the measure_network tool)."""
    action = body.get("action")
    if action == "test":
        err = net_test()
        if err:
            return {"ok": False, "error": err, **net_view()}
        if body.get("wait"):  # the measure_network tool: the answer is the result
            until = time.time() + NET_LONGEST + 5
            while NET["run"]["running"] and time.time() < until:
                time.sleep(0.1)
            return {**net_view(), "ok": bool(NET["run"]["ok"]), "error": NET["run"]["error"]}
        return {"ok": True, **net_view()}
    if action == "stop":
        net_stop()
        return {"ok": True, **net_view()}
    if action != "set":
        return {"ok": False, "error": "unknown action: use test, stop or set"}
    vals = {}
    for k, name in (("down_mbps", "download"), ("up_mbps", "upload")):
        v = body.get(k)
        if body.get("keep") and k not in body:
            vals[k] = (read_net() or {}).get(k)
            continue
        vals[k] = None if v in (None, "") else net_number(v)
        if v not in (None, "") and vals[k] is None:
            return {"ok": False, "error": f"{name} must be a number of Mbit/s above 0"}
    with NET["lock"]:
        if NET["run"] and NET["run"]["running"]:
            return {"ok": False, "error": "a test is running; wait for its result or stop it first"}
        some = any(vals.values())
        try:
            net_save(**vals, source="person" if some else None, at=round(time.time()) if some else None)
        except OSError as err:
            return {"ok": False, "error": f"could not write {NET_FILE}: {err.strerror}"}
    return {"ok": True, **net_view()}


def net_max(v):
    """The maximum in another machine's entry ("net" in resources.json), as read_net gives this
    computer's own, or None without a usable number."""
    v = v if isinstance(v, dict) else {}
    down, up, at = net_number(v.get("down_mbps")), net_number(v.get("up_mbps")), v.get("at")
    return {"down_mbps": down, "up_mbps": up, "source": v["source"] if v.get("source") in ("test", "person") else "person",
            "at": at if isinstance(at, (int, float)) and not isinstance(at, bool) and at > 0 else None, "tests": []} if down or up else None


def res_sources(cwd):
    """Every source to check, in order: the built-ins, then personal, then project entries."""
    dirs = res_dirs(cwd)
    srcs = {"local": {"name": "local", "kind": "machine", "label": "This machine", "origin": "built-in"},
            "claude": {"name": "claude", "kind": "claude", "label": "Claude usage", "origin": "built-in"}}
    errors, approved = [], approved_keys()
    for scope, d in dirs.items():
        entries, _, err = read_res_file(d / RES_FILE)
        if err:
            errors.append(err)
        counts = {}
        for e in entries:
            n = str(e.get("name") or e.get("ssh") or "").strip()[:60]
            counts[n] = counts.get(n, 0) + 1
        for e in entries:
            name = str(e.get("name") or e.get("ssh") or "").strip()[:60]
            if not name:
                continue
            if counts[name] > 1:  # which one is meant is unclear: none is checked or approved
                srcs[name] = {"name": name, "label": name, "kind": "service", "origin": scope, "file": str(d / RES_FILE),
                              "blocked": f"{counts[name]} entries named {name!r} in {d / RES_FILE}: remove all but one"}
                continue
            if e.get("disabled"):
                srcs.pop(name, None)
                continue
            s = {"name": name, "label": str(e.get("label") or name)[:60], "origin": scope, "file": str(d / RES_FILE),
                 "addedBy": str(e.get("added_by") or "")[:60], "addedAt": str(e.get("added_at") or "")[:40],
                 "note": str(e.get("note") or "")[:200], "every": e.get("every")}
            if e.get("measure") in MEASURES:
                s["measure"] = e["measure"]
            if net_max(e.get("net")):
                s["net"] = net_max(e["net"])
            if e.get("command"):
                # A project's command runs in the project's root (the folder holding .claude/team-kit), so
                # ./usage.sh is the same file from any subfolder; a personal one in the home folder.
                s.update(kind="service", command=str(e["command"]), cwd=str(d.parent.parent if scope == "project" else HOME))
            elif name == "claude" or e.get("kind") == "claude":
                s.update(kind="claude", name="claude", label=s["label"] if e.get("label") else "Claude usage")
            else:
                s["kind"] = "machine"
                if e.get("ssh") and not e.get("local"):
                    s["ssh"] = str(e["ssh"]).strip()
                elif name != "local" and not e.get("local"):
                    s["blocked"] = "a machine needs \"ssh\": \"user@host\" or \"local\": true"
            if e.get("ssh"):
                s["ssh"] = str(e["ssh"]).strip()
                if not SSH_TARGET.match(s["ssh"]):
                    s["blocked"] = "ssh must be a plain user@host or host"
            if scope == "project" and not s.get("blocked") and needs_approval(e) and \
                    approval_key(str(d), e.get("command"), e.get("ssh")) not in approved:
                what = "this command" if e.get("command") else "this machine"
                s["blocked"] = f"not checked: approve {what} once on this computer (it came from the project file; resources_edit approve)"
                s["unapproved"] = True
            srcs[s["name"]] = s
    for s in srcs.values():  # this computer's own maximum is kept for it alone, not in a project's file
        if s["kind"] == "machine" and not s.get("ssh") and read_net():
            s["net"] = read_net()
    return list(srcs.values()), errors


def res_cwd():
    """The session's folder, looked up once (it never changes)."""
    if RES.get("cwd") is None:
        RES["cwd"] = session_cwd(DEFAULT) or ""
    return RES["cwd"] or None


RES = {"lock": threading.Lock(), "seq": 0, "state": {}, "sources": [], "errors": [], "wanted": 0.0, "thread": None, "hist": {}}
HIST_DAYS = 3  # resource history for the timeline: kept in memory and in HIST_FILE, at most this long
HIST_FILE = HOME / ".cache" / "team-kit" / "history.json"
HIST_OLD = HIST_FILE.with_name("resources-history.json")  # up to Dec 2026; read once, while HIST_FILE is not there yet.
# A new name because its writers stored the load groups' names raw, and one that still runs writes its own back.
HIST_SAVE = {"at": 0.0, "loaded": False}


def hist_point(kind, data):
    """One history point of a source: percent per series (machine: CPU, busiest GPU, memory, disk;
    a service or Claude usage: each meter that has a limit). "GPU W" is the odd one out: watts of all
    cards together, for the popup; the page draws no line for it. So are the disk's MB/s and the
    network's Mbit/s: the page itself holds those against the maximum it has now (see netPct)."""
    pct = lambda u, l: round(100 * u / l, 1) if isinstance(u, (int, float)) and isinstance(l, (int, float)) and l > 0 else None
    if kind == "machine":
        out = {"CPU": data.get("cpu"), "GPU": max((g["util"] for g in data.get("gpus") or []), default=None),
               "Mem": pct((data.get("mem") or {}).get("used"), (data.get("mem") or {}).get("total")),
               "Disk": pct((data.get("disk") or {}).get("used"), (data.get("disk") or {}).get("total"))}
        watts = [g["watts"] for g in data.get("gpus") or [] if g.get("watts") is not None]
        if watts:
            out["GPU W"] = round(sum(watts), 1)
        io, net = data.get("diskIO") or {}, data.get("net") or {}
        out.update({"DiskIO": io.get("busy"), "DiskIO R": io.get("read"), "DiskIO W": io.get("write"),
                    "Net in": net.get("in"), "Net out": net.get("out"), "Net link": net.get("link")})
    else:
        out = {str(m.get("label") or "")[:40]: pct(m.get("used"), m.get("limit")) for m in data.get("meters") or []}
    return {k: v for k, v in out.items() if v is not None}


def hist_read():
    """The saved history {source: {label, kind, points}}, with clean names for the load groups."""
    for f in (HIST_FILE, HIST_OLD):
        try:
            saved = json.loads(f.read_text())
        except FileNotFoundError:
            continue
        except (OSError, ValueError):
            break
        saved = saved if isinstance(saved, dict) else {}
        for name, h in saved.items():
            if name.startswith("use:") and isinstance(h, dict) and isinstance(h.get("points"), list):
                h["points"] = clean_points(h["points"])
        return saved
    return {}


def hist_load():
    """The saved history, once per server (several servers share the file; see hist_save)."""
    if HIST_SAVE["loaded"]:
        return
    HIST_SAVE["loaded"] = True
    cut = time.time() - HIST_DAYS * 86400
    for name, h in hist_read().items():
        if isinstance(h, dict) and isinstance(h.get("points"), list):
            pts = [p for p in h["points"] if isinstance(p, list) and len(p) == 2 and isinstance(p[0], (int, float)) and p[0] >= cut and isinstance(p[1], dict)]
            if name.startswith("use:"):  # process samples per agent: only this session's, and into USE
                if name == "use:" + str(DEFAULT):
                    with USE["lock"]:
                        have = {p[0] for p in USE["hist"]}
                        USE["hist"] = sorted(USE["hist"] + [p for p in pts if p[0] not in have], key=lambda p: p[0])[-USE_HIST_MAX:]
                continue
            mine = RES["hist"].setdefault(name, {"label": h.get("label") or name, "kind": h.get("kind") or "", "points": []})
            if isinstance(h.get("measure"), dict):
                mine.setdefault("measure", h["measure"])
            have = {p[0] for p in mine["points"]}
            mine["points"] = sorted(mine["points"] + [p for p in pts if p[0] not in have], key=lambda p: p[0])


def hist_key(src):
    """What a source measures, so its history is found again by any project that measures the same
    thing and never mixed with a same-named source of another project: the machine (ssh target),
    Claude usage, or the command and the folder it runs in."""
    if src.get("kind") == "claude":
        return "claude"
    if src.get("kind") == "machine":
        return "ssh:" + src["ssh"] if src.get("ssh") else "local"
    if src.get("command"):
        return "cmd:" + hashlib.sha1(f'{src.get("cwd") or ""}\0{src["command"]}'.encode()).hexdigest()[:16]
    return "name:" + src["name"]


def hist_save(force=False):
    """Merge this server's history into the file (other servers may have written theirs), at most
    every 5 minutes, and at once when the server stops (force); points older than HIST_DAYS are dropped."""
    if not force and time.time() - HIST_SAVE["at"] < 300:
        return
    HIST_SAVE["at"] = time.time()
    saved = hist_read()
    cut = time.time() - HIST_DAYS * 86400
    items = []
    if USE["lock"].acquire(timeout=2):  # this session's process samples per agent (see sample_use), saved beside them
        try:
            if DEFAULT and USE["hist"]:
                items.append(("use:" + str(DEFAULT), {"label": "Processes per agent", "kind": "use", "points": list(USE["hist"])}))
        finally:
            USE["lock"].release()
    if RES["lock"].acquire(timeout=2):  # stopping: never hang on a lock a check thread holds (the rest is still saved)
        try:
            items += [(name, dict(h, points=list(h["points"]))) for name, h in RES["hist"].items()]
        finally:
            RES["lock"].release()
    for name, h in items:
        old = saved.get(name) if isinstance(saved.get(name), dict) else {}
        pts = {p[0]: p for p in old.get("points") or [] if isinstance(p, list) and len(p) == 2}
        pts.update({p[0]: p for p in h["points"]})
        saved[name] = {"label": h["label"], "kind": h["kind"], **({"measure": h["measure"]} if h.get("measure") else {}), "points": sorted((p for t, p in pts.items() if isinstance(t, (int, float)) and t >= cut), key=lambda p: p[0])}
    for name in list(saved):
        if not isinstance(saved[name], dict) or not saved[name].get("points"):
            del saved[name]
    try:
        write_json(HIST_FILE, saved)
    except OSError:
        pass


def res_publish(name, **kv):
    with RES["lock"]:
        RES["state"].setdefault(name, {}).update(kv)
        RES["seq"] += 1


def res_run(src):
    kind, name = src["kind"], src["name"]
    try:
        data = check_machine(src) if kind == "machine" else check_claude(src) if kind == "claude" else check_service(src)
        now = time.time()
        data = measured(src, data, now)
        pt = hist_point(kind, data)
        if pt:  # history for the timeline's resources column
            with RES["lock"]:
                hist_load()
                h = RES["hist"].setdefault(hist_key(src), {"label": src["label"], "kind": kind, "points": []})
                h["label"], h["kind"], h["measure"] = src["label"], kind, series_measures(kind, data)
                if not h["points"] or now - h["points"][-1][0] >= 5:
                    h["points"].append([round(now, 1), pt])
                cut = now - HIST_DAYS * 86400
                while h["points"] and h["points"][0][0] < cut:
                    h["points"].pop(0)
            hist_save()
        at = data.get("at") if isinstance(data.get("at"), (int, float)) else now  # a cached answer keeps its own time
        res_publish(name, running=False, checked=now, answered=min(at, now), data=data, error=None)
    except Exception as err:  # a failing source shows its error and keeps its last answer
        res_publish(name, running=False, checked=time.time(), error=str(err)[:400] or type(err).__name__)


def res_every(s):
    e = s.get("every")
    if isinstance(e, (int, float)) and not isinstance(e, bool) and e >= 10:
        return e
    return {"machine": MACHINE_EVERY, "claude": CLAUDE_EVERY}.get(s["kind"], SERVICE_EVERY)


def res_loop():
    """Checks every source when it is due, as long as the server runs (so the history has no holes
    while no page is open); each check in its own thread, so a slow one holds up nothing else."""
    while True:
        if True:
            try:
                srcs, errors = res_sources(res_cwd())
            except Exception as err:
                srcs, errors = [], [f"resources: {err}"]
            with RES["lock"]:
                if RES["sources"] != srcs or RES["errors"] != errors:
                    RES["sources"], RES["errors"] = srcs, errors
                    RES["seq"] += 1
            now = time.time()
            for s in srcs:
                st = RES["state"].get(s["name"], {})
                if s.get("blocked") or st.get("running") or (
                        now - st.get("checked", 0) < res_every(s) and not has_reset((st.get("data") or {}).get("meters"), st.get("started", now), now)):
                    continue
                res_publish(s["name"], running=True, started=now)
                threading.Thread(target=res_run, args=(s,), daemon=True).start()
        time.sleep(1)


def res_start():
    if not RES["sources"]:  # the list at once, so the first answer already names every source
        try:
            srcs, errors = res_sources(res_cwd())
            with RES["lock"]:
                if not RES["sources"]:
                    RES["sources"], RES["errors"] = srcs, errors
        except Exception:
            pass
    with RES["lock"]:
        if RES["thread"] is None:
            RES["thread"] = threading.Thread(target=res_loop, daemon=True)
            RES["thread"].start()


def resources_view(hist=False, after=None, before=None):
    with RES["lock"]:
        if hist:  # [after, before): the page asks only for the time it shows
            hist_load()
            lo, hi = after or 0, before or float("inf")
            out = {}
            for s in RES["sources"]:  # only this session's sources, under their names here
                h = RES["hist"].get(hist_key(s))
                pts = [p for p in h["points"] if lo <= p[0] < hi] if h else []
                if pts and not s.get("blocked"):
                    keys = {k for p in pts for k in p[1]}  # a series whose measure is not known yet is left out
                    known = series_measures("machine", {}) if s["kind"] == "machine" else {k: "budget" for k in keys} if s["kind"] == "claude" else h.get("measure") or {}
                    out[s["name"]] = {"label": s["label"], "kind": h["kind"], "measure": {k: known[k] for k in keys if k in known}, "points": pts}
            return {"hist": out}
        out = []
        for s in RES["sources"]:
            st = RES["state"].get(s["name"], {})
            out.append({**{k: v for k, v in s.items() if k != "command"}, "measure": source_measure(s, st.get("data"), RES["hist"].get(hist_key(s))), "every": res_every(s), "running": bool(st.get("running")),
                        "checked": st.get("checked"), "answered": st.get("answered"),
                        "error": s.get("blocked") or st.get("error"), "data": st.get("data")})
        return {"seq": RES["seq"], "sources": out, "errors": list(RES["errors"]), "now": time.time()}


# ---- Usage per agent: Claude tokens (exact, from the logs) and this machine's processes (an estimate) ----
# Tokens: every model reply in an agent's log carries message.usage; summed per agent, read by the
# same incremental fold as the rest. Processes: /proc is sampled every PROC_EVERY seconds while the
# server runs; each process goes to an agent (a) by its working folder, when that folder is one
# only that agent works in (seen in its tool calls), (b) by its command line, when it carries the
# text of one of the agent's Bash calls and started while that call ran (or its parent did),
# (c) else to this session's Claude Code (the claude process and what it started that is no
# agent's) or "other:<group>" (see group_of). (b) goes first: it is exact when it applies; (a) catches what was started
# detached between two samples. Linux only (/proc); elsewhere only the tokens.

PROC_EVERY = 10
USE_HIST_MAX = 8640  # samples kept in memory: a day at every 10 s
PATH_RX = re.compile(r"(?:(?<=[\s'\"=:(])|^)(~?/[A-Za-z0-9._@+%,-][A-Za-z0-9._@+%,/-]*)")
NOTE_USE = re.compile(r"<tool-use-id>([^<\s]+)</tool-use-id>")
SHELL_NORM = re.compile(r"""['"\\\s]+""")


class Footprint:
    """Per transcript: tokens per model reply, Bash calls with the time they ran, and the folders
    its tool calls named (fed row by row, see fold)."""

    def __init__(self):
        self.usage = {}   # message id -> [t, input, cache write, cache read, output]
        self.bash = {}    # tool_use id -> {"cmd", "t0", "t1", "bg"}; t1 None while it runs
        self.dirs = {}    # folder -> how many tool calls named it or something inside it

    def feed(self, e):
        t = ts(e.get("timestamp") or "")
        m = e.get("message") or {}
        kind, c = e.get("type"), m.get("content")
        if kind == "assistant":
            u = m.get("usage")
            if isinstance(u, dict) and m.get("id") and t:
                g = lambda key: u.get(key) if isinstance(u.get(key), int) else 0
                self.usage[m["id"]] = [t, g("input_tokens"), g("cache_creation_input_tokens"), g("cache_read_input_tokens"), g("output_tokens")]
            for b in c if isinstance(c, list) else []:
                if not isinstance(b, dict) or b.get("type") != "tool_use":
                    continue
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                texts = [v for k, v in inp.items() if k in ("command", "file_path", "path", "notebook_path") and isinstance(v, str)]
                if b.get("name") == "Bash" and isinstance(inp.get("command"), str) and b.get("id"):
                    self.bash[b["id"]] = {"cmd": inp["command"][:4000], "t0": t, "t1": None, "bg": bool(inp.get("run_in_background"))}
                for text in texts:
                    for p in PATH_RX.findall(text[:4000]):
                        self.add_dir(p)
        elif kind == "user":
            for b in c if isinstance(c, list) else []:
                if isinstance(b, dict) and b.get("type") == "tool_result":
                    call = self.bash.get(b.get("tool_use_id"))
                    if call and call["t1"] is None and not call["bg"]:
                        call["t1"] = t
            text = c if isinstance(c, str) else text_of(c)
            if "<task-notification>" in text:  # a background command ended
                for tid in NOTE_USE.findall(text):
                    call = self.bash.get(tid)
                    if call and call["t1"] is None:
                        call["t1"] = t

    def add_dir(self, p):
        p = str(HOME) + p[1:] if p.startswith("~") else p
        p = p.rstrip("/.,")
        parts = [x for x in p.split("/") if x]
        if len(parts) < 2:
            return
        d = "/" + "/".join(parts if "." not in parts[-1] else parts[:-1])  # a file: its folder
        self.dirs[d] = self.dirs.get(d, 0) + 1

    def view(self):
        return {"usage": [list(v) for v in self.usage.values()], "bash": [dict(v) for v in self.bash.values()], "dirs": dict(self.dirs)}


def session_agents(sid):
    """{agent id: its log path} for the lead and every helper of a session."""
    s = find_session(sid)
    if not s:
        return {}
    out = {"lead": s["path"]}
    for meta in Path(s["path"]).with_suffix("").glob("subagents/agent-*.meta.json"):
        out[meta.name[len("agent-"):-len(".meta.json")]] = str(meta.with_name(meta.name.replace(".meta.json", ".jsonl")))
    return out


def tokens_of(usage, since=None):
    """Sums of [input, cache write, cache read, output] over replies at or after `since`."""
    s = [0, 0, 0, 0]
    for u in usage:
        if since is None or u[0] >= since:
            for i in range(4):
                s[i] += u[i + 1]
    return {"in": s[0], "cacheWrite": s[1], "cacheRead": s[2], "out": s[3], "total": sum(s)}


# ---- process samples ----
CLK = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
PAGE_SIZE = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096
try:  # glibc: at most 2 malloc arenas (one per thread made the heap 283 MB against 186 MB with 2, in a 4-thread test)
    import ctypes
    LIBC = ctypes.CDLL("libc.so.6") if platform.system() == "Linux" else None
    if LIBC is not None:
        LIBC.mallopt(-8, 2)  # M_ARENA_MAX
except (OSError, AttributeError, ImportError):
    LIBC = None
USE = {"lock": threading.Lock(), "prev": {}, "owner": {}, "now": None, "hist": [], "thread": None, "boot": None, "seq": 0}


def boot_time():
    if USE["boot"] is None:
        try:
            USE["boot"] = float(next(l.split()[1] for l in open("/proc/stat") if l.startswith("btime ")))
        except (OSError, StopIteration, ValueError):
            USE["boot"] = 0.0
    return USE["boot"]


def read_procs():
    """Every process now: {(pid, start time): {pid, ppid, start, up, ticks, kids, rss, cwd, cmd, comm}}.
    The key holds the start time, so a pid used again by a new process is a new key."""
    out, boot = {}, boot_time()
    try:
        pids = [int(x) for x in os.listdir("/proc") if x.isdigit()]
    except OSError:
        return out
    for pid in pids:
        try:
            with open(f"/proc/{pid}/stat", "rb") as fh:
                st = fh.read().decode("utf-8", "replace")
            comm = st[st.index("(") + 1:st.rindex(")")]
            f = st[st.rindex(")") + 2:].split()
            ppid, ticks, start, rss = int(f[1]), int(f[11]) + int(f[12]), boot + int(f[19]) / CLK, int(f[21]) * PAGE_SIZE
            kids, up = int(f[13]) + int(f[14]), int(f[19]) / CLK  # ticks of the ended children it waited for (theirs too); start in uptime
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                cmd = fh.read(16384).replace(b"\0", b" ").decode("utf-8", "replace").strip()
        except (OSError, ValueError, IndexError):
            continue  # it ended while being read, or is not readable
        try:
            cwd = os.readlink(f"/proc/{pid}/cwd")
        except OSError:
            cwd = None  # another user's process
        out[(pid, round(start, 2))] = {"pid": pid, "ppid": ppid, "start": start, "up": up, "ticks": ticks, "kids": kids, "rss": rss, "cwd": cwd, "cmd": cmd, "comm": comm}
    return out


# ---- What "other" is: a name per group, from the systemd unit, the ssh connection or the user ----
# Only these names leave the server, never a command line, an argument, a path, a token or another
# person's account name. Anyone can put such things into a unit name or an ssh argument, so every
# name is one of GROUP_NAMES, or built by ssh_name or unit_name, before it is stored; clean_owner
# does the same to stored ones.
OTHER = "other:"  # an owner id "other:<name>"; samples from before the names carry one plain "other"
OTHER_MAX = 4     # named groups per sample; what remains is "other:rest"
GROUPS = {"procs": {}, "sessions": {}, "names": {}, "names_at": 0.0}
SSH_UNKNOWN = "ssh (machine unknown)"
GROUP_NAMES = {"rest", "the system", "containers", "your other programs", "your other Claude sessions", "another user's programs", SSH_UNKNOWN}
NAME_MAX = 36
SECRET_WORDS = {"token", "tokens", "secret", "secrets", "password", "passwd", "pass", "key", "apikey", "auth", "cred", "credentials", "bearer"}
TOKEN_STARTS = {"sk", "pk", "ghp", "gho", "ghs", "ghu", "github_pat", "glpat", "xoxa", "xoxb", "xoxp", "xoxs"}
TOP = "home|users|root|mnt|media|srv|tmp|var|etc|opt|usr"
PATH_IN_UNIT = re.compile(rf"(?:^|(?<=-))(?!home-assistant\b)(?:{TOP})-", re.I)  # systemd writes /home/a/b as home-a-b; Home Assistant is a program


def other_accounts():
    """The names of the other people's accounts here, asked again every 10 minutes."""
    if time.time() - GROUPS.get("accounts_at", 0) > 600:
        GROUPS["accounts_at"], names = time.time(), set()
        try:
            import pwd
            names |= {u.pw_name for u in pwd.getpwall() if 1000 <= u.pw_uid < 65534 and u.pw_uid != os.getuid()}
            me = pwd.getpwuid(os.getuid()).pw_name
        except (ImportError, KeyError, OSError):
            me = ""
        try:
            names |= set(os.listdir("/home"))
        except OSError:
            pass
        names -= {me, ""}
        GROUPS["accounts"] = re.compile(r"(?<![^\W_])(?:%s)(?![^\W_])" % "|".join(map(re.escape, sorted(names))), re.I) if names else None
    return GROUPS["accounts"]


def looks_random(s):
    """Whether one word of a unit name looks like an id or a token rather than a word."""
    flips = lambda kinds: sum(a != b for a, b in zip(kinds, kinds[1:]))
    return bool(re.search(r"\d{4}", s) or re.fullmatch(r"(?=.*\d)[0-9a-f]{8,}|[0-9a-f]{12,}", s, re.I)
                or len(s) >= 8 and flips([c.isdigit() for c in s]) >= 3
                or len(s) >= 12 and s.isascii() and flips([c.isupper() for c in s]) >= 6
                or len(s) > 24 and s.isascii())


def unit_name(s):
    """The part of a unit's name that is a name: without the instance after "@", cut at the first
    character no name has (a space, a slash, a quote ...), and before a path, another person's
    account name or anything that looks like a token."""
    import unicodedata
    s = s.split("@")[0]
    s = s[:next((i for i, c in enumerate(s) if c not in "-_.:+\u2026" and unicodedata.category(c)[0] not in "LMN"), None)]
    for rx in (PATH_IN_UNIT, other_accounts()):
        m = rx and rx.search(s)
        if m:
            s = s[:m.start()]
    out, words = "", re.split(r"([-_.:+])", s)
    for word, sep in zip(words[::2], words[1::2] + [""]):
        if word.lower() in TOKEN_STARTS and sep or looks_random(word):
            break
        out += word + sep
        if word.lower() in SECRET_WORDS:
            break
    out = out.strip("-_.:+")
    return (out if len(out) <= NAME_MAX else out[:NAME_MAX - 1].rstrip("-_.:+\u2026") + "\u2026") or "a"


def ssh_name(host):
    """"ssh from <machine>" for a valid address or a machine this one knows, else SSH_UNKNOWN."""
    host = host.strip().strip("[]").split("%")[0]
    try:
        ip = ipaddress.ip_address(host)
        return "ssh from " + machine_name(str(getattr(ip, "ipv4_mapped", None) or ip))
    except ValueError:
        machine_name(host)  # reads Tailscale's list if it is not there yet
        return "ssh from " + host if host in GROUPS["names"].values() else SSH_UNKNOWN


def clean_owner(who):
    """An owner id as it may be stored and shown; the way back in for names stored by older versions."""
    if not who.startswith(OTHER) or who[len(OTHER):] in GROUP_NAMES:
        return who
    name = who[len(OTHER):]
    if name.startswith("ssh from "):
        name = ssh_name(name[len("ssh from "):])
    elif name.endswith(" service"):
        name = unit_name(name[:-len(" service")]) + " service"
    elif name == "root's programs":
        name = "the system"
    elif name.endswith("'s programs"):
        name = "another user's programs"
    elif name == "programs of an unknown user":
        name = "rest"
    else:
        name = unit_name(name[:-len(" app")] if name.endswith(" app") else name) + " app"
    return OTHER + name


def add_lists(a, b):
    return [(a[i] if i < len(a) else 0) + (b[i] if i < len(b) else 0) for i in range(max(len(a), len(b)))]


def clean_points(pts):
    """Stored samples with clean owner names; what gets the same name is added up."""
    names, out = {}, []
    for p in pts:
        if not (isinstance(p, list) and len(p) == 2 and isinstance(p[1], dict)):
            continue
        by = {}
        for who, v in p[1].items():
            if isinstance(v, list) and all(isinstance(x, (int, float)) for x in v):
                if who not in names:
                    names[who] = clean_owner(who)
                who = names[who]
                by[who] = add_lists(by[who], v) if who in by else v
        out.append([p[0], by])
    return out


def machine_name(addr):
    """The machine behind a valid address (see ssh_name), from Tailscale's own list; else the address."""
    if addr not in GROUPS["names"].values() and addr not in GROUPS["names"] and time.time() - GROUPS["names_at"] > 600 and shutil.which("tailscale"):
        GROUPS["names_at"] = time.time()
        try:
            rc, out, _ = run_cmd(["tailscale", "status", "--json"], 3)
            d = json.loads(out) if rc == 0 else {}
            for p in [d.get("Self") or {}, *(d.get("Peer") or {}).values()]:
                name = (p.get("DNSName") or "").split(".")[0] or p.get("HostName") or ""
                name = name if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,62}", name) else ""
                for ip in (p.get("TailscaleIPs") or []) if name else []:
                    GROUPS["names"][ip] = name
        except (RuntimeError, ValueError, AttributeError):
            pass
    return GROUPS["names"].get(addr) or addr


def session_remote(n):
    """The remote host of a login session (sshd tells logind), or "" for a local one."""
    if n not in GROUPS["sessions"]:
        host = ""
        try:
            rc, out, _ = run_cmd(["loginctl", "show-session", n, "-p", "RemoteHost", "--value"], 3)
            host = out.strip() if rc == 0 else ""
        except (RuntimeError, OSError):
            pass
        while len(GROUPS["sessions"]) > 500:
            GROUPS["sessions"].pop(next(iter(GROUPS["sessions"])))
        GROUPS["sessions"][n] = host
    return GROUPS["sessions"][n]


def proc_uid(pid):
    try:
        with open(f"/proc/{pid}/status") as fh:
            return int(next(l for l in fh if l.startswith("Uid:")).split()[1])
    except (OSError, StopIteration, ValueError, IndexError):
        return None


def user_programs(uid):
    if uid is None:
        return "rest"  # it ended while being read
    return "your other programs" if uid == os.getuid() else "the system" if uid == 0 else "another user's programs"


def cgroup_of(pid):
    """The cgroup of a process down to its innermost systemd unit, as in /sys/fs/cgroup (readable
    for other users' processes too); "" when it is in no unit."""
    try:
        with open(f"/proc/{pid}/cgroup", encoding="utf-8", errors="replace") as fh:
            lines = [l.rstrip("\n").split(":", 2) for l in fh]
    except OSError:
        return ""
    parts = next((l[2] for l in lines if len(l) == 3 and (l[0] == "0" or l[1] == "name=systemd")), "").split("/")
    while parts and not parts[-1].endswith((".service", ".scope")):
        parts.pop()
    return "/".join(parts)


def unit_of(cgroup):
    """The unit's name with systemd's escapes read (\\xe5\\xaf\\x86: the bytes of one character)."""
    return re.sub(r"(?:\\x[0-9a-fA-F]{2})+", lambda m: bytes.fromhex(m[0].replace("\\x", "")).decode("utf-8", "replace"), cgroup.split("/")[-1])


def unit_group(unit):
    """The group a unit names by itself, or None when its processes have to say."""
    m = re.fullmatch(r"session-(\w+)\.scope", unit)
    if m:
        return ssh_name(session_remote(m[1])) if session_remote(m[1]) else None
    if unit.endswith(".service") and not unit.startswith("user@"):
        return unit_name(unit[:-len(".service")]) + " service"
    if re.match(r"(docker|cri-containerd|crio|libpod)-", unit):
        return "containers"
    m = re.fullmatch(r"app-(?:[a-z]+-)?(.+?)-\d+\.scope", unit, re.S)
    return unit_name(m[1]) + " app" if m else None


def group_of(p, by_pid, unit):
    """The name of the group a process that is no agent's belongs to."""
    chain, q = [], p
    while q is not None and q not in chain and len(chain) < 40:
        chain.append(q)
        q = by_pid.get(q["ppid"])
    for a in chain:  # Tailscale's own ssh names the peer in the process it starts per connection
        m = a["comm"] == "tailscaled" and " be-child " in a["cmd"] + " " and re.search(r"--remote-ip=(\S+)", a["cmd"])
        if m:
            return ssh_name(m[1])
        up = GROUPS["procs"].get((a["pid"], round(a["start"], 2)))
        if a is not p and up and up[0].startswith("ssh "):
            return up[0]
    named = unit_group(unit)
    if named and named.startswith("ssh "):
        return named
    if unit == "tailscaled.service" and p["comm"] != "tailscaled":  # its ssh connection has ended
        return SSH_UNKNOWN
    if any(a["comm"].startswith("sshd") for a in chain[1:]) and not p["comm"].startswith("sshd"):
        return SSH_UNKNOWN
    uid = proc_uid(p["pid"])
    if uid == os.getuid() and any(a["comm"] == "claude" for a in chain):
        return "your other Claude sessions"
    if named:
        return named
    if p["pid"] == 2 and not p["cmd"] or p["ppid"] == 2 and not p["cmd"]:
        return "the system"
    return user_programs(uid)


def group_all(procs):
    """{process key: group name}. A name is kept once the process is 15 s old: a login moves its
    processes to their session just after they start. A process of a closed ssh connection keeps
    the name it had while the connection was open."""
    by_pid, now, known = {p["pid"]: p for p in procs.values()}, time.time(), GROUPS["procs"]
    for key in [k for k in known if k not in procs]:
        del known[key]
    for key, p in sorted(procs.items(), key=lambda kv: kv[1]["start"]):  # parents first
        old = known.get(key)
        if old and (old[1] or old[0].startswith("ssh from ")):
            continue
        known[key] = (group_of(p, by_pid, unit_of(p["cg"])), now - p["start"] > 15)
    return {k: v[0] for k, v in known.items()}


def fold_other(agg, size, add, split):
    """Keep the OTHER_MAX largest "other:" groups (size(v): share of the machine) and add the others
    up in "other:rest". A folded group that has the graphics card open stays by name with no load,
    so the page can say who has it: split(v) gives (its load, that remainder or None)."""
    ids = sorted((w for w in agg if w.startswith(OTHER) and w != OTHER + "rest"), key=lambda w: size(agg[w]), reverse=True)
    for i, w in enumerate(ids):
        if i >= OTHER_MAX or size(agg[w]) < 0.002:  # under 0.2 % of the machine: not worth a row
            load, holder = split(agg.pop(w))
            agg[OTHER + "rest"] = add(agg[OTHER + "rest"], load) if OTHER + "rest" in agg else load
            if holder:
                agg[w] = holder


def is_other(who):
    return who == "other" or who.startswith(OTHER)


# ---- CPU of processes that live shorter than a sample ----
# A process that started and ended between two samples is never seen. Its time is in its parent's
# count of ended children (kids), in its unit's cpu.stat and in the machine's /proc/stat. Each is
# used only for what the finer one before it did not explain, so nothing counts twice.

def read_busy():
    """CPU seconds the machine has worked since boot: no idle time, no wait for disks, and not what a
    virtual machine's host took away."""
    try:
        with open("/proc/stat") as fh:
            v = [int(x) for x in fh.readline().split()[1:]]
        return (v[0] + v[1] + v[2] + v[5] + v[6]) / CLK
    except (OSError, ValueError, IndexError):
        return None


def read_cgroups(paths):
    """{cgroup: CPU seconds of everything that ever ran in it}; cgroup v2 only, else {}."""
    out = {}
    for path in paths:
        try:
            with open(f"/sys/fs/cgroup{path}/cpu.stat") as fh:
                out[path] = int(fh.readline().split()[1]) / 1e6
        except (OSError, ValueError, IndexError):
            pass
    return out


def snapshot():
    """One reading of all counters, close together: the processes (with their cgroup), units and machine."""
    try:
        with open("/proc/uptime") as fh:
            up = float(fh.read().split()[0])
    except (OSError, ValueError):
        up = 0.0
    snap = {"t": time.time(), "up": up, "busy": read_busy(), "procs": read_procs()}
    known = GROUPS["procs"]
    old = (USE["prev"] or {}).get("procs", {})
    for key, p in snap["procs"].items():
        p["cg"] = old[key]["cg"] if key in old and known.get(key, ("", False))[1] else cgroup_of(p["pid"])
    snap["cgs"] = read_cgroups({p["cg"] for p in snap["procs"].values() if p["cg"]})
    return snap


def cpu_spent(snap, prev):
    """[(key of a live process, None or the key of an ended one, CPU seconds since `prev`)]: what each
    live process used, and what its ended children used beyond what `prev` already counted of them.
    That goes to the children `prev` knew (second key), else to the process that waited for them."""
    procs, was = snap["procs"], prev["procs"]
    was_pid = {k[0]: k for k in was}
    counted, heirs = {}, {}
    def up_from(key):  # the nearest ancestor that still runs, as the tree was at `prev`
        seen = set()
        while key is not None and key not in seen:
            seen.add(key)
            key = was_pid.get(was[key]["ppid"]) if key in was else None
            if key in procs:
                return key
        return None
    for key, p in was.items():
        if key not in procs:
            top = up_from(key)
            if top:
                counted[top] = counted.get(top, 0) + p["ticks"] + p["kids"]
                heirs.setdefault(top, []).append(key)
    out = []
    for key, p in sorted(procs.items(), key=lambda kv: kv[1]["up"], reverse=True):  # children before parents
        old = was.get(key)
        if not old:
            if p["up"] < prev["up"] - 0.1:
                continue  # older than `prev`, only not readable then
            old = {"ticks": 0, "kids": 0}
        out.append((key, None, max(0, p["ticks"] - old["ticks"]) / CLK))
        kids = p["kids"] - old["kids"] - counted.get(key, 0)
        if kids > 0:
            for h in heirs.get(key) or [None]:
                out.append((key, h, kids / CLK / len(heirs.get(key) or [None])))
        elif kids < 0:  # its parent had ended too: another ancestor waited for it
            top = up_from(key)
            if top:
                counted[top] = counted.get(top, 0) - kids
    return out


def cpu_unseen(snap, prev, used):
    """{group: CPU seconds} for work in a unit that no process explains; `used`: {cgroup: explained seconds}."""
    out, used = {}, dict(used)
    for cg in sorted(snap["cgs"], key=len, reverse=True):  # units inside another unit first
        if cg not in prev["cgs"]:
            continue
        gap = snap["cgs"][cg] - prev["cgs"][cg] - used.get(cg, 0)
        name = unit_group(unit_of(cg)) if gap > 0 else None
        if name:
            out[name] = out.get(name, 0) + gap
            used[cg] = used.get(cg, 0) + gap
        outer = max((o for o in snap["cgs"] if cg.startswith(o + "/")), key=len, default=None)
        if outer:
            used[outer] = used.get(outer, 0) + used.get(cg, 0)
    return out


PMON = {"off_until": 0.0}


def parse_pmon(out):
    """{pid: % of the card} from `nvidia-smi pmon -c 1 -s u`; rows without a figure are left out."""
    col, got = {}, {}
    for line in out.splitlines():
        f = line.split()
        if line.startswith("#"):
            if "pid" in f:
                col = {name: i for i, name in enumerate(f[1:])}
        elif {"pid", "sm"} <= col.keys() and len(f) > max(col["pid"], col["sm"]) and f[col["pid"]].isdigit() and f[col["sm"]].isdigit():
            pid = int(f[col["pid"]])
            got[pid] = got.get(pid, 0) + int(f[col["sm"]])
    return got


def gpu_ask(name, args):
    """What nvidia-smi last said to this question, and asks it again: through the guard (GPU_SH), so
    one at a time and without waiting for a card that hangs."""
    return run_cmd(["sh", "-s"], 8, stdin=GPU_SH + f"gpu_start {name} {args}\nsleep 1\ngpu_read {name}\n")[1]


def gpu_use():
    """Use per program where the driver tells it (native Linux; not under WSL). Asked again after
    10 minutes when it had nothing to say."""
    if time.time() < PMON["off_until"]:
        return {}
    try:
        out = gpu_ask("pmon", "pmon -c 1 -s u")
    except RuntimeError:
        out = ""
    got = parse_pmon(out)
    if not got and "graphics card" not in out:  # (no answer yet is not a "no")
        PMON["off_until"] = time.time() + 600
    return got


def gpu_procs():
    """{pid: (GPU memory in MiB or None, % of the card or None)} of the programs that have the card
    open, from nvidia-smi, or {} with no NVIDIA GPU."""
    try:
        out = gpu_ask("apps", "--query-compute-apps=pid,used_memory --format=csv,noheader,nounits")
    except RuntimeError:
        return {}
    got = {}
    for line in out.splitlines():
        p = [x.strip() for x in line.split(",")]
        if len(p) == 2 and p[0].isdigit():
            got[int(p[0])] = float(p[1]) if re.fullmatch(r"\d+(?:\.\d+)?", p[1]) else None
    use = gpu_use() if got else {}
    return {pid: (mem, use.get(pid)) for pid, mem in got.items()}


def shared_checkout():
    """The main checkout this server's plugin folder belongs to (a worktree names it in its .git file)."""
    g = HERE / ".git"
    try:
        if g.is_file():
            m = re.match(r"gitdir:\s*(.+?)/\.git/worktrees/", g.read_text())
            if m:
                return m.group(1)
    except OSError:
        pass
    return str(HERE)


def broad_dir(d, wide):
    """A folder many things run in: short paths (/mnt/c, /home/user), system folders, the home,
    hidden folders, the
    home, session and shared plugin folders with everything above them, and anything inside the shared one."""
    parts = d.strip("/").split("/")
    if parts[0] == "mnt":  # a mounted drive (/mnt/c): counted from its root, so /mnt/c/Users/name is broad too
        parts = parts[2:] or ["mnt"]
    if len(parts) < 3 or parts[0] in ("tmp", "usr", "etc", "proc", "dev", "var", "opt", "run") or any(x.startswith(".") for x in parts):
        return True  # also hidden folders (~/.claude, ~/.cache, ~/.ssh): shared settings and caches
    return any(w == d or w.startswith(d + "/") for w in wide["above"]) or any(d == w or d.startswith(w + "/") for w in wide["inside"])


def own_dirs(prints, cwd=None):
    """Folder -> agent, for folders one agent alone works in: its tool calls named it (or something
    inside it) at least 3 times and no other agent's did, and the folder still exists (a removed
    worktree's folder is no one's). Broad folders (see broad_dir) belong to no one."""
    wide = {"above": [str(HOME)] + ([cwd] if cwd else []), "inside": [shared_checkout()]}
    names = {}  # folder -> {agent: calls naming it or something inside it}
    for aid, fp in prints.items():
        for d, n in fp["dirs"].items():
            parts = d.strip("/").split("/")
            for i in range(len(parts), 0, -1):
                up = "/" + "/".join(parts[:i])
                names.setdefault(up, {})
                names[up][aid] = names[up].get(aid, 0) + n
    out = {}
    for d, by in names.items():
        if len(by) == 1 and next(iter(by.values())) >= 3 and not broad_dir(d, wide) and os.path.isdir(d):
            out[d] = next(iter(by))
    return out


SECRET_RX = [
    (re.compile(r"((?<![\w/.])--?[\w-]*(?:key|token|secret|passw(?:or)?d|pass|auth|cred)[\w-]*[= ])\S+", re.I), r"\1***"),
    (re.compile(r"\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|CRED)[A-Z0-9_]*=)\S+"), r"\1***"),
    (re.compile(r"(Bearer|Basic|token)\s+\S+", re.I), r"\1 ***"),
    (re.compile(r"(://[^/\s:@]+:)[^@\s/]+@"), r"\1***@"),  # user:password@ in a URL
    (re.compile(r"\b(?:sk|pk|ghp|gho|xox[abp])[-_][\w-]{10,}"), "***"),
    (re.compile(r"[A-Fa-f0-9]{32,}|(?=[\w+-]*\d)(?=[\w+-]*[A-Za-z])[\w+-]{32,}={0,2}"), "***"),  # long hex or base64 runs (letters and digits)
]


def redact(cmd):
    """A command line with anything that looks like a secret replaced by ***."""
    for rx, to in SECRET_RX:
        cmd = rx.sub(to, cmd)
    return cmd


SHELL_CMD = re.compile(r"^(?:\S*/)?(?:bash|sh|zsh|dash)\s+(?:-\S+\s+)*-c\s")
TRIED = set()  # (pid, start) of shells whose command line matched no Bash call: not tried again


def owner_of(p, by_pid, prints, dirs, owner, mine_claude):
    """The agent a process belongs to, or 'claude' (this session's Claude Code), or 'other'."""
    key = (p["pid"], round(p["start"], 2))
    if key in owner:  # once known it stays, also after its parent ended and it was reparented
        return owner[key]
    who = None
    if who is None and p["cmd"] and key not in TRIED and SHELL_CMD.match(p["cmd"]):
        TRIED.add(key)
        flat = SHELL_NORM.sub(" ", p["cmd"])
        for aid, fp in prints.items():
            for c in fp["bash"]:
                if c["t0"] is None or p["start"] < c["t0"] - 5 or (c["t1"] is not None and p["start"] > c["t1"] + 5):
                    continue
                cmd = SHELL_NORM.sub(" ", c["cmd"]).strip()
                if len(cmd) >= 6 and cmd[:300] in flat:
                    who = aid
                    break
            if who:
                break
    if who is None:  # what an agent's command started belongs to that agent
        parent = by_pid.get(p["ppid"])
        if parent is not None and parent is not p and parent["start"] <= p["start"] + 1:
            up = owner.get((parent["pid"], round(parent["start"], 2)))
            if up is None and parent["pid"] in mine_claude:
                up = "claude"
            if up is not None:
                who = up
    if who is None and p["cwd"]:  # a process no command explains (started detached, say): by its folder
        d = p["cwd"]
        while d and d != "/" and who is None:
            who = dirs.get(d)
            d = d.rsplit("/", 1)[0]
    if who is None and p["pid"] in mine_claude:
        who = "claude"
    if who is not None:
        owner[key] = who
    return who or "other"


def own_claude(sid, by_pid):
    """The pids of this session's Claude Code by its own note (~/.claude/sessions/<pid>.json), so it is
    known before any agent ran a command; without the note it is found by the shells it starts."""
    out = set()
    for pid, p in by_pid.items():
        if p["comm"] == "claude":
            try:
                if json.loads((HOME / ".claude" / "sessions" / f"{pid}.json").read_text()).get("sessionId") == sid:
                    out.add(pid)
            except (OSError, ValueError, AttributeError):
                pass
    return out


def sample_use():
    """One process sample: per owner its CPU % (100 = one core), memory, process count and GPU."""
    sid = DEFAULT
    paths = session_agents(sid)
    prints = {aid: fold(p, Footprint) for aid, p in paths.items()}
    dirs = own_dirs(prints, session_cwd(sid))
    snap = snapshot()
    procs, now = snap["procs"], snap["t"]  # when the ticks were read: the commands below take a while
    gpu = gpu_procs()
    groups = group_all(procs)
    with USE["lock"]:
        prev, owner = USE["prev"], USE["owner"]
        dt_ = now - prev["t"] if prev else 0
        owner = {k: v for k, v in owner.items() if k in procs}  # ended processes are forgotten
        TRIED.intersection_update(procs)
        # This session's Claude Code: the parent of the shells its agents' commands run in.
        by_pid = {p["pid"]: p for p in procs.values()}
        mine_claude = own_claude(sid, by_pid)
        order = sorted(procs.values(), key=lambda p: p["start"])  # parents before children
        for _ in range(2):  # a second pass: a shell found in pass one names its Claude Code
            for p in order:
                owner_of(p, by_pid, prints, dirs, owner, mine_claude)
            for (pid, st), who in owner.items():
                par = by_pid.get(by_pid[pid]["ppid"]) if pid in by_pid else None
                if who != "claude" and par and par["comm"] in ("claude", "node") and "claude" in par["cmd"]:
                    mine_claude.add(par["pid"])
        for key, p in procs.items():
            who = owner_of(p, by_pid, prints, dirs, owner, mine_claude)
            p["who"] = OTHER + groups[key] if who == "other" else who
        agg, cpu, used = {}, {}, {}
        of = lambda who: agg.setdefault(who, {"cpu": 0.0, "rss": 0, "n": 0, "gpuMem": 0.0, "gpuProcs": 0, "top": []})
        if dt_ > 0:
            for key, ended, sec in cpu_spent(snap, prev):
                p = prev["procs"][ended] if ended else procs[key]
                of(p["who"])["cpu"] += 100 * sec / dt_
                used[p["cg"]] = used.get(p["cg"], 0) + sec
                if p["who"] == procs[key]["who"]:
                    cpu[key] = cpu.get(key, 0) + 100 * sec / dt_
            for name, sec in cpu_unseen(snap, prev, used).items():
                of(OTHER + name)["cpu"] += 100 * sec / dt_
            if snap["busy"] is not None and prev["busy"] is not None:  # the groups add up to the machine
                total, seen = 100 * max(0, snap["busy"] - prev["busy"]) / dt_, sum(a["cpu"] for a in agg.values())
                if seen > total:  # by a little: the counters are not read at the same instant
                    for a in agg.values():
                        a["cpu"] *= total / seen
                else:
                    of(OTHER + "rest")["cpu"] += total - seen
        for key, p in procs.items():
            who, a, c = p["who"], of(p["who"]), cpu.get(key, 0.0)
            a["rss"] += p["rss"]
            a["n"] += 1
            if p["pid"] in gpu:
                a["gpuProcs"] += 1
                a["gpuMem"] += gpu[p["pid"]][0] or 0
                if gpu[p["pid"]][1] is not None:
                    a["gpuUse"] = a.get("gpuUse", 0) + gpu[p["pid"]][1]
            if who != "claude" and not is_other(who) and (c >= 1 or p["rss"] >= 200e6 or p["pid"] in gpu):
                a["top"].append([round(c, 1), p["rss"], redact(p["cmd"] or p["comm"])[:120]])  # command lines only of the team's own work
        cores, mem = 100 * (os.cpu_count() or 1), mem_total() or 1
        none = {"cpu": 0.0, "rss": 0, "n": 0, "gpuMem": 0.0, "gpuProcs": 0, "top": []}
        fold_other(agg, lambda a: a["cpu"] / cores + a["rss"] / mem,
                   lambda a, b: {**a, **{k: a[k] + b[k] for k in ("cpu", "rss", "n")}},
                   lambda a: ({**none, "cpu": a["cpu"], "rss": a["rss"], "n": a["n"]}, {**a, "cpu": 0.0, "rss": 0, "n": 0} if a["gpuProcs"] else None))
        for a in agg.values():
            a["cpu"] = round(a["cpu"], 1)
            a["top"] = sorted(a["top"], key=lambda x: (-x[0], -x[1]))[:5]
            if not a["top"]:
                del a["top"]
        USE["prev"] = {**snap, "procs": {k: {x: p[x] for x in ("ppid", "ticks", "kids", "cg", "who")} for k, p in procs.items()}}
        USE["owner"] = owner
        if dt_ > 0:  # the first sample has no CPU figures yet
            USE["now"] = {"t": now, "agents": agg, "gpuSeen": bool(gpu)}
            USE["hist"].append([round(now, 1), {w: [a["cpu"], round(a["rss"] / 1e6), a["gpuProcs"], *([a["gpuUse"]] if "gpuUse" in a else [])] for w, a in agg.items()}])
            del USE["hist"][:-USE_HIST_MAX]
            USE["seq"] += 1


TRIM = {"at": 0.0}


def malloc_trim():
    """Give freed heap back to the system (glibc only; elsewhere nothing). Each request thread
    parses large log lines in its own malloc arena, and the freed space stayed with the process:
    270 MB after a day for about 3 MB of live data. Trimming brings it back to 50-75 MB."""
    if LIBC is not None:
        try:
            before = rss_mb()
            LIBC.malloc_trim(0)
            if not USE.get("trimmed"):  # said once in the server's log, so a test can see it runs
                USE["trimmed"] = True
                print(f"malloc_trim: {before} MB -> {rss_mb()} MB", file=sys.stderr, flush=True)
        except Exception:
            pass


def rss_mb():
    try:
        with open("/proc/self/statm") as fh:
            return int(fh.read().split()[1]) * PAGE_SIZE // 1048576
    except (OSError, ValueError, IndexError):
        return None


def use_loop():
    try:
        hist_load()  # the samples saved before a restart
    except Exception:
        pass
    while True:
        t0 = time.time()
        try:
            if os.path.isdir("/proc") and DEFAULT:
                sample_use()
        except Exception as err:  # one bad sample must not end the sampling
            USE["error"] = f"{type(err).__name__}: {err}"[:300]
        if USE["seq"] % 6 == 0 and time.time() - TRIM["at"] > 5:  # about once a minute, also with no requests
            TRIM["at"] = time.time()
            malloc_trim()
        time.sleep(1.0 if USE["now"] is None else max(1.0, PROC_EVERY - (time.time() - t0)))  # CPU needs two samples: the second after 1 s


def use_start():
    with USE["lock"]:
        if USE["thread"] is None:
            USE["thread"] = threading.Thread(target=use_loop, daemon=True)
            USE["thread"].start()


def usage_view(sid, hist=False, after=None, before=None, step=None):
    """Per agent: Claude tokens (all, last hour, and when hist all tokens per quarter of an hour
    [start, tokens], over the whole session whatever [after, before) is) and, while the sampler runs, its processes now and (hist) the samples in [after,
    before), averaged over `step` seconds when given; plus 'claude' and 'other:<group>' (older
    samples: one 'other')."""
    paths = session_agents(sid)
    now = time.time()
    agents = {}
    for aid, p in paths.items():
        fp = fold(p, Footprint)
        a = {"tokens": tokens_of(fp["usage"]), "hour": tokens_of(fp["usage"], now - 3600)}
        if hist:
            b = {}  # quarters: every time zone's clock hours are made of whole ones
            for u in fp["usage"]:
                q = int(u[0] // 900 * 900)
                b[q] = b.get(q, 0) + sum(u[1:5])
            a["quarters"] = sorted(b.items())
        agents[aid] = a
    with USE["lock"]:
        cur = USE["now"] if sid == DEFAULT else None
        out = {"agents": agents, "now": now, "procs": cur, "procEvery": PROC_EVERY, "error": USE.get("error"),
               "note": "Tokens are exact, from the logs. Processes are an estimate: matched to an agent by working folder or by the command it ran."}
        if hist and sid == DEFAULT and (cur is not None or USE["hist"]):  # the saved samples also before the first new one
            lo, hi = after or 0, before or float("inf")
            pts = [h for h in USE["hist"] if lo <= h[0] < hi]
            out["procHist"] = avg_samples(pts, step) if step and step > PROC_EVERY else pts
            out["cpus"], out["memTotal"] = os.cpu_count() or 1, mem_total()
    return out


def avg_samples(pts, step):
    """Process samples averaged per `step` seconds: [bin start, {who: [cpu, MB, GPU processes, % of
    the card where known]}]. The groups of "other" are folded again: each sample had its own largest."""
    bins = {}
    for t, by in pts:
        k = int(t // step * step)
        b = bins.setdefault(k, [0, {}])
        b[0] += 1
        for who, v in by.items():
            acc = b[1].setdefault(who, [0.0] * len(v))
            acc += [0.0] * (len(v) - len(acc))
            for i, x in enumerate(v):
                acc[i] += x
    cores, mb = 100 * (os.cpu_count() or 1), (mem_total() or 1e6) / 1e6
    for n, by in bins.values():
        fold_other(by, lambda a: a[0] / n / cores + a[1] / n / mb, add_lists,
                   lambda a: ([a[0], a[1], 0], [0, 0, *a[2:]] if a[2] else None))
    return [[k, {w: [round(a[0] / n, 1), round(a[1] / n), *(round(x / n, 1) for x in a[2:])] for w, a in by.items()}] for k, (n, by) in sorted(bins.items())]


def mem_total():
    try:
        with open("/proc/meminfo") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return None


# ---- Resources from the command line: the resources_scan and resources_edit tools run these ----

def ssh_try(target, timeout=12):
    try:
        rc, out, err = run_cmd(["ssh", *SSH_OPTS, target, "echo team-kit-ok; id -un; uname -sn; command -v nvidia-smi /usr/lib/wsl/lib/nvidia-smi 2>/dev/null | head -1"], timeout)
    except RuntimeError as x:
        return {"ok": False, "error": str(x)}
    lines = out.strip().splitlines()
    if rc == 0 and lines and lines[0] == "team-kit-ok":
        return {"ok": True, "user": lines[1] if len(lines) > 1 else "", "uname": lines[2] if len(lines) > 2 else "", "nvidia": len(lines) > 3}
    msg = ((err.strip().splitlines() or [f"exit {rc}"])[-1])[:200]
    if "Host key verification failed" in msg:  # BatchMode never accepts a new host key by itself
        msg += " (this machine's host key is not known yet: the person can connect once by hand, `ssh <target>`, to accept it)"
    return {"ok": False, "error": msg}


def resources_scan(cwd):
    """Machines this one might use, each with a BatchMode ssh test: Tailscale peers, ~/.ssh/config
    hosts, ssh user@host targets from the shell history, and local-network neighbours with port 22
    open. Reads and connects only; adds nothing."""
    import socket
    from concurrent.futures import ThreadPoolExecutor
    cands, notes = {}, []

    def add(host, via, user=None, **info):
        host = host.strip().rstrip(".")
        if not host or "@" in host or not SSH_TARGET.match(host):
            return
        c = cands.setdefault(host.lower(), {"host": host, "via": [], "users": []})
        if via not in c["via"]:
            c["via"].append(via)
        if user and user not in c["users"] and SSH_TARGET.match(user):
            c["users"].append(user)
        for k, v in info.items():
            c.setdefault(k, v)

    ts_bin = shutil.which("tailscale")
    if ts_bin:
        try:
            rc, out, err = run_cmd([ts_bin, "status", "--json"], 10)
            d = json.loads(out) if rc == 0 else {}
            if rc != 0:
                notes.append(f"tailscale status: {(err or out).strip()[:120]}")
            for p in (d.get("Peer") or {}).values():
                name = (p.get("DNSName") or "").split(".")[0] or p.get("HostName") or ""
                add(name, "tailscale", os=p.get("OS"), online=bool(p.get("Online")))
        except (RuntimeError, ValueError) as x:
            notes.append(f"tailscale: {x}")
    else:
        notes.append("tailscale: not installed")
    try:
        hosts = []
        for line in (HOME / ".ssh" / "config").read_text(errors="replace").splitlines():
            m = re.match(r"\s*(\w+)\s*[= ]\s*(.*?)\s*$", line)
            if not m:
                continue
            k, v = m.group(1).lower(), m.group(2)
            if k == "host":
                hosts = [h for h in v.split() if not any(ch in h for ch in "*?!")]
                for h in hosts:
                    add(h, "ssh-config")
            elif k == "match":
                hosts = []
            elif k == "user":
                for h in hosts:
                    add(h, "ssh-config", v)
    except OSError:
        pass
    for hist in (HOME / ".bash_history", HOME / ".zsh_history"):
        try:
            text = hist.read_text(errors="replace")[-2_000_000:]
        except OSError:
            continue
        for m in re.finditer(r"(?:^|[;&|\s:])ssh\s+(?:-\S+\s+)*?([A-Za-z0-9._-]+)@([A-Za-z0-9][A-Za-z0-9._-]*)", text, re.M):
            add(m.group(2), "shell-history", m.group(1))
    try:  # neighbours on the local network that answer on port 22
        rc, out, _ = run_cmd(["ip", "neigh"], 5)
        ips = [l.split()[0] for l in out.splitlines() if re.search(r"REACHABLE|STALE|DELAY", l) and re.fullmatch(r"[\d.]+", l.split()[0])]

        def port22(ip):
            try:
                with socket.create_connection((ip, 22), timeout=1):
                    return ip
            except OSError:
                return None
        with ThreadPoolExecutor(16) as ex:
            for ip in filter(None, ex.map(port22, ips[:64])):
                add(ip, "local-network")
    except RuntimeError:
        pass
    # The users to try: the candidate's own; else the users seen for other machines, then this user.
    me = os.environ.get("USER") or os.environ.get("LOGNAME") or ""
    seen_users = []
    for c in cands.values():
        seen_users += [u for u in c["users"] if u not in seen_users]
    fallback = seen_users + ([me] if me and me not in seen_users else [])
    srcs, _ = res_sources(cwd)
    have = {s["ssh"].split("@")[-1].lower(): s["name"] for s in srcs if s.get("ssh")}
    jobs = []
    for c in cands.values():
        if c["host"].lower() in have:
            c["already"] = have[c["host"].lower()]
        if c.get("online") is False:
            c["ssh"] = {"ok": False, "error": "offline in Tailscale: not tried"}
        elif c.get("os") in ("windows", "android", "iOS"):
            c["ssh"] = {"ok": False, "error": f"{c['os']}: not tried"}
        else:
            jobs.append((c, (c["users"] or fallback or [None])[:4]))

    def test(job):
        c, users = job
        tried, r = [], {"ok": False, "error": "not tried"}
        for u in users:
            r = ssh_try(f"{u}@{c['host']}" if u else c["host"])
            tried.append(u or "(default)")
            if r["ok"]:
                return c, {**r, "target": f"{r.get('user') or u}@{c['host']}", "tried": tried}
        return c, {**r, "tried": tried}
    with ThreadPoolExecutor(12) as ex:
        for c, r in ex.map(test, jobs):
            c["ssh"] = r
    out = sorted(cands.values(), key=lambda c: (not c.get("ssh", {}).get("ok"), c["host"].lower()))
    return {"candidates": out, "notes": notes, "file": str(res_dirs(cwd).get("project") or res_dirs(cwd)["personal"]) + "/" + RES_FILE,
            "next": "Nothing was added. Ask the person which of the machines that answer to add; add each with resources_edit."}


def resources_edit(cwd, req):
    """Adds or removes one entry in resources.json: the start folder's (default) or the personal one."""
    action = req.get("action")
    dirs = res_dirs(cwd)
    scope = req.get("scope") or "project"
    if scope not in ("project", "personal"):
        return {"ok": False, "error": f"unknown scope {scope!r}: use project (the start folder, the default) or personal (all projects)"}
    if scope not in dirs:
        return {"ok": False, "error": "this session runs in the home folder, which has no project folder. Ask the person whether it should "
                                      "apply to all their projects; if so, call again with scope personal (~/.claude/team-kit/resources.json)"}
    d = dirs[scope]
    f = d / RES_FILE
    entries, data, err = read_res_file(f)
    if err:
        return {"ok": False, "error": err + "; fix or remove the file first"}
    name = str(req.get("name") or req.get("ssh") or "").strip()
    if not name or len(name) > 60:
        return {"ok": False, "error": "name is required (at most 60 characters)"}
    key = lambda x: str(x.get("name") or x.get("ssh") or "")
    if action == "remove":
        left = [e for e in entries if key(e) != name]
        if len(left) == len(entries):
            hint = "; to hide a built-in, add it with disabled: true" if name in ("local", "claude") else ""
            return {"ok": False, "error": f"no entry named {name!r} in {f}{hint}"}
        write_json(f, {**data, "sources": left})
        return {"ok": True, "path": str(f), "removed": name}
    if action == "approve":  # an entry already in the project file (say, from a teammate's commit), unchanged
        same = [x for x in entries if key(x) == name]
        if not same:
            return {"ok": False, "error": f"no entry named {name!r} in {f}"}
        if len(same) > 1:
            return {"ok": False, "error": f"{len(same)} entries named {name!r} in {f}: remove all but one first"}
        e = same[0]
        # The call must name exactly what it approves, so the permission prompt shows it.
        for k in ("command", "ssh"):
            if str(req.get(k) or "").strip() != str(e.get(k) or "").strip():
                return {"ok": False, "error": f"approve must name exactly what is in the file: {k} there is "
                                              f"{json.dumps(e.get(k) or '')}, this call gave {json.dumps(req.get(k) or '')}. "
                                              "Show the person the entry and call again with the same command and ssh."}
        if scope != "project" or not needs_approval(e):
            return {"ok": True, "path": str(f), "approved": name, "note": "needs no approval: it runs nothing and logs in nowhere, or it is in the personal file"}
        approve(str(d), e)
        return {"ok": True, "path": str(f), "approved": name, "entry": e}
    if action != "add":
        return {"ok": False, "error": "action must be add, remove or approve"}
    e = {"name": name}
    for k in ("label", "ssh", "command", "note"):
        if isinstance(req.get(k), str) and req[k].strip():
            e[k] = req[k].strip()
    for k in ("local", "disabled"):
        if req.get(k) is True:
            e[k] = True
    if isinstance(req.get("every"), (int, float)) and not isinstance(req.get("every"), bool) and req["every"] >= 10:
        e["every"] = req["every"]
    if req.get("measure") not in (None, ""):
        if req["measure"] not in MEASURES:
            return {"ok": False, "error": "measure must be load (goes up and down under a cap) or budget (only fills until a reset or a top-up)"}
        if not e.get("command"):
            return {"ok": False, "error": "measure is for a service (command); a machine is always load"}
        e["measure"] = req["measure"]
    if req.get("net") not in (None, ""):
        net = net_max(req["net"])
        if not net:
            return {"ok": False, "error": 'net must be {"down_mbps": 500, "up_mbps": 100}: one or both, above 0, in Mbit/s'}
        if not e.get("ssh") or e.get("command"):
            return {"ok": False, "error": "net is for a machine reached over ssh; this computer's own is set on the page, in Settings, under Network"}
        e["net"] = {**{k: net[k] for k in ("down_mbps", "up_mbps") if net[k]}, "source": net["source"], "at": net["at"] or round(time.time())}
    kinds = [k for k in ("ssh", "command", "local", "disabled") if e.get(k)]
    if not (len(kinds) == 1 or kinds == ["ssh", "command"]):
        return {"ok": False, "error": "give one of: ssh (a machine), local: true (this machine), command (a service; with ssh it runs there), disabled: true (hide a built-in)"}
    if e.get("ssh") and not SSH_TARGET.match(e["ssh"]):
        return {"ok": False, "error": "ssh must be a plain user@host or host"}
    e["added_by"] = str(req.get("added_by") or "unknown")[:60]
    e["added_at"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    write_json(f, {**data, "sources": [x for x in entries if key(x) != name] + [e]})
    out = {"ok": True, "path": str(f), "entry": e}
    if scope == "project" and needs_approval(e):  # added through this tool, so the person allowed it
        approve(str(d), e)
    if e.get("ssh") and not e.get("command"):
        out["sshTest"] = ssh_try(e["ssh"])
    return out


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.stem}.", suffix=".tmp", dir=path.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    mask = os.umask(0); os.umask(mask)
    os.chmod(tmp, 0o666 & ~mask)
    os.replace(tmp, path)


PAGE = HERE / "orgchart.html"


CSS = HERE / "static" / "orgchart.css"


CODE_AT = Path(__file__).stat().st_mtime_ns  # of the code that runs: a newer file on disk counts once the server runs it


def version():
    """Changes whenever the server's or the page's code changes; the page reloads itself on a new one.
    Not the stylesheet: css_version() has its own event, and the page swaps it in place."""
    files = [PAGE, *sorted(f for f in (HERE / "static").rglob("*.*") if f != CSS)]  # static/: the page's scripts
    return str(hash((CODE_AT, *(f.stat().st_mtime_ns for f in files if f.exists()))))


def css_version():
    try:
        return str(CSS.stat().st_mtime_ns)
    except OSError:
        return ""
DEFAULT = None
PORT = None  # the port this server listens on, set at start
TABS = {"open": 0, "lock": threading.Lock(), "opened_at": 0.0}  # page tabs connected to /api/events


def own_server():
    """Whether this is the person's real server, not a test's or a helper's: only that one may open
    their browser. Not real: TK_NO_OPEN=1, code in a git worktree, a home folder other than the
    account's, or another projects folder than the one in it."""
    if os.environ.get("TK_NO_OPEN") == "1":
        return False
    try:  # in a worktree .git is a file that points into <repo>/.git/worktrees/ (a submodule's points into modules/)
        if "/worktrees/" in (HERE / ".git").read_text(errors="replace").replace("\\", "/"):
            return False
    except OSError:  # a folder (a clone), or none (an installed copy)
        pass
    try:
        import pwd
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    except (ImportError, KeyError):  # the account has no entry (some containers): nothing to compare with
        home = HOME.resolve()
    return HOME.resolve() == home and PROJECTS.resolve() == (home / ".claude" / "projects").resolve()


def open_page(sid, panel=None, view=None, host="127.0.0.1"):
    """Opens the page in the person's default browser when no tab shows this session; at most once per
    30 s, and only from their real server (own_server)."""
    if not own_server():
        return False
    with TABS["lock"]:
        if SEEN.get(sid, 0) > 0 or time.time() - TABS["opened_at"] < 30 or not PORT:
            return False
        TABS["opened_at"] = time.time()
    url = f"http://{'localhost' if host == 'localhost' else '127.0.0.1'}:{int(PORT)}/?id={re.sub(r'[^A-Za-z0-9_-]', '', sid or '')}" + (f"&panel={panel}" if panel in ("settings", "agents") else "") \
        + (f"&view={view}" if view in ("normal", "overview") else "")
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
VIEWS = {}  # session id -> {"seq", "agent"?, "view"?} (left out = leave as it is): what that session's page tabs should show; set by POST /api/view
# Screenshots the page takes of itself, per session: only a tab showing that session is asked.
SNAP = {"seqs": {}, "done": threading.Condition(), "file": None, "size": None}
TAB_HOSTS = {}  # (session id, host name in the address bar) -> number of those tabs
SEEN = {}  # session id -> number of page tabs showing it (connected to /api/events)
STARTED_M = time.monotonic()
STARTED = time.time()  # tabs reconnect in the first seconds after a (re)start
SHOTS = HOME / ".cache" / "team-kit" / "shots"


def resolve_view(sid, want):
    """'lead', 'close', an agent id, a role ('builder': its latest helper) or words from a task."""
    w = (want or "").strip().lower()
    if w in ("", "close", "none", "chart", "timeline"):
        return None, "the timeline alone (drawer closed)"
    if w in ("call", "voice", "voice call"):
        return "call", "Voice call"
    if w in ("lead", "main", "me"):
        return "lead", "Lead"
    if w in ("settings", "setup"):  # setup: the older name
        return "settings", "the Settings panel"
    if w in ("agents", "agent types"):
        return "agents", "the Agents view: every type of agent and its instructions"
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


# ---- The side window (the "pane"): a web page or the AI's own HTML beside the timeline ----
# The show_page tool sets it with POST /api/pane, the page shows it in a frame, and the person can
# minimise, resize or close it by hand. One pane per session, in a file of its own, so it survives
# a restart and any server that is asked about this session says the same.
#
# HTML is served under /pane/<key>/ with a CSP sandbox (no allow-same-origin): it runs in an origin
# of its own, also when opened directly, so it can't read /api/* or the write token.

PANE_DIR = HOME / ".cache" / "team-kit" / "panes"
PANE_HTML_MAX = 8 * 1024 * 1024
PANE_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals"
PANES = {}  # session id -> {"stamp": the state file's mtime, "rev", "pane", "closed"}; see pane_load
PANE_CALLS = {}  # session id -> [calls that came in, the number of the last one that changed what is shown]
PANE_LOCK = threading.RLock()
PANE_LOOKS = {}  # session id -> {number: a question to its tabs, "what is in view", with their answers}; see pane_look
PANE_LOOKED = threading.Condition()
PANE_SEEN_MAX = 64000  # characters a shown page may answer
PANE_TYPES = {  # what a web page is made of; any other file next to it is not served
    ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
    ".json": "application/json", ".map": "application/json", ".wasm": "application/wasm", ".txt": "text/plain", ".csv": "text/csv",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".webm": "video/webm",
}
# Module scripts, fonts and wasm load only with a CORS header, since the sandboxed page's origin is
# opaque ("null"). Only for these: a page shown from a folder must not read the data files beside it.
PANE_CORS = {".js", ".mjs", ".css", ".wasm", ".woff2", ".woff", ".ttf", ".otf"}


PANE_NO_LOOK = "a page shown by url can't be scrolled or read from here (only file and html can); if it has anchors, give its url with #anchor"


def page_html():
    """The page with its stylesheet and scripts put in: one request to the first picture instead of 17. The
    files stay as they are (no build step; edit and reload); a script's errors still name its own file."""
    def script(m):
        try:
            js = (HERE / "static" / "js" / m[1]).read_text(encoding="utf-8")
        except OSError:
            return m[0]
        js = re.sub(r"<(?=!--|/?script)", r"\\x3C", js, flags=re.I)  # in a string or a comment: else it would end the element
        return f"<script>{js}\n//# sourceURL=/static/js/{m[1]}\n</script>"
    made = f"{version()} {css_version()}"  # before the files are read: a change in between shows as a newer version
    html = PAGE.read_text(encoding="utf-8").replace("{{TOKEN}}", TOKEN).replace("{{VERSION}}", made)
    html = re.sub(r'<script src="/static/js/([a-z]+\.js)"></script>', script, html)
    try:
        css = CSS.read_text(encoding="utf-8")
    except OSError:
        return html
    return html if "</style" in css.lower() else html.replace('<link rel="stylesheet" href="/static/orgchart.css">', f'<style id="pagecss">{css}</style>', 1)


def first_parts(sid, window, step=None):
    """What a page draws first, part by part: (name, data). A part that fails is left out: the page then asks for it."""
    start = [None]

    def line():
        d = timeline(sid, window)
        start[0] = d.get("start")
        return d
    since = lambda: max(0, start[0] - 120)
    for name, make in (("sessions", lambda: [{**s, "path": None} for s in sessions()[:40]]), ("icons", lambda: icons_view(sid)), ("resources", resources_view),
                       ("session", lambda: session_view(sid)), ("timeline", line), ("conversation", lambda: conversation(sid, "lead", start[0])),
                       ("strips", lambda: resources_view(True, since())["hist"]), ("usage", lambda: usage_view(sid, True, since(), None, step))):
        if name == "conversation" and start[0] is None:
            return  # an unknown session: the rest goes by the timeline's start
        try:
            yield name, make()
        except Exception as err:
            print(f"/api/first: {name}: {type(err).__name__}: {err}", flush=True)


class PaneError(Exception):
    pass


def pane_file(sid):
    return PANE_DIR / (re.sub(r"[^A-Za-z0-9_-]", "", sid) + ".json")


def pane_load(sid):
    """The session's pane state, read again when its file changed (another server may have written it)."""
    try:
        stamp = pane_file(sid).stat().st_mtime_ns
    except OSError:
        stamp = 0
    st = PANES.get(sid)
    if st and st["stamp"] == stamp:
        return st
    try:
        d = json.loads(pane_file(sid).read_text(encoding="utf-8")) if stamp else {}
        d = d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        d = {}
    st = PANES[sid] = {"stamp": stamp, "rev": int(d.get("rev") or 0), "pane": d.get("pane") or None, "closed": d.get("closed")}
    return st


def pane_save(sid, st):
    f = pane_file(sid)
    try:
        PANE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        for old in PANE_DIR.glob("*.json"):
            if time.time() - old.stat().st_mtime > 30 * 86400:
                old.unlink()
        fd, tmp = tempfile.mkstemp(prefix=".pane.", suffix=".tmp", dir=PANE_DIR)  # mkstemp: readable by its owner only
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({k: st[k] for k in ("rev", "pane", "closed")}, fh)  # plain ASCII: any text can be written
        os.replace(tmp, f)
        st["stamp"] = f.stat().st_mtime_ns
    except OSError as err:  # it still works until a restart
        print(f"pane: not saved: {err}", flush=True)


def pane_view(sid):
    """What GET /api/pane and the `pane` event say. Also notices a saved file: v goes up."""
    with PANE_LOCK:
        st = pane_load(sid)
        p = st["pane"]
        if not p:
            return {"pane": None}
        if p.get("file"):
            seen = p.setdefault("watch", {p["file"]: p["mtime"]})  # path: mtime_ns, of the html and of the assets it asked for
            changed = False
            for path, was in list(seen.items()):
                try:
                    now = os.stat(path).st_mtime_ns
                except OSError:  # being replaced by an editor, or gone: keep what is shown
                    continue
                if now != was:
                    seen[path], changed = now, True
            if changed:
                p["mtime"], p["v"] = seen[p["file"]], p["v"] + 1
                pane_save(sid, st)
        out = {k: p.get(k) for k in ("key", "kind", "url", "title", "v", "at", "blocked", "why", "state", "width", "personWidth")}
        return {"pane": {**out, "rev": st["rev"]}}


def frame_ancestor_ok(src, page, url):
    """Whether one frame-ancestors source lets `page` (an org chart origin, http://host:port) frame `url`."""
    s, pg, target = src.lower(), urlparse(page), urlparse(url)
    if s == "*":
        return True
    if s == "'self'":
        return (pg.scheme, pg.netloc) == (target.scheme, target.netloc.lower())
    if re.fullmatch(r"[a-z][a-z0-9+.-]*:", s):
        return s == pg.scheme + ":"
    m = re.fullmatch(r"(?:([a-z][a-z0-9+.-]*)://)?(\*|(?:\*\.)?[^:/*]+)(?::(\d+|\*))?(?:/.*)?", s)
    if not m or (m[1] or target.scheme) != pg.scheme:
        return False
    host_ok = m[2] in ("*", pg.hostname) or (m[2].startswith("*.") and (pg.hostname or "").endswith(m[2][1:]))
    return host_ok and (m[3] == "*" or int(m[3] or 80) == (pg.port or 80))


def frame_refusal(headers, url, page):
    """Why a browser would not show `url` in a frame on `page`; None when it would."""
    lists = [d.split()[1:] for h in headers.get_all("Content-Security-Policy") or [] for policy in h.split(",")
             for d in policy.split(";") if d.split()[:1] and d.split()[0].lower() == "frame-ancestors"]
    if lists:  # with frame-ancestors, browsers ignore X-Frame-Options
        bad = next((a for a in lists if not any(frame_ancestor_ok(s, page, url) for s in a)), None)
        return None if bad is None else "its Content-Security-Policy allows framing only by: " + (" ".join(bad)[:120] or "nobody")
    xfo = {v.strip().upper() for h in headers.get_all("X-Frame-Options") or [] for v in h.split(",")}
    hit = next((v for v in ("DENY", "SAMEORIGIN") if v in xfo), None)
    return f"it sends X-Frame-Options: {hit}" if hit else None


def frame_check(url, page):
    """(blocked, why) from the headers of `url`: True/False, or None when it can't be told within
    2 seconds. No cookies, http and https only, redirects only within the same site, the body is never read."""
    from urllib.request import (OpenerDirector, Request, ProxyHandler, HTTPHandler, HTTPSHandler,
                                HTTPRedirectHandler, HTTPDefaultErrorHandler, HTTPErrorProcessor)
    from urllib.error import HTTPError
    box, end = [], time.time() + 2

    class Redirect(HTTPRedirectHandler):
        max_redirections = 5

        def redirect_request(self, req, fp, code, msg, headers, newurl):
            # Only on the same site: a site on the web must not make this server ask an address inside the person's network.
            old, new = urlparse(req.full_url), urlparse(newurl)
            try:
                ports = [u.port or (443 if u.scheme == "https" else 80) for u in (old, new)]
            except ValueError:
                return None
            if new.scheme not in ("http", "https") or new.hostname != old.hostname or time.time() > end \
                    or (ports[0] != ports[1] and ports != [80, 443]):
                return None
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    def look():
        op = OpenerDirector()  # not build_opener: that one also opens file: and ftp:
        for h in (ProxyHandler(), HTTPHandler(), HTTPSHandler(), Redirect(), HTTPDefaultErrorHandler(), HTTPErrorProcessor()):
            op.add_handler(h)
        for method in ("HEAD", "GET"):  # some servers answer HEAD with an error
            left = end - time.time()
            if left <= 0:
                return
            try:
                r = op.open(Request(url, method=method, headers={"User-Agent": "Mozilla/5.0", "Accept": "text/html"}), timeout=left)
            except HTTPError as err:
                r = err
            except Exception as err:
                box[:] = [(None, f"no answer: {str(getattr(err, 'reason', err))[:120]}")]
                return
            with r:
                if r.status >= 400 and method == "HEAD":
                    continue
                if 300 <= r.status < 400:  # a redirect it may not follow
                    box[:] = [(None, "it redirects to another address, which this check does not follow")]
                    return
                why = frame_refusal(r.headers, r.url or url, page)
                box[:] = [(bool(why), why)]
                return

    t = threading.Thread(target=look, daemon=True)
    t.start()
    t.join(2.2)  # the timeout above counts per read: this is the limit for all of it
    return box[0] if box else (None, "no answer within 2 seconds")


# Both read untrusted HTML while every other request waits (one long regex holds Python's lock), so
# they look at the start only and never go back over it.
HTML_HEAD = 65536


def html_start(text, at=0):
    """Where `text` starts after blanks and comments; -1 when a comment does not end."""
    while True:
        at = re.compile(r"\s*").match(text, at).end()
        if not text.startswith("<!--", at):
            return at
        end = text.find("-->", at + 2)  # + 2: "<!-->" is a whole comment
        if end < 0:
            return -1
        at = end + 3


def html_whole(text):
    """Whether `text` is a whole document (a doctype or <html> after blanks and comments), not a fragment."""
    text = text[:HTML_HEAD]
    at = html_start(text)
    return at >= 0 and bool(re.compile(r"<(?:!doctype|html)\b", re.I).match(text, at))


def pane_reader_at(head):
    """Where in a page's first bytes the reader (static/js/panereader.js) goes: right after the doctype, so the
    page stays in standards mode, and before anything of its own, a CSP in a <meta> too. None: leave this page alone."""
    if head[:2] in (b"\xff\xfe", b"\xfe\xff"):  # UTF-16
        return None
    text = head[:HTML_HEAD].decode("latin-1")  # a character per byte
    at = html_start(text, 3 if head[:3] == b"\xef\xbb\xbf" else 0)
    if at < 0 or at >= HTML_HEAD:
        return None
    if re.compile(r"<!doctype\b", re.I).match(text, at):
        at = text.find(">", at) + 1
        # A <head> with attributes would lose them after a script: the script goes into it.
        tag = r"(?:\s[^>\"']*(?:(?:\"[^\"]*\"|'[^']*')[^>\"']*)*)?>"
        if at and (to := html_start(text, at)) >= 0 and (m := re.compile("<html" + tag, re.I).match(text, to)):
            to = html_start(text, m.end())
            if to >= 0 and (m := re.compile("<head" + tag, re.I).match(text, to)) and "=" in m[0]:
                return m.end()
        return at or None
    return None if text.startswith(("<!", "<?"), at) else at  # a doctype may still follow those


def pane_reader():
    """The script itself: the reader, with the function that draws the page. Nothing of it is a global of the page."""
    js = HERE / "static" / "js"
    try:
        return (b"<script>{ const teamKitDraw = () => { const module = {}, exports = {};\n" + (HERE / "vendor" / "modern-screenshot.js").read_bytes() + b"\nreturn (\n"
                + (js / "panedraw.js").read_bytes() + b"\n)(exports); };\n" + (js / "panereader.js").read_bytes() + b"}</script>")
    except OSError:
        return b""


def html_title(text):
    """The first <title> in `text`, in one line; "" without one."""
    text = text[:HTML_HEAD]
    m = re.search(r"<title(?=[\s/>])", text, re.I)
    start = text.find(">", m.end()) + 1 if m else 0
    end = re.compile(r"</title", re.I).search(text, start) if start else None
    if not end:
        return ""
    import html as htmllib
    return " ".join(htmllib.unescape(text[start:min(end.start(), start + 2000)]).split())


def pane_framers():
    """Who may frame /pane/: the org chart page itself, under each name it answers to."""
    return f"http://127.0.0.1:{PORT} http://localhost:{PORT}" + (f" https://{REMOTE['dns']}:{REMOTE['https']}" if REMOTE["on"] else "")


def pane_source(body):
    """The new pane's content from a tool call: exactly one of url, file and html."""
    given = [k for k in ("url", "file", "html") if body.get(k) not in (None, "")]
    if len(given) != 1:
        raise PaneError("give exactly one of url, file and html")
    kind, val = given[0], body[given[0]]
    if not isinstance(val, str):
        raise PaneError(f"{kind} must be text")
    if kind == "url":
        val = val.strip()
        try:
            u = urlparse(val)
            host, port = u.hostname, u.port or (443 if u.scheme == "https" else 80)
        except ValueError:
            raise PaneError("that url is not valid")
        if u.scheme not in ("http", "https") or not host or re.search(r"[\s\x00-\x1f\\]", val):
            raise PaneError("url must be a full http:// or https:// address")
        if "@" in u.netloc:
            raise PaneError("url must not hold a user name or password: browsers refuse those in a frame")
        if host in ("127.0.0.1", "localhost") and port == PORT:
            raise PaneError("that is the org chart page itself")
        page = f"http://{'localhost' if host == 'localhost' else '127.0.0.1'}:{PORT}"
        blocked, why = frame_check(val, page)
        return {"kind": "url", "url": val, "title": host + (f":{u.port}" if u.port else ""), "blocked": blocked, "why": why}
    if kind == "html":
        if len(val.encode("utf-8", "replace")) > PANE_HTML_MAX:
            raise PaneError("html is over 8 MB; write it to a file and give `file`")
        text, out = val, {"kind": "html", "html": val, "title": "Page"}
    else:
        f = Path(val)
        if not f.is_absolute():
            raise PaneError("file must be an absolute path")
        if f.suffix.lower() not in (".html", ".htm"):
            raise PaneError("file must be an .html file")
        try:
            root, real = f.parent.resolve(strict=True), f.resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            raise PaneError(f"no such file: {val}")
        if not real.is_file():
            raise PaneError(f"not a file: {val}")
        if pane_asset(root, f.name) != real:
            raise PaneError("that file is hidden or a link to another folder; give its real path")
        try:
            with open_real(real) as fh:
                mtime, text = os.fstat(fh.fileno()).st_mtime_ns, fh.read(HTML_HEAD).decode("utf-8", "replace")
        except OSError:
            raise PaneError(f"can't read {val}")
        out = {"kind": "html", "file": str(real), "root": str(root), "mtime": mtime, "title": f.name}
    out["title"] = html_title(text) or out["title"]
    return {**out, "blocked": False, "why": None}


def pane_asset(root, rel):
    """The real path of `rel` inside `root`; None for anything hidden, outside it (.., links) or not a web file."""
    parts = rel.split("/")
    if any(not s or s.startswith(".") or "\\" in s or "\0" in s for s in parts):
        return None
    try:
        real = Path(root, *parts).resolve(strict=True)
        inside = real.relative_to(root)  # after following links
    except (OSError, RuntimeError, ValueError):
        return None
    if any(s.startswith(".") for s in inside.parts) or not real.is_file() or real.suffix.lower() not in PANE_TYPES:
        return None
    return real


def open_real(path):
    """Opens the regular file at `path`, a path without links, for reading. Walks down from / one folder
    at a time and refuses a link at every step: a check first and an open after would let a folder on
    the way be swapped for a link in between, and another place's file go out."""
    if os.open not in os.supports_dir_fd:  # not Linux or macOS
        fd = os.open(path, os.O_RDONLY)
    else:
        parts = Path(path).parts
        at = os.open(parts[0], os.O_RDONLY | os.O_DIRECTORY)
        try:
            for name in parts[1:-1]:  # O_PATH (Linux): passing through a folder needs no right to list it
                sub = os.open(name, getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=at)
                os.close(at)
                at = sub
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=at)  # a pipe must not hang it
        finally:
            os.close(at)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise OSError("not a regular file")
    return os.fdopen(fd, "rb")


def pane_act(sid, body, tool, call):
    """POST /api/pane. tool: the show_page call (may set content and reload, raises rev); else the person's hand.
    call: its number in order of arrival. Returns True when a later call already changed what is shown, so this one's content is dropped."""
    # Half an emoji (a lone surrogate, which JSON allows) is no text: shown as the replacement mark.
    body = {k: re.sub("[\ud800-\udfff]", "\ufffd", v) if isinstance(v, str) else v for k, v in body.items()}
    action, width = body.get("action"), body.get("width")
    if action not in (None, "", "show", "minimise", "restore", "reload", "close"):
        raise PaneError(f"unknown action '{action}': show, minimise, restore, reload or close")
    if width is not None and (isinstance(width, bool) or not isinstance(width, (int, float)) or not 20 <= width <= 100):
        raise PaneError("width must be a number from 20 to 100 (percent of the space beside the chat)")
    has = any(body.get(k) not in (None, "") for k in ("url", "file", "html"))
    go, mark = body.get("section"), body.get("highlight")
    if not tool and (has or action in ("show", "reload") or go or mark):
        raise PaneError("only the show_page tool can do that")
    if go is not None and (not isinstance(go, str) or len(go) > 200) or mark is not None and not isinstance(mark, bool):
        raise PaneError("section must be text of at most 200 characters, highlight true or false")
    if mark and not (go or "").strip():
        raise PaneError("highlight needs a section")
    if go and action in ("minimise", "close"):
        raise PaneError(f"section does not go with '{action}'")
    if go and body.get("url"):
        raise PaneError(PANE_NO_LOOK)
    if has and action not in (None, "", "show"):
        raise PaneError(f"'{action}' applies to what is already shown; leave url, file and html out")
    if tool and not has and go:
        with PANE_LOCK:
            p = pane_load(sid)["pane"]
            if not p:
                raise PaneError("nothing is shown; give a file or html with the section")
            if p["kind"] == "url":
                raise PaneError(PANE_NO_LOOK)
    if tool and not has and not action and width is None and not body.get("title"):
        return  # only asking, or only going to a section
    new = pane_source(body) if has else None  # outside the lock: it may take 2 seconds
    title = " ".join(str(body.get("title") or "").split())[:200]
    with PANE_LOCK:
        st = pane_load(sid)
        p = st["pane"]
        if new or action == "close":
            if new and call < PANE_CALLS[sid][1]:  # it took longer (looking at a url) than a call after it
                return True
            PANE_CALLS[sid][1] = max(call, PANE_CALLS[sid][1])
        if new:
            same = p and new["kind"] == p["kind"] and all(new.get(k) == p.get(k) for k in (("url",) if new["kind"] == "url" else ("file",)))
            key = p["key"] if same else secrets.token_urlsafe(24)  # another page: a new address, and the old one stops answering
            watch = {**(p.get("watch") or {} if same else {}), new["file"]: new["mtime"]} if new.get("file") else None
            p = st["pane"] = {**new, "title": title or new["title"][:200], "key": key, "v": p["v"] + 1 if same else 1, "at": time.time(),
                              "state": "open", "width": p["width"] if p else None, "personWidth": p.get("personWidth") if p else None, "by": "tool", "watch": watch}
            if new["kind"] == "html":
                p["url"] = f"/pane/{key}/"
        elif not p:
            if action == "close":
                return
            raise PaneError("nothing is shown; give a url, file or html")
        elif title:
            p["title"] = title
        if action == "close":
            st["pane"], st["closed"] = None, {"title": p["title"], "at": time.time(), "by": "tool" if tool else "person"}
        elif action in ("minimise", "restore", "show"):
            p["state"], p["by"] = "minimised" if action == "minimise" else "open", "tool" if tool else "person"
        elif action == "reload":
            p["v"] += 1
        if width is not None and st["pane"]:
            p["width"], p["personWidth"] = (width, None) if tool else (None, width)
        if tool:
            st["rev"] += 1
        pane_save(sid, st)


def pane_look(sid, go, mark, fresh, opened):
    """Asks the tabs showing this session what the side window has in view, after going to section `go` if given.
    Returns {"state", "front", "view"} of the tab most in sight; None when no tab answers."""
    wait = 6 if go or fresh else 3  # seconds the page gives the shown page
    rank = lambda g: (g["state"] == "open", g["front"], bool(g["view"]), -g["ago"])  # two in sight: the one last used
    end = time.monotonic() + wait + (9 if opened else 2)
    with PANE_LOOKED:
        PANE_LOOKS["last"] = max(PANE_LOOKS.get("last", 0) + 1, time.time_ns() // 1000)  # always up, also when the clock goes back
        ask = {"n": PANE_LOOKS["last"], "go": go, "mark": mark, "wait": wait, "got": []}
        PANE_LOOKS.setdefault(sid, {})[ask["n"]] = ask  # the event streams pick it up, one that connects later too
        PANE_LOOKED.notify_all()
        try:
            while (left := end - time.monotonic()) > 0:
                before = len(ask["got"])
                PANE_LOOKED.wait_for(lambda: len(ask["got"]) > before, timeout=left)
                if len(ask["got"]) >= max(1, SEEN.get(sid, 0)):
                    break
                if ask["got"]:  # another tab may be asleep, or gone; with one in sight only a moment more
                    end = min(end, time.monotonic() + (0.25 if any(all(rank(g)[:3]) for g in ask["got"]) else 0.7))
        finally:
            del PANE_LOOKS[sid][ask["n"]]
        return {k: v for k, v in max(ask["got"], key=rank).items() if k != "ago"} if ask["got"] else None


def pane_seen(raw):
    """The shown page's answer, checked field by field: numbers and plain text of a known length, or None.
    That page can be anything, so nothing in it is believed or used for more than telling the caller."""
    try:
        d = json.loads(raw) if isinstance(raw, str) and len(raw) <= PANE_SEEN_MAX else None
    except (ValueError, RecursionError):
        d = None
    if not isinstance(d, dict):
        return None

    def num(k):
        v = d.get(k)
        return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e9 else 0

    def txt(v, n):  # no control, direction or invisible characters
        v = v[:n] if isinstance(v, str) else ""
        return "".join(c if c.isprintable() or c == "\n" else " " for c in v)

    def names(v, n):
        return [{"id": txt(x.get("id"), 100).replace("\n", " "), "title": txt(x.get("title"), 100).replace("\n", " ")}
                for x in (v if isinstance(v, list) else [])[:n] if isinstance(x, dict)]

    y, height, view = num("y"), num("height"), num("view")
    out = {"scroll": y, "height": height, "window": [num("width"), view], "percent": min(100, round(100 * y / (height - view))) if height > view else 0, "whole": height <= view + 4,
           "here": names(d.get("here"), 5), "inView": names(d.get("seen"), 30), "text": txt(d.get("text"), 700), "total": num("total")}
    if d.get("asleep") is True:  # a background tab that has not been drawn: nothing is in view yet
        out["asleep"] = True
    if isinstance(go := d.get("go"), dict):
        out["go"] = {"found": go.get("found") is True, "hidden": go.get("hidden") is True, **names([go], 1)[0]}
        if not out["go"]["found"]:
            out["sections"] = names(d.get("sections"), 120)
    return out


# ---- Typing to Claude on the page ----
# The person's text goes page -> POST /api/say -> this list -> the plugin (POST /api/say-plugin, a long poll) ->
# $.prompt.submit. Requests, answers and states: docs/typing.md. What is promised:
# - Only the session this server belongs to (DEFAULT) gets text, and only its own plugin asks for it.
# - At most once: the plugin takes a message, then submits it. A take whose end nobody tells (the plugin was
#   reloaded) becomes `unsure`, never a second hand-over, unless the person asks for it. Each message has an id
#   the page made, so a request sent twice is one message.
# - Kept in a file of its own until it arrived (readable by its owner only), so a restart loses nothing.
# - Never in a log or an address.
SAY_DIR = HOME / ".cache" / "team-kit" / "say"
SAY_MAX = 32000  # characters of one message
SAY_MANY = 20  # messages on their way at once
SAY_PICKUP = 60  # seconds for the plugin to take it: after that it failed, so nothing arrives hours later by surprise
SAY_HOLD = 55  # seconds a poll of the plugin waits
SAY = {"items": [], "seen": [], "loaded": False, "poll": None, "asked": time.monotonic(), "claude": None, "log": None}
SAY_LOST = "The plugin restarted while this was on its way. It is not in the conversation yet; it may still come."
SAY_CHANGED = threading.Condition(threading.RLock())


def say_file():
    return SAY_DIR / f"{re.sub(r'[^A-Za-z0-9_-]', '', DEFAULT or '')}-{PORT}.json"  # the port: a second server of this session has a list of its own


def say_load():
    if SAY["loaded"]:
        return
    SAY["loaded"] = True
    try:
        d = json.loads(say_file().read_text(encoding="utf-8"))
        SAY["items"] = [m for m in d["items"] if isinstance(m["id"], str) and isinstance(m["text"], str) and isinstance(m["state"], str) and isinstance(m["t"], (int, float))]
        SAY["seen"] = [x for x in d["seen"] if isinstance(x, str)]
    except (OSError, ValueError, KeyError, TypeError):
        pass


def say_save():
    """Call with SAY_CHANGED held, after a change; wakes the poll and the pages."""
    try:
        SAY_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        for old in SAY_DIR.glob("*.json"):
            if time.time() - old.stat().st_mtime > 30 * 86400:
                old.unlink()
        fd, tmp = tempfile.mkstemp(prefix=".say.", suffix=".tmp", dir=SAY_DIR)  # mkstemp: readable by its owner only
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"items": [m for m in SAY["items"] if m["state"] != "in"], "seen": SAY["seen"]}, fh)
        os.replace(tmp, say_file())
    except OSError as err:  # it still works until a restart
        print(f"say: not saved: {type(err).__name__}", flush=True)
    SAY_CHANGED.notify_all()


def say_set(m, state, why=None):
    m.update(state=state, why=why, at=time.time())


def say_match():
    """What arrived: a row of this plugin in the session's log with the same words, each row for one message. Of two
    with the same words the one the plugin told of gets it, then the one it still has, last one nobody knows of."""
    rank = {"in": 0, "taken": 1, "unsure": 2}
    open_ = sorted((m for m in SAY["items"] if m["state"] in rank and not m.get("row")), key=lambda m: rank[m["state"]])
    s = find_session(DEFAULT) if open_ else None
    try:
        now = s and os.stat(s["path"]).st_mtime_ns
    except OSError:
        now = None
    if not now or SAY["log"] == (now, [(m["id"], m["taken"]) for m in open_]):
        return
    SAY["log"] = (now, [(m["id"], m["taken"]) for m in open_])
    used, norm, changed = {m.get("row") for m in SAY["items"]}, lambda x: " ".join(x.split())[:4000], False
    rows = fold(s["path"], Conversation, None)
    for m in open_:
        for when, text in rows:
            if when not in used and (ts(when) or 0) >= m["taken"] - 1 and norm(text) == norm(m["text"]):
                used.add(when); m["row"] = when; changed = True
                say_set(m, "in")
                break
    if changed:
        say_save()


def say_tidy():
    now, old, on = time.time(), [m["state"] for m in SAY["items"]], say_on()
    for m in SAY["items"]:
        if m["state"] == "queued" and not 0 <= now - m["at"] < SAY_PICKUP:
            say_set(m, "failed", "Claude Code did not pick it up. If the session is still open, run /team-chart in its terminal, then try again.")
        elif m["state"] == "taken" and not on:
            say_set(m, "unsure", "Claude Code took it and is not connected any more. It is not in the conversation; it may still come if the session is open.")
    SAY["items"] = [m for m in SAY["items"] if m["state"] != "in" or 0 <= now - m["at"] < 30]  # the conversation has it
    if [m["state"] for m in SAY["items"]] != old:
        say_save()


def say_on():
    """Whether the plugin listens (between two of its polls, and just after a start, it gets a moment)."""
    return bool(SAY["poll"]) or time.monotonic() - SAY["asked"] < 6


def say_view(sid):
    """The `say` event and what POST /api/say answers: this session's messages on their way."""
    if sid != DEFAULT:
        return {"id": sid, "own": False}
    with SAY_CHANGED:
        say_load(); say_match(); say_tidy()
        return {"id": sid, "own": True, "on": say_on(), "claude": SAY["claude"], "max": SAY_MAX,
                "items": [{"id": m["id"], "text": m["text"], "state": m["state"], "why": m.get("why"), "t": m["t"]} for m in SAY["items"]]}


def say_rows(items):
    """In the conversation, the row of a message carries its id, so the page never shows it twice."""
    with SAY_CHANGED:
        say_load()
        if SAY["items"]:
            say_match()
            by = {m["row"]: m["id"] for m in SAY["items"] if m.get("row")}
            for it in items:
                if it.get("via") and it.get("time") in by:
                    it["say"] = by[it["time"]]


def say_clean(v):
    """The text as it is sent; raises ValueError with the reason when it can't be."""
    if not isinstance(v, str):
        raise ValueError("no text")
    v = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", v.replace("\r\n", "\n").replace("\r", "\n")).encode("utf-8", "replace").decode()
    v = re.sub(r"^[\s\ufeff]+|[\s\ufeff]+$", "", v)  # as JavaScript trims: Claude Code looks for a / after that
    if not v:
        raise ValueError("There is no text to send.")
    if len(v) > SAY_MAX:
        raise ValueError(f"Too long: {len(v)} characters, at most {SAY_MAX} fit in one message.")
    if v.startswith("/"):
        raise ValueError("Text that starts with / would be a command, and commands work only in the terminal. Put a word before it to send it as text.")
    return v


def say_act(body):
    """The page: a new message (msg, text), or act 'retry' or 'drop' on one that is here."""
    msg, act = body.get("msg"), body.get("act")
    if not isinstance(msg, str) or not re.fullmatch(r"[A-Za-z0-9-]{16,64}", msg):
        raise ValueError("bad request")
    with SAY_CHANGED:
        say_load(); say_match(); say_tidy()
        m = next((m for m in SAY["items"] if m["id"] == msg), None)
        if act == "drop":
            if m and m["state"] not in ("queued", "failed", "unsure"):
                raise ValueError("Claude Code already has it.")
            if m:
                SAY["items"].remove(m)
                say_save()
        elif act == "retry":
            if m and m["state"] in ("failed", "unsure"):  # two tabs asking at once: the second finds it queued
                say_set(m, "queued")
                say_save()
        elif act is not None:
            raise ValueError("bad request")
        elif msg not in SAY["seen"]:
            text = say_clean(body.get("text"))
            if len(SAY["items"]) >= SAY_MANY:
                raise ValueError(f"{SAY_MANY} messages are still on their way; wait for those first.")
            now = time.time()
            SAY["items"].append({"id": msg, "text": text, "state": "queued", "why": None, "t": now, "at": now})
            SAY["seen"] = (SAY["seen"] + [msg])[-500:]
            say_save()


def say_plugin(body, gone):
    """The plugin: op 'next' waits for messages (ids only), 'take' gets the text of one, 'done' says how it ended,
    'state' what Claude does. gone() tells whether the plugin hung up."""
    if body.get("session") != DEFAULT:
        return {"ok": False, "error": "another session"}
    op, msg = body.get("op"), body.get("msg")
    with SAY_CHANGED:
        say_load()
        c = body.get("claude")
        if isinstance(c, dict) and c.get("status") in ("busy", "waiting", "idle"):
            SAY["claude"] = {"status": c["status"], "for": str(c.get("for") or "")[:40]}
        say_match(); say_tidy()
        m = next((m for m in SAY["items"] if m["id"] == msg), None)
        if op == "take":
            if not m or m["state"] != "queued":
                return {"ok": False, "error": "not waiting"}
            say_set(m, "taken")
            m.update(taken=m["at"], row=None, run=body.get("run"), told=False)
            say_save()
            return {"ok": True, "text": m["text"]}
        if op == "done":
            if m and m["state"] == "in" and not isinstance(body.get("drop"), str):
                m["told"] = True  # the log was first
            if m and m["state"] in ("taken", "unsure"):
                drop = body.get("drop")
                say_set(m, "failed" if isinstance(drop, str) else "in", f"Claude Code did not take it: {drop[:300]}" if isinstance(drop, str) else None)
                m["told"] = m["state"] == "in"
                # Its row may have gone to one with the same words that nobody told of ("yes", lost, and "yes" again).
                twin = m["told"] and next((x for x in SAY["items"] if x is not m and x.get("row") and not x.get("told") and x["text"] == m["text"] and (ts(x["row"]) or 0) >= m["taken"] - 1), None)
                if twin:
                    m["row"], twin["row"] = twin["row"], None
                    say_set(twin, "taken" if twin.get("run") == body.get("run") else "unsure", None if twin.get("run") == body.get("run") else SAY_LOST)
                say_save()
            return {"ok": True}
        if op != "next":
            return {"ok": op == "state"}
        have = body.get("open") if isinstance(body.get("open"), list) else []
        mine = SAY["poll"] = object()
        end = time.monotonic() + SAY_HOLD
        try:
            while SAY["poll"] is mine:
                say_tidy()
                moved = False
                for m in SAY["items"]:
                    if m["state"] == "taken" and m["id"] not in have and (m.get("run") != body.get("run") or time.time() - m["taken"] > 3):
                        say_set(m, "unsure", SAY_LOST); moved = True
                    elif m["state"] == "unsure" and m["id"] in have:  # it was only out of reach
                        say_set(m, "taken"); moved = True
                if moved:
                    say_save()
                ids = [m["id"] for m in SAY["items"] if m["state"] == "queued"]
                if ids or time.monotonic() > end or gone():
                    return {"ok": True, "items": ids}
                SAY_CHANGED.wait(2)  # new text wakes it at once; the 2 s are for a plugin that is gone
            return {"ok": True, "items": [], "replaced": True}
        finally:
            if SAY["poll"] is mine:
                SAY["poll"], SAY["asked"] = None, time.monotonic()


class H(BaseHTTPRequestHandler):
    framed_by = ""  # the origins that may show this answer in a frame; only /pane/ sets it

    def log_message(self, *a):
        pass

    def end_headers(self):
        """Every answer says who may frame it: nobody, or a hidden copy of the page on another site
        could catch the person's clicks (error pages and streams pass here too)."""
        self.send_header("Content-Security-Policy", "frame-ancestors " + (self.framed_by or "'none'"))
        if not self.framed_by:
            self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def send(self, body, ctype="application/json", status=200):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(b)
        if time.time() - TRIM["at"] > 5:  # after a burst of page loads, not only at the sampler's next minute
            TRIM["at"] = time.time()
            malloc_trim()

    def local_host(self):
        """Only requests addressed to this server by its local name: a page on another site that
        points its own name at 127.0.0.1 (DNS rebinding) sends its own Host and is refused. In
        remote mode also this machine's own tailnet name on our serve port, for the login that owns
        this machine only (tailscale serve adds Tailscale-User-Login; the name comes from
        `tailscale status`, never from the request)."""
        host = (self.headers.get("Host") or "").strip().lower()
        name, _, port = host.rpartition(":") if host.count(":") == 1 else (host, "", "")
        if name in ("127.0.0.1", "localhost") and (not port or port == str(PORT)):
            return True
        if REMOTE["on"] and name == REMOTE["dns"] and port in (str(REMOTE["https"]), "" if REMOTE["https"] == 443 else "-") \
                and self.client_address[0] == "127.0.0.1":
            return (self.headers.get("Tailscale-User-Login") or "") == REMOTE["owner"]
        return False

    def own_page(self):
        """Not a request made by another origin: a page in the side window (Origin: null), another
        site, or an app on another port of this machine. Browsers add these headers themselves; the
        plugin and curl send neither. No answer has a CORS header, so none could be read anyway."""
        origin = self.headers.get("Origin")
        host = (self.headers.get("Host") or "").strip().lower()
        if origin is not None and origin.lower() not in (f"http://{host}", f"https://{host}"):
            return False
        return (self.headers.get("Sec-Fetch-Site") or "none") in ("same-origin", "none") or not self.path.startswith("/api/")

    def pane_page(self, path):
        """/pane/<key>/...: the shown HTML, or a file from its own folder, sandboxed into an origin of its own."""
        m = re.fullmatch(r"/pane/([A-Za-z0-9_-]{20,})/(.*)", path, re.S)
        with PANE_LOCK:
            sid, p = next(((i, dict(st["pane"])) for i, st in PANES.items() if m and st["pane"] and st["pane"]["kind"] == "html"
                           and secrets.compare_digest(st["pane"]["key"], m[1])), (None, None))
        if not p:
            return self.send_error(404)
        rel, ext, file = unquote(m[2]), ".html", None
        if not p.get("file"):
            if rel:
                return self.send_error(404)
            body = p["html"]
            if not html_whole(body):
                body = ('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
                        '<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:16px}</style></head><body>\n' + body + "\n</body></html>")
            head = body = body.encode("utf-8", "replace")
            size = len(body)
        else:
            real = pane_asset(Path(p["root"]), rel or os.path.relpath(p["file"], p["root"]))
            try:
                if not real:
                    raise OSError
                ext, file = real.suffix.lower(), open_real(real)
            except OSError:
                return self.send_error(404)
            st = os.fstat(file.fileno())
            size = st.st_size
            with PANE_LOCK:  # saving this file from now on reloads the frame, also after a restart: kept in the state file
                now = pane_load(sid)
                seen = now["pane"].get("watch") if now["pane"] and now["pane"]["key"] == p["key"] else None
                if seen is not None and str(real) not in seen and len(seen) < 200:
                    seen[str(real)] = st.st_mtime_ns
                    pane_save(sid, now)
            head = file.read(HTML_HEAD) if ext in (".html", ".htm") else b""
        ctype = PANE_TYPES[ext]
        at = pane_reader_at(head) if ext in (".html", ".htm") else None
        reader = pane_reader() if at is not None else b""
        self.framed_by = pane_framers()
        try:
            self.send_response(200)
            self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""))
            self.send_header("Content-Length", str(size + len(reader)))
            self.send_header("Content-Security-Policy", PANE_CSP)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")  # the address holds the key
            self.send_header("Cache-Control", "no-store")
            if ext in PANE_CORS:
                self.send_header("Access-Control-Allow-Origin", "null")
            self.end_headers()
            if reader:
                self.wfile.write(head[:at] + reader)
            if file:
                head = head[:size]
                self.wfile.write(head[at or 0:])
                left = size - len(head)  # never more than announced, if the file grows meanwhile
                while left > 0 and (chunk := file.read(min(left, 1 << 18))):
                    self.wfile.write(chunk)
                    left -= len(chunk)
                self.close_connection = True
            else:
                self.wfile.write(body[at or 0:])
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if file:
                file.close()

    def pane_post(self):
        if not self.token_ok():
            return self.send_error(403)
        tool = self.headers.get("X-Team-Kit-Plugin") == "1"  # the show_page tool; without it, the person's hand on the page
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if not 0 <= n <= (4 * PANE_HTML_MAX if tool else 4096):
                return self.send({"ok": False, "error": "too big"})
            body = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self.send({"ok": False, "error": "bad request"})
        s = find_session(str(body.get("id") or DEFAULT))
        if not s:
            return self.send({"ok": False, "error": "unknown session"})
        sid = s["id"]
        with PANE_LOCK:
            calls = PANE_CALLS.setdefault(sid, [0, 0])
            call = calls[0] = calls[0] + 1
        try:
            overtaken = pane_act(sid, body, tool, call)
        except PaneError as err:
            return self.send({"ok": False, "error": str(err)})
        out = {"ok": True, **pane_view(sid)}
        if not tool:
            return self.send(out)
        with PANE_LOCK:
            st = pane_load(sid)
            p = st["pane"] or {}
            out.update(file=p.get("file"), by=p.get("by"), closed=st["closed"], overtaken=bool(overtaken))
        # The browser keeps an app's login in the frame only when the page's host name is the app's.
        host = "localhost" if p.get("kind") == "url" and urlparse(p["url"]).hostname == "localhost" else "127.0.0.1"
        shows = any(body.get(k) for k in ("url", "file", "html")) or body.get("action") in ("show", "restore")
        out["openedTab"] = open_page(sid, host=host) if shows else False
        go = " ".join(str(body.get("section") or "").split())
        if p.get("kind") == "html" and not overtaken and (go or not any(body.get(k) not in (None, "") for k in ("url", "file", "html", "title", "action", "width"))):
            while not out["openedTab"] and SEEN.get(sid, 0) <= 0 and time.monotonic() - STARTED_M < 5:
                time.sleep(0.1)  # a tab reconnects within a few seconds after the server restarted
            if out["openedTab"] or SEEN.get(sid, 0) > 0:
                out["look"] = pane_look(sid, go, body.get("highlight") is True, shows, out["openedTab"]) or {"state": "silent", "front": False, "view": None}
        with TABS["lock"]:
            out["tabs"] = sorted(h for (i, h), n in TAB_HOSTS.items() if i == sid and n > 0)
        out["link"] = f"http://{host}:{PORT}/?id={sid}"
        self.send(out)

    def pane_looked(self):
        """A tab's answer to a `look` event."""
        if not self.token_ok():
            return self.send_error(403)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n)) if 0 < n <= 8 * PANE_SEEN_MAX else None  # JSON in JSON: escapes take room
        except (ValueError, RecursionError):
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("n"), int) or body.get("state") not in ("open", "minimised", "covered", "stopped", "none"):
            return self.send({"ok": False, "error": "bad request"})
        with PANE_LOOKED:
            ask = PANE_LOOKS.get(str(body.get("id") or ""), {}).get(body["n"])
            if ask and len(ask["got"]) < 20:
                ask["got"].append({"state": body["state"], "front": body.get("front") is True, "ago": max(0, body["ago"]) if type(body.get("ago")) is int else 1 << 40, "view": pane_seen(body.get("view"))})
                PANE_LOOKED.notify_all()
        self.send({"ok": bool(ask)})

    def same_user(self):
        """Not another account of this computer: any program here can connect to 127.0.0.1. Linux says whose the
        other end is; root is let through (Tailscale, and Windows' own forwarding into WSL). Elsewhere: not known."""
        ip, port = self.client_address[:2]
        try:
            me = "%08X:%04X" % (int.from_bytes(ipaddress.IPv4Address(ip).packed, sys.byteorder), port)
            for line in Path("/proc/net/tcp").read_text().splitlines()[1:]:
                f = line.split()
                if f[1] == me and int(f[2].rpartition(":")[2], 16) == PORT:
                    return int(f[7]) in (os.getuid(), 0)
        except (OSError, ValueError, IndexError):
            pass
        return True

    def hung_up(self):
        try:
            return bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def say_post(self, plugin):
        """POST /api/say (the page) and /api/say-plugin (the plugin): docs/typing.md."""
        self.close_connection = True
        if not self.token_ok() or not self.same_user():
            return self.send_error(403)
        if plugin and (self.headers.get("X-Team-Kit-Plugin") != "1" or self.headers.get("Origin") is not None):
            return self.send_error(403)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if not 0 < n <= 12 * SAY_MAX + 4096:  # every letter written as an escaped pair
                return self.send({"ok": False, "error": f"Too long: at most {SAY_MAX} characters fit in one message."})
            body = json.loads(self.rfile.read(n))
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return self.send({"ok": False, "error": "bad request"})
        try:
            if plugin:
                return self.send(say_plugin(body, self.hung_up))
            if body.get("id") != DEFAULT:
                return self.send({"ok": False, "error": "This page's server belongs to another session: text can't be sent to this one."})
            say_act(body)
            self.send({"ok": True, "say": say_view(DEFAULT)})
        except ValueError as err:
            self.send({"ok": False, "error": str(err), "say": say_view(DEFAULT)})
        except (BrokenPipeError, ConnectionResetError):
            pass

    def token_ok(self):
        return secrets.compare_digest((self.headers.get("X-Team-Kit-Token") or "").encode("utf-8", "replace"), TOKEN.encode())

    def do_GET(self):
        if not self.path.startswith("/") or self.path.startswith("//"):  # "//x/..." would parse as a host name
            return self.send_error(404)
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if not self.local_host():
            return self.send_error(403)
        if u.path.startswith("/pane/"):
            return self.pane_page(u.path)
        if not self.own_page():
            return self.send_error(403)
        if u.path == "/":
            sys.setswitchinterval(0.0005)  # 17 files: after each this thread waits this long (else 5 ms) for one that computes
            try:
                page = page_html().encode()
            finally:
                sys.setswitchinterval(0.005)  # Python's own: the short one all the time costs a busy server 10 % more CPU
            self.send(page, "text/html")
        elif u.path == "/api/first":  # one JSON line per part, each sent as soon as it is known
            RES["wanted"] = time.time(); res_start()
            num = lambda k: float(q[k]) if re.fullmatch(r"\d+(\.\d+)?", q.get(k) or "") else None
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            try:
                for name, data in first_parts(q.get("id") or DEFAULT, int(num("window") or 0), num("step")):
                    self.wfile.write(json.dumps({"part": name, "data": data}).encode() + b"\n")
            except (BrokenPipeError, ConnectionResetError):
                pass
        elif u.path == "/api/tweaks":
            if not self.token_ok():
                return self.send_error(403)
            self.send(tweaks_view(q.get("id") or DEFAULT))
        elif u.path == "/api/agents":
            if not self.token_ok():
                return self.send_error(403)
            self.send(agents_view(q.get("id") or DEFAULT))
        elif u.path == "/api/projects":
            if not self.token_ok():
                return self.send_error(403)
            self.send(project_member_view(q["project"], q.get("member")) if q.get("project") else projects_view(q.get("id") or DEFAULT, q.get("texts") != "0"))
        elif re.fullmatch(r"/static/(orgchart\.css|js/[a-z]+\.js)", u.path) and (HERE / u.path[1:]).is_file():
            # The page's own stylesheet and scripts: only these names, only from static/ (no other path gets here).
            self.send((HERE / u.path[1:]).read_bytes(), "text/css" if u.path.endswith(".css") else "text/javascript")
        elif u.path.startswith("/vendor/fontawesome/") and u.path.rsplit("/", 1)[-1] in FA_FONTS.values():
            body = (FA_DIR / "webfonts" / u.path.rsplit("/", 1)[-1]).read_bytes()  # one of three fixed names
            self.send_response(200)
            self.send_header("Content-Type", "font/woff2")
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")  # the URL carries the version
            self.end_headers()
            self.wfile.write(body)
        elif u.path == "/vendor/modern-screenshot.js":
            self.send((HERE / "vendor" / "modern-screenshot.js").read_bytes(), "text/javascript")
        elif u.path == "/api/whoami":  # the plugin looks for a server of its session before starting one
            self.send({"app": "team-kit-orgchart", "session": DEFAULT, "pid": os.getpid(), "token": TOKEN if self.headers.get("X-Team-Kit-Plugin") == "1" else None})
        elif u.path == "/api/resources":
            RES["wanted"] = time.time(); res_start()
            num = lambda k: float(q[k]) if re.fullmatch(r"\d+(\.\d+)?", q.get(k) or "") else None
            self.send(resources_view(q.get("hist") == "1", num("after"), num("before")))
        elif u.path == "/api/net":
            self.send(net_view())
        elif u.path == "/api/usage":
            num = lambda k: float(q[k]) if re.fullmatch(r"\d+(\.\d+)?", q.get(k) or "") else None
            self.send(usage_view(q.get("id") or DEFAULT, q.get("hist") == "1", num("after"), num("before"), num("step")))
        elif u.path == "/api/icons":
            self.send(icons_view(q.get("id") or DEFAULT))
        elif u.path == "/api/icon":  # an image a person assigned in icons.json: looked up again here, never a path from the page
            sid = q.get("id") or DEFAULT
            ent = icon_entries(sid)[0].get(q.get("type") or "")
            f = icon_file(sid, *ent) if ent else None
            if not f:
                return self.send_error(404)
            body = f.read_bytes()[:ICON_MAX]
            self.send_response(200)
            self.send_header("Content-Type", ICON_TYPES[f.suffix.lower()])
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
        elif u.path == "/api/pane":
            s = find_session(q.get("id") or DEFAULT)
            self.send(pane_view(s["id"]) if s else {"pane": None})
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
            try:
                before = float(q["before"]) if q.get("before") else None
            except ValueError:
                before = None
            self.send(timeline(q.get("id") or DEFAULT, window, before))
        elif u.path == "/api/prompt":
            self.send(role_prompt(q.get("id") or DEFAULT, q.get("role", "lead")))
        elif u.path == "/api/toolresult":  # a bar's output in the timeline: ids only, looked up in this session's logs
            self.send(tool_result(q.get("id") or DEFAULT, q.get("agent") or "lead", q.get("use") or ""))
        elif u.path == "/api/written":
            num = lambda k: float(q[k]) if re.fullmatch(r"\d+(\.\d+)?", q.get(k) or "") else None
            t0, t1 = num("t0"), num("t1")
            self.send(written_text(q.get("id") or DEFAULT, q.get("agent") or "lead", t0, t1) if t0 is not None and t1 is not None and 0 <= t1 - t0 < 86400 else {"error": "bad range"})
        elif u.path == "/api/conversation":
            num = lambda k: float(q[k]) if re.fullmatch(r"\d+(\.\d+)?", q.get(k) or "") else None
            self.send(conversation(q.get("id") or DEFAULT, q.get("agent", "lead"), num("after"), num("before")))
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
            out = [VIEWS.get(s["id"], {}).get("seq", 0), SNAP["seqs"].get(s["id"], 0)]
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
        last, beat, ver, cssv, res_seq, use_seq, pane, looked, said = None, 0.0, None, None, None, None, None, 0, None
        at = (s["id"], (self.headers.get("Host") or "").lower().rpartition(":")[0])
        with TABS["lock"]:
            TABS["open"] += 1
            SEEN[s["id"]] = SEEN.get(s["id"], 0) + 1
            TAB_HOSTS[at] = TAB_HOSTS.get(at, 0) + 1
        res_start()
        try:
            while True:
                if RES["seq"] != res_seq:  # machines and services: the data itself, no fetch needed
                    res_seq = RES["seq"]
                    self.wfile.write(b"event: resources\ndata: " + json.dumps(resources_view()).encode() + b"\n\n"); self.wfile.flush()
                if USE["seq"] != use_seq and sid == DEFAULT:  # usage per agent: after each process sample
                    use_seq = USE["seq"]
                    self.wfile.write(b"event: usage\ndata: " + json.dumps(usage_view(sid)).encode() + b"\n\n"); self.wfile.flush()
                if (now := pane_view(s["id"])) != pane:  # the side window: the data itself, once on connect too
                    pane = now
                    self.wfile.write(b"event: pane\ndata: " + json.dumps(pane).encode() + b"\n\n"); self.wfile.flush()
                if (now := say_view(s["id"])) != said:  # what the person typed and is on its way: once on connect too
                    said = now
                    self.wfile.write(b"event: say\ndata: " + json.dumps(said).encode() + b"\n\n"); self.wfile.flush()
                for ask in [a for n, a in sorted((PANE_LOOKS.get(s["id"]) or {}).copy().items()) if n > looked]:  # after the window's own state
                    looked = ask["n"]
                    self.wfile.write(b"event: look\ndata: " + json.dumps({k: ask[k] for k in ("n", "go", "mark", "wait")}).encode() + b"\n\n"); self.wfile.flush()
                if version() != ver:
                    ver = version()
                    # retry: after a restart the page is back within a second (else 3 to 5)
                    self.wfile.write(f"event: hello\ndata: {ver}\nretry: 1000\n\n".encode()); self.wfile.flush()
                if css_version() != cssv:  # the stylesheet alone: the page swaps it, no reload
                    cssv = css_version()
                    self.wfile.write(f"event: css\ndata: {cssv}\n\n".encode()); self.wfile.flush()
                now = stamp()
                if now != last:
                    self.wfile.write(b"event: update\ndata: {}\n\n"); self.wfile.flush(); last = now; beat = time.time()
                elif time.time() - beat > 15:
                    self.wfile.write(b": keep-alive\n\n"); self.wfile.flush(); beat = time.time()
                with PANE_LOOKED:  # 0.2 s, or at once when somebody asks what the side window has in view
                    PANE_LOOKED.wait(0.2)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with TABS["lock"]:
                TABS["open"] -= 1
                SEEN[s["id"]] -= 1
                TAB_HOSTS[at] -= 1

    def snap(self, sid):
        """Asks a page tab showing session sid for a picture of itself and waits for it: the saved file's path.
        Never another session's tab: the caller wants its own team."""
        s = find_session(sid)
        if not s:
            return self.send({"ok": False, "error": f"Session {sid} is not known to the org chart."})
        sid = s["id"]
        for _ in range(30):  # a tab reconnects within a few seconds after the server restarted
            with TABS["lock"]:
                n, others = SEEN.get(sid, 0), sorted(k[:8] for k, v in SEEN.items() if v > 0 and k != sid)
            if n > 0 or time.time() - STARTED > 10:
                break
            time.sleep(0.1)
        if n <= 0:
            return self.send({"ok": False, "error": f"No org chart tab shows this session ({sid[:8]})"
                              + (f"; open tabs show other sessions: {', '.join(others)}" if others else "; no org chart tab is open")
                              + ". Open it with show_in_chart (agent 'lead') first."})
        with SNAP["done"]:
            want = SNAP["seqs"][sid] = SNAP["seqs"].get(sid, 0) + 1
            got = SNAP["done"].wait_for(lambda: SNAP["file"] and SNAP["file"][:2] == (sid, want), timeout=15)
            file, size, side = SNAP["file"], SNAP["size"], SNAP.get("pane")
        if not got:
            return self.send({"ok": False, "error": f"The org chart tab showing this session ({sid[:8]}) did not answer within 15 seconds;"
                              " a tab in the background does not draw. Bring it to the front and try again."})
        return self.send({"ok": True, "file": file[2], "size": size, "pane": side})

    def snap_upload(self, body):
        data = str(body.get("png") or "")
        if not data.startswith("data:image/png;base64,"):
            return self.send({"ok": False, "error": "not a png"})
        SHOTS.mkdir(parents=True, exist_ok=True)
        sid = str(body.get("session") or "")
        t = time.time()  # two tabs answering in the same second must not share a file
        f = SHOTS / (time.strftime("chart-%Y%m%d-%H%M%S", time.localtime(t)) + f"{t % 1:.3f}"[1:] + "-" + re.sub(r"[^\w-]", "", sid)[:8] + ".png")
        f.write_bytes(base64.b64decode(data.split(",", 1)[1]))
        with SNAP["done"]:
            side = body.get("pane") if isinstance(body.get("pane"), dict) else {}  # how it went with the page in the side window
            lost = side.get("lost") if isinstance(side.get("lost"), dict) else {}
            SNAP["pane"] = {"state": side.get("state"), "lost": {k: v for k in ("frame", "picture", "video", "canvas") if type(v := lost.get(k)) is int and v > 0}} \
                if side.get("state") in ("drawn", "url", "late", "failed", "stopped", "none") else None
            SNAP["file"], SNAP["size"] = (sid, int(body.get("seq") or 0), str(f)), body.get("size")
            SNAP["done"].notify_all()
        self.send({"ok": True})

    def do_POST(self):
        if not self.path.startswith("/") or self.path.startswith("//"):  # "//x/..." would parse as a host name
            return self.send_error(404)
        u = urlparse(self.path)
        # JSON only: a browser page elsewhere cannot send this without asking first.
        if "application/json" not in (self.headers.get("Content-Type") or "") or not self.local_host():
            return self.send_error(404)
        if not self.own_page():
            return self.send_error(403)
        if u.path == "/api/pane":
            return self.pane_post()
        if u.path == "/api/pane-looked":
            return self.pane_looked()
        if u.path in ("/api/say", "/api/say-plugin"):  # what the person types on the page, and the plugin fetching it
            return self.say_post(u.path == "/api/say-plugin")
        if u.path in ("/api/tweaks", "/api/agents", "/api/projects"):
            if not self.token_ok():
                return self.send_error(403)
            write = {"/api/tweaks": tweak_write, "/api/agents": agent_write, "/api/projects": project_write}[u.path]
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if not 0 <= n <= 6 * 5 * TWEAK_MAX + 4096:  # the longest text put back, each letter written as \u0000
                    return self.send({"ok": False, "error": "too big"})
                body = json.loads(self.rfile.read(n) or b"{}")
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
            with writing() as free:
                answer = write(body.get("session") or DEFAULT, body) if free else {"ok": False, "error": "another org chart server is saving; try again"}
            return self.send(answer, status=409 if answer.get("conflict") else 200)
        if u.path == "/api/net":  # the network maximum: Settings, and the measure_network tool
            if not self.token_ok():
                return self.send_error(403)
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 4096)) or b"{}")
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
            return self.send(net_act(body))
        if u.path == "/api/remote":  # the plugin's /team-chart remote [off]
            if not self.token_ok():
                return self.send_error(403)
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 4096)) or b"{}")
                if body.get("on"):
                    return self.send({"ok": True, "url": remote_on()})
                remote_off()
                return self.send({"ok": True, "url": None})
            except Exception as err:
                return self.send({"ok": False, "error": str(err)[:600]})
        if u.path == "/api/quit":  # the session ended: the plugin stops its server
            if not self.token_ok():
                return self.send_error(403)
            try:  # who asks, in the plugin's own few words; nothing else gets into the log
                why = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 4096)) or b"{}").get("why")
            except (ValueError, AttributeError):
                why = None
            why = why if isinstance(why, str) and re.fullmatch(r"[a-z/][a-z_ :/-]{0,59}", why) else "no reason given"
            self.send({"ok": True})
            log_life(f"stops: asked to quit ({why})")
            threading.Timer(0.2, lambda: (stopping(), os._exit(0))).start()
            return
        if u.path == "/api/snap":
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
            return self.snap(body.get("session") or DEFAULT)
        if u.path == "/api/snap-upload":
            try:
                return self.snap_upload(json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0))))
            except ValueError:
                return self.send({"ok": False, "error": "bad request"})
        if u.path != "/api/view":
            return self.send_error(404)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            view, agent, label = body.get("view") or None, None, None
            if view not in (None, "normal", "overview"):
                raise LookupError("view must be 'normal' or 'overview'")
            if body.get("agent") or not view:  # only a view: the open conversation stays as it is
                agent, label = resolve_view(body.get("session") or DEFAULT, body.get("agent"))
        except LookupError as err:
            return self.send({"ok": False, "error": str(err)})
        except ValueError:
            return self.send({"ok": False, "error": "bad request"})
        s = find_session(body.get("session") or DEFAULT)
        if not s:
            return self.send({"ok": False, "error": "unknown session"})
        old = VIEWS.get(s["id"], {"seq": 0})
        VIEWS[s["id"]] = {"seq": old["seq"] + 1, **({"agent": agent} if label else {}), **({"view": view} if view else {})}
        label = " and ".join(x for x in (label, f"the {view} view" if view else None) if x)
        opened = open_page(s["id"], agent, view)
        self.send({"ok": True, "showing": label, "openedTab": opened, "tabsOpen": SEEN.get(s["id"], 0)})


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] in (["--resources-scan"], ["--resources-edit"]):
        # For the plugin's resources_scan and resources_edit tools: --cwd <session folder>; the edit
        # request is JSON on standard input. Prints one JSON answer.
        cwd = args[args.index("--cwd") + 1] if "--cwd" in args else os.getcwd()
        if args[0] == "--resources-scan":
            print(json.dumps(resources_scan(cwd), indent=1))
        else:
            try:
                req = json.loads(sys.stdin.read() or "{}")
            except ValueError:
                req = None
            print(json.dumps(resources_edit(cwd, req) if isinstance(req, dict) else {"ok": False, "error": "the request must be a JSON object"}, indent=1))
        sys.exit(0)
    port = 8765
    detach = "--detach" in args
    if detach:
        args.remove("--detach")
    if "--port" in args:
        i = args.index("--port"); port = int(args[i + 1]); del args[i:i + 2]
    remote = "--remote" in args  # a restart of a server that was on the tailnet stays on it
    if remote:
        args.remove("--remote")
    import signal, atexit
    atexit.register(stopping)

    def on_signal(sig, frame):  # checks run in their own process groups: end them with the server
        log_life(f"stops: signal {signal.Signals(sig).name}")
        stopping()
        os._exit(128 + sig)
    for sig in (signal.SIGTERM, signal.SIGINT, getattr(signal, "SIGHUP", signal.SIGTERM)):
        signal.signal(sig, on_signal)
    all_s = sessions()
    if not all_s:
        sys.exit("No Claude Code sessions found in ~/.claude/projects")
    DEFAULT = args[0] if args else all_s[0]["id"]
    ThreadingHTTPServer.request_queue_size = 128  # the default 5 dropped connections when several pages loaded at once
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
        os.dup2(null, 0)
        log = server_log(p)  # what it prints, and a traceback if it dies, also after a self-restart (the fds carry over)
        for fd in (1, 2):
            os.dup2(log, fd)
    log_life(f"started on port {p}")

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
                log_life(f"stops: no activity in the session for {hours} hours")
                stopping()
                os._exit(0)

    threading.Thread(target=quit_when_still, daemon=True).start()
    try:  # the saved samples before the first request is answered (the socket already queues them):
        hist_load()  # loaded by the sampler thread instead, /api/usage?hist=1 had none for a second
    except Exception:
        pass
    pane_view(DEFAULT)  # so an open frame's address answers right after a restart
    res_start()  # resources and usage per agent are measured while the server runs, page open or not
    use_start()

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
            try:  # the new code must also load (an in-between commit can fail at import): else keep this one
                chk = subprocess.run([sys.executable, "-I", "-c", "import runpy, sys; runpy.run_path(sys.argv[1], run_name='tk_check')", str(me)],
                                     capture_output=True, text=True, timeout=30)
                bad = chk.returncode != 0 and (chk.stderr.strip()[-3000:] or f"exit {chk.returncode}")
            except (OSError, subprocess.SubprocessError) as err:
                bad = f"{type(err).__name__}: {err}"
            if bad:
                print(f"{time.strftime('%F %T')} orgchart.py changed but does not load; keeping the running version:\n{bad}", flush=True)
                continue
            print(f"{time.strftime('%F %T')} orgchart.py changed: restarting", flush=True)
            try:
                to_log = os.readlink("/proc/self/fd/1").endswith(f"server-{p}.log")
            except OSError:
                to_log = False
            if to_log:  # detached, also after an earlier restart
                server_log(p, rotate_only=True)
            srv.socket.close()
            stopping(restart=True)
            try:
                os.execv(sys.executable, [sys.executable, "-I", str(me), DEFAULT, "--port", str(p)] + (["--remote"] if REMOTE["on"] else []))
            except OSError as err:  # its port is closed already: it can't go on
                log_life(f"stops: the restart failed ({type(err).__name__})")
                os._exit(1)

    threading.Thread(target=restart_on_change, daemon=True).start()
    if remote:
        def back_on():
            try:
                remote_on()
            except Exception as err:
                print(f"remote mode: {err}", flush=True)
        threading.Thread(target=back_on, daemon=True).start()
    try:
        srv.serve_forever()
    except BaseException as err:  # the traceback follows it in the log
        log_life(f"stops: error ({type(err).__name__})")
        raise
