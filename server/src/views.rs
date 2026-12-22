//! What the page asks for: the session, the timeline, an agent's conversation.
use crate::{agents, bin, json::*, logs::*, py::*, saved::*, words::*};
use std::{collections::{HashMap, HashSet}, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};

pub struct App { pub projects: PathBuf, pub home: PathBuf, pub root: PathBuf, pub default: String, pub token: String, pub port: u16,
    pub logs: Mutex<Store<State>>, pub talks: Mutex<Store<Talk>>, pub metas: Mutex<HashMap<PathBuf, (i128, u64, Vec<u8>)>>, pub fresh: std::sync::atomic::AtomicU64 }

pub struct Session { pub id: String, pub project: String, pub mtime: f64, pub path: PathBuf }

/// Seconds since 1970; TK_NOW fixes it, so that two servers can be compared on the same moment.
pub fn now() -> f64 {
    static FIX: std::sync::OnceLock<Option<f64>> = std::sync::OnceLock::new();
    FIX.get_or_init(|| std::env::var("TK_NOW").ok().and_then(|v| v.parse().ok())).unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64()))
}
fn mtime_f(m: &std::fs::Metadata) -> f64 { let n = mtime_ns(m); (n / 1_000_000_000) as f64 + 1e-9 * (n % 1_000_000_000) as f64 }

pub struct Helper { pub id: String, pub meta: Vec<u8> }

impl App {
    pub fn find(&self, sid: &str) -> Option<Session> {
        if sid.is_empty() || sid.contains(['/', '\\', '\0']) { return None; }
        let mut best: Option<Session> = None;
        for d in std::fs::read_dir(&self.projects).ok()?.flatten() {
            let path = d.path().join(format!("{sid}.jsonl"));
            if let Ok(m) = std::fs::metadata(&path) {
                let mtime = mtime_f(&m);
                if best.as_ref().is_none_or(|b| mtime > b.mtime) { best = Some(Session { id: sid.into(), project: d.file_name().to_string_lossy().into(), mtime, path }); }
            }
        }
        best
    }
    pub fn sessions(&self) -> Vec<Session> {
        let mut out = vec![];
        for d in std::fs::read_dir(&self.projects).into_iter().flatten().flatten() {
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let path = f.path();
                if path.extension().is_none_or(|x| x != "jsonl") { continue; }
                let Ok(m) = std::fs::metadata(&path) else { continue };
                out.push(Session { id: path.file_stem().unwrap().to_string_lossy().into(), project: d.file_name().to_string_lossy().into(), mtime: mtime_f(&m), path });
            }
        }
        out.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
        out
    }
    /// The helpers of a session, by id, each with its meta file as it is now.
    pub fn helpers(&self, folder: &Path) -> Vec<Helper> {
        let mut out: Vec<Helper> = vec![];
        let mut cache = self.metas.lock().unwrap();
        for f in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_prefix("agent-").and_then(|n| n.strip_suffix(".meta.json")) else { continue };
            let p = f.path();
            let Ok(m) = std::fs::metadata(&p) else { continue };
            let key = (mtime_ns(&m), m.len());
            let hit = cache.get(&p).filter(|c| (c.0, c.1) == key).map(|c| c.2.clone());
            let meta = hit.unwrap_or_else(|| { let b = std::fs::read(&p).unwrap_or_default(); cache.insert(p, (key.0, key.1, b.clone())); b });
            out.push(Helper { id: id.into(), meta });
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }
}

fn helper_dir(s: &Session) -> PathBuf { s.path.with_extension("").join("subagents") }
fn helper_log(dir: &Path, id: &str) -> PathBuf { dir.join(format!("agent-{id}.jsonl")) }
fn error(msg: &str) -> Vec<u8> { let mut o = vec![]; let mut j = O::new(&mut o); j.s("error", msg.as_bytes()); j.end(); o }

fn head_fields(j: &mut O, st: &State) {
    j.of("first", st.first); j.of("last", st.last); j.os("cwd", st.cwd.as_deref()); j.s("ask", st.ask.as_deref().unwrap_or(b"")); j.os("lastStep", st.last_step.as_deref());
    j.i("outTokens", st.seen.values().map(|u| u.sum[0]).sum()); j.i("context", st.ctx.unwrap_or(0)); j.i("steps", st.steps);
}

fn session_json(j: &mut O, s: &Session) { j.s("id", s.id.as_bytes()); j.s("project", s.project.as_bytes()); j.f("mtime", s.mtime); }

pub fn sessions_view(app: &App) -> Vec<u8> {
    let mut o = vec![b'['];
    for (i, s) in app.sessions().iter().take(40).enumerate() { if i > 0 { o.extend(b", "); } let mut j = O::new(&mut o); session_json(&mut j, s); j.raw("path", b"null"); j.end(); }
    o.push(b']'); o
}

pub fn session_view(app: &App, sid: &str) -> Vec<u8> {
    let Some(s) = app.find(sid) else { return error(&format!("no session {sid}")) };
    let dir = helper_dir(&s);
    let helpers = app.helpers(&dir);
    let paths: Vec<PathBuf> = std::iter::once(s.path.clone()).chain(helpers.iter().map(|h| helper_log(&dir, &h.id))).collect();
    let mut store = app.logs.lock().unwrap();
    app.read(store.update(&paths));
    let empty = State::default();
    let of = |p: &PathBuf| store.logs.get(p).map_or(&empty, |l| &l.acc);
    let lead = of(&paths[0]);
    let mut o = Vec::with_capacity(1 << 16);
    let mut j = O::new(&mut o);
    j.raw("view", b"{\"agent\": null, \"seq\": 0}"); j.raw("snap", b"0");
    { let mut k = O::new(j.key("session")); session_json(&mut k, &s); k.raw("path", b"null"); k.end(); }
    j.os("title", lead.title.as_deref());
    { let mut k = O::new(j.key("call")); k.b("open", lead.call.0); k.os("since", lead.call.1.as_deref()); k.end(); }
    { let mut k = O::new(j.key("lead")); head_fields(&mut k, lead); k.end(); }
    let mut defs = agents::definitions(app, lead.cwd.as_deref());
    let (mut hs, mut tape) = (vec![b'['], Tape::default());
    for (h, p) in helpers.iter().zip(&paths[1..]) {
        let st = of(p);
        let md = tape.parse(&h.meta);
        let get = |k: &str| md.and_then(|m| m.get(k));
        let kind = get("agentType").and_then(|v| v.str()).filter(|v| !v.is_empty()).map_or(b"general-purpose".to_vec(), |v| v.into_owned());
        let status = if get("finished").is_some_and(|v| v.truthy()) { "done" } else if st.last.is_some_and(|l| now() - l < 120.0) { "working" } else { "idle" };
        if hs.len() > 1 { hs.extend(b", "); }
        let mut k = O::new(&mut hs);
        k.s("id", h.id.as_bytes()); k.s("type", &kind); k.s("description", &get("description").and_then(|v| v.str()).unwrap_or_default());
        match get("model") { Some(v) => v.dump(k.key("model"), false, 0), None => k.raw("model", b"null") }
        match get("spawnDepth") { Some(v) => v.dump(k.key("depth"), false, 0), None => k.raw("depth", b"1") }
        k.s("status", status.as_bytes());
        head_fields(&mut k, st);
        k.end();
        if !defs.iter().any(|d| d.kind == kind) { defs.push(agents::Def { kind: kind.clone(), name: kind, description: b"built-in agent type".to_vec(), source: "built-in".into(), file: None }); }
    }
    hs.push(b']');
    let r = j.key("roles"); r.push(b'[');
    for (i, d) in defs.iter().enumerate() {
        if i > 0 { r.extend(b", "); }
        let mut k = O::new(r);
        k.s("type", &d.kind); k.s("name", &d.name); k.s("description", &d.description); k.s("source", d.source.as_bytes());
        if let Some(f) = &d.file { k.s("file", f.as_bytes()); }
        k.end();
    }
    r.push(b']');
    j.raw("helpers", &hs);
    j.f("now", now());
    j.end();
    o
}

// ---- Timeline ----

struct Seg<'a> { a: f64, b: f64, kind: &'static str, title: &'a [u8], id: Option<&'a [u8]> }

/// Time segments from the events, up to `end` (None: the last event). Between an input and the model's next
/// output it thinks; while a call is out it has that call's kind (the call it waits on longest); after it ends
/// its turn it is idle until something arrives. Rows of one reply: between them it is still writing.
fn segments<'a>(evs: &'a [Ev], end: Option<f64>) -> Vec<Seg<'a>> {
    #[derive(PartialEq, Clone, Copy)]
    enum Was { None, Out, Said, Result, SaidTo, Noticed }
    let mut back: HashMap<&[u8], f64> = HashMap::new();
    for e in evs { for r in &e.results { back.entry(r).or_insert(e.t); } }
    let mut out: Vec<Seg> = vec![];
    let mut pending: Vec<&'a Call> = vec![];
    let (mut prev, mut was, mut msg, mut stop): (Option<f64>, Was, Option<&[u8]>, Option<&[u8]>) = (None, Was::None, None, None);
    let mut push = |pending: &[&'a Call], prev: Option<f64>, was: Was, t: f64, reply: bool, said_to: bool, writing: bool| {
        let Some(p) = prev.filter(|p| t > *p) else { return };
        let (kind, title, id): (_, &[u8], _) = if said_to && was == Was::Result && pending.is_empty() { ("idle", b"", None) }
            else if !pending.is_empty() {
                let at = |c: &Call| back.get(&*c.id).copied().unwrap_or(f64::INFINITY);
                let mut c = pending[0];
                for x in &pending[1..] { if at(x) > at(c) { c = x; } }
                (c.kind, &c.title, Some(&*c.id))
            }
            else if matches!(was, Was::Result | Was::Out) || matches!(was, Was::SaidTo | Was::Noticed) && reply || writing { ("thinking", b"", None) }
            else { ("idle", b"", None) };
        match out.last_mut() { Some(l) if l.kind == kind && l.title == title && l.id == id && l.b == p => l.b = t, _ => out.push(Seg { a: p, b: t, kind, title, id }) }
    };
    for e in evs {
        if e.out {
            push(&pending, prev, was, e.t, true, false, e.msg.is_some() && e.msg.as_deref() == msg);
            stop = e.stop.as_deref();
            if e.msg.as_deref() != msg { pending.clear(); msg = e.msg.as_deref(); }  // a new reply: calls still out were abandoned
            for c in &e.calls { match pending.iter_mut().find(|p| p.id == c.id) { Some(p) => *p = c, None => pending.push(c) } }
            was = if e.calls.is_empty() { Was::Said } else { Was::Out };
        } else {
            push(&pending, prev, was, e.t, false, e.results.is_empty(), false);
            pending.retain(|c| !e.results.contains(&c.id));
            // often never answered: noticed, not yet at work
            was = if e.note && (matches!(was, Was::None | Was::Noticed) || was == Was::Said && stop != Some(b"tool_use")) { Was::Noticed } else if e.results.is_empty() { Was::SaidTo } else { Was::Result };
        }
        prev = Some(e.t);
    }
    if let Some(end) = end { push(&pending, prev, was, end, was != Was::Noticed, false, was == Was::Said && stop == Some(b"tool_use")); }
    out
}

pub fn timeline_view(app: &App, sid: &str, window: i64, before: Option<f64>) -> Vec<u8> {
    let Some(s) = app.find(sid) else { return error(&format!("no session {sid}")) };
    let dir = helper_dir(&s);
    let helpers = app.helpers(&dir);
    let paths: Vec<PathBuf> = std::iter::once(s.path.clone()).chain(helpers.iter().map(|h| helper_log(&dir, &h.id))).collect();
    let mut store = app.logs.lock().unwrap();
    app.read(store.update(&paths));
    struct A<'a> { id: &'a str, evs: &'a [Ev], kind: Vec<u8>, desc: Vec<u8>, done: bool, use_id: Vec<u8>, by: Vec<u8> }
    let mut tape = Tape::default();
    let mut all: Vec<A> = vec![];
    for (i, p) in paths.iter().enumerate() {
        let evs = store.logs.get(p).map_or(&[][..], |l| &l.acc.evs);
        if i == 0 { all.push(A { id: "lead", evs, kind: b"lead".to_vec(), desc: vec![], done: false, use_id: vec![], by: vec![] }); continue; }
        let h = &helpers[i - 1];
        let md = tape.parse(&h.meta);
        let get = |k: &str| md.and_then(|m| m.get(k)).and_then(|v| v.str()).unwrap_or_default().into_owned();
        let kind = get("agentType");
        all.push(A { id: &h.id, evs, kind, desc: get("description"), done: md.is_some_and(|m| m.yes("finished")), use_id: get("toolUseId"), by: get("parentAgentId") });
    }
    let now = now();
    let last = all.iter().filter_map(|a| a.evs.last()).map(|e| e.t).reduce(f64::max).unwrap_or(now);
    let first = all.iter().filter_map(|a| a.evs.first()).map(|e| e.t).reduce(f64::min).unwrap_or(now);
    let live = now - last < 3600.0;  // an old session ends at its last event, not now
    let edge = if live { now } else { last };
    let end = before.map_or(edge, |b| first.max(edge.min(b)));
    let start = if window != 0 { first.max(end - window as f64) } else { first };

    // who started whom: the Agent call that started a helper is in its caller's log
    let by_call: HashMap<&[u8], usize> = all.iter().enumerate().filter(|(_, a)| !a.use_id.is_empty()).map(|(i, a)| (&a.use_id[..], i)).collect();
    let by_id: HashMap<&[u8], usize> = all.iter().enumerate().skip(1).map(|(i, a)| (a.id.as_bytes(), i)).collect();
    let mut started = vec![0; all.len()];
    for (w, a) in all.iter().enumerate() { for c in a.evs.iter().flat_map(|e| &e.calls) { if let Some(i) = by_call.get(&*c.id) { started[*i] = w; } } }
    let parents: Vec<usize> = all.iter().enumerate().map(|(i, a)| by_id.get(&a.by[..]).copied().unwrap_or(started[i])).collect();
    let names: Vec<(String, String)> = all.iter().map(|a| (lower(&a.desc), lower(&a.kind))).collect();
    let resolve = |to: &[u8]| -> Option<usize> {
        let to = strip(to);
        let low = lower(to);
        if matches!(&*low, "main" | "lead" | "team-lead" | "user") { return Some(0); }
        if let Some(i) = by_id.get(to) { return Some(*i); }
        if to.is_empty() { return None; }
        (1..all.len()).find(|i| names[*i].0 == low || names[*i].1 == low)  // a name or a role instead of an id
    };
    let failed: HashSet<&[u8]> = all.iter().flat_map(|a| a.evs.iter().flat_map(|e| &e.errs)).map(|(i, _)| &**i).collect();
    struct M<'a> { t: f64, from: usize, to: usize, kind: &'static str, c: &'a Call }
    let (mut messages, mut seen) = (vec![], HashSet::new());
    for (w, a) in all.iter().enumerate() {
        for e in a.evs.iter().filter(|e| e.out) {
            for c in &e.calls {
                let Some(m) = &c.msg else { continue };
                if seen.contains(&*c.id) { continue; }
                let (to, kind) = match &*c.name { b"Agent" | b"Task" => (by_call.get(&*c.id).copied(), "start"), b"SubagentHandback" => (Some(parents[w]), "report"), _ => (resolve(&m.to), "message") };
                let Some(to) = to.filter(|t| *t != w) else { continue };
                seen.insert(&*c.id);
                messages.push(M { t: e.t, from: w, to, kind, c });
            }
        }
    }
    messages.sort_by(|a, b| a.t.total_cmp(&b.t));
    messages.retain(|m| start <= m.t && m.t <= end);

    // tree order: the lead, then each helper under whoever started it, in order of starting
    let mut kids: Vec<Vec<usize>> = vec![vec![]; all.len()];
    for i in 1..all.len() { kids[parents[i]].push(i); }
    for k in &mut kids { k.sort_by(|a, b| { let f = |i: usize| all[i].evs.first().map_or(0.0, |e| e.t); f(*a).total_cmp(&f(*b)) }); }
    let mut order = vec![];
    let mut stack = vec![(0, 0)];
    let mut met = vec![false; all.len()];
    while let Some((i, d)) = stack.pop() { if std::mem::replace(&mut met[i], true) { continue; } order.push((i, d)); for k in kids[i].iter().rev() { stack.push((*k, d + 1)); } }

    let mut o = Vec::with_capacity(1 << 18);
    let mut j = O::new(&mut o);
    j.f("start", start); j.f("end", end); j.f("now", now); j.b("live", live); j.i("window", window); j.f("first", first); j.f("edge", edge);
    j.of("prev", all.iter().filter_map(|a| { let n = a.evs.partition_point(|e| e.t < start); (n > 0).then(|| a.evs[n - 1].t) }).reduce(f64::max));
    let mut hidden = 0;
    let r = j.key("agents"); r.push(b'[');
    for (n, (i, depth)) in order.iter().enumerate() {
        let a = &all[*i];
        if n > 0 { r.extend(b", "); }
        let mut segs = segments(a.evs, if a.done { None } else { Some(edge) });
        segs.retain(|x| x.b > start && x.a <= end);
        let part = |x: &Seg| x.b.min(end) - x.a.max(start);
        let busy = sum(segs.iter().filter(|x| x.kind != "idle").map(part));
        let think = sum(segs.iter().filter(|x| x.kind == "thinking").map(part));
        let mut longest: Option<&Seg> = None;
        for x in segs.iter().filter(|x| x.kind != "idle" && x.kind != "thinking") { if longest.is_none_or(|l| x.b - x.a > l.b - l.a) { longest = Some(x); } }
        let recent = a.evs.last().map(|e| e.t);
        let mut k = O::new(r);
        k.s("id", a.id.as_bytes()); k.s("type", if a.kind.is_empty() { b"general-purpose" } else { &a.kind }); k.s("description", &a.desc);
        k.os("parent", if *i == 0 { None } else { Some(all[parents[*i]].id.as_bytes()) });
        k.of("first", a.evs.first().map(|e| e.t)); k.of("last", recent);
        k.s("status", if a.done { b"done" } else if recent.is_some_and(|r| now - r < 120.0) { b"working" } else { b"idle" }); k.b("done", a.done);
        for (name, v) in [("busy", busy), ("thinking", think)] { match v { Some(v) => k.f(name, v), None => k.i(name, 0) } }
        match longest { Some(l) => { let mut q = O::new(k.key("longest")); q.f("secs", l.b - l.a); q.s("title", l.title); q.s("kind", l.kind.as_bytes()); q.end(); } None => k.raw("longest", b"null") }
        let q = k.key("segs"); q.push(b'[');
        for (n, x) in segs.iter().enumerate() {
            if n > 0 { q.extend(b", "); }
            q.push(b'['); float(q, x.a); q.extend(b", "); float(q, x.b); q.extend(b", \""); q.extend(x.kind.bytes()); q.extend(b"\", "); quote(q, x.title); q.extend(b", ");
            match x.id { Some(i) => quote(q, i), None => q.extend(b"null") } q.push(b']');
        }
        q.push(b']');
        let q = k.key("errs"); q.push(b'[');
        let mut any = false;
        for e in a.evs.iter().filter(|e| start <= e.t && e.t <= end) { for (id, _) in &e.errs { if any { q.extend(b", "); } any = true; q.push(b'['); float(q, e.t); q.extend(b", "); quote(q, id); q.push(b']'); } }
        q.push(b']');
        k.i("depth", *depth);
        k.end();
        if busy.unwrap_or(0.0) <= 0.0 && !messages.iter().any(|m: &M| m.from == *i || m.to == *i) { hidden += 1; }
    }
    r.push(b']');
    let r = j.key("messages"); r.push(b'[');
    for (n, m) in messages.iter().enumerate() {
        if n > 0 { r.extend(b", "); }
        let x = m.c.msg.as_ref().unwrap();
        let mut k = O::new(r);
        k.s("id", &m.c.id); k.f("t", m.t); k.s("from", all[m.from].id.as_bytes()); k.s("to", all[m.to].id.as_bytes()); k.s("kind", m.kind.as_bytes());
        k.s("summary", &x.summary); k.s("text", &x.text); k.b("failed", failed.contains(&*m.c.id));
        k.end();
    }
    r.push(b']');
    j.i("hidden", hidden);
    j.end();
    o
}

// ---- Conversation ----

pub struct TCall { id: S, name: S, title: S, input: S, result: Option<S>, error: bool }
pub enum Item { Voice { who: S, text: S, when: Option<S>, timed: bool }, Note { text: S, detail: S, when: Option<S> }, Text { own: bool, text: S, when: Option<S>, page: bool }, Tools { calls: Vec<TCall>, when: Option<S> } }
enum Op { Item(Item), Said(S, Item), Mark(u8, Option<S>), Use(TCall, Option<S>), Result(S, S, bool, bool) }

/// The chat rows of one log. A stretch keeps what it saw as steps; joining takes them in order.
#[derive(Default)]
pub struct Talk { ops: Vec<Op>, items: Vec<Item>, calls: HashMap<S, (usize, usize)>, heard: HashSet<S>, open: bool, run: bool }

bin!(TCall { id, name, title, input, result, error });
bin!(Talk { items, calls, heard, open, run, ops });
impl Bin for Op { fn put(&self, _: &mut Vec<u8>) {} fn get(_: &mut In) -> Option<Self> { None } }  // (none are left once joined)
impl Bin for Item {
    fn put(&self, o: &mut Vec<u8>) {
        match self {
            Item::Voice { who, text, when, timed } => { o.push(0); who.put(o); text.put(o); when.put(o); timed.put(o); }
            Item::Note { text, detail, when } => { o.push(1); text.put(o); detail.put(o); when.put(o); }
            Item::Text { own, text, when, page } => { o.push(2); own.put(o); text.put(o); when.put(o); page.put(o); }
            Item::Tools { calls, when } => { o.push(3); calls.put(o); when.put(o); }
        }
    }
    fn get(i: &mut In) -> Option<Self> {
        Some(match u8::get(i)? {
            0 => Item::Voice { who: Bin::get(i)?, text: Bin::get(i)?, when: Bin::get(i)?, timed: Bin::get(i)? },
            1 => Item::Note { text: Bin::get(i)?, detail: Bin::get(i)?, when: Bin::get(i)? },
            2 => Item::Text { own: Bin::get(i)?, text: Bin::get(i)?, when: Bin::get(i)?, page: Bin::get(i)? },
            3 => Item::Tools { calls: Bin::get(i)?, when: Bin::get(i)? },
            _ => return None,
        })
    }
}

const SAVED: &[u8] = b"team-kit logs 2\n";  // raise it with any change to what is kept of a log or how it is read
impl App {
    fn read(&self, n: u64) { self.fresh.fetch_add(n, std::sync::atomic::Ordering::Relaxed); }
    fn saved_file(&self) -> PathBuf { self.home.join(".cache/team-kit").join(format!("logs-{:016x}.bin", check(format!("{}|{}", self.projects.display(), self.default).as_bytes()))) }
    /// What was read of the default session's logs: written when at least `least` bytes were read since the last time.
    pub fn save(&self, least: u64) {
        if self.fresh.load(std::sync::atomic::Ordering::Relaxed) < least.max(1) { return; }
        let Some(s) = self.find(&self.default) else { return };
        self.fresh.store(0, std::sync::atomic::Ordering::Relaxed);
        let dir = helper_dir(&s);
        let paths: Vec<PathBuf> = std::iter::once(s.path.clone()).chain(self.helpers(&dir).iter().map(|h| helper_log(&dir, &h.id))).collect();
        let mut o = Vec::with_capacity(1 << 23);
        self.logs.lock().unwrap().put(&paths, &mut o);
        self.talks.lock().unwrap().put(&paths[..1], &mut o);  // the lead's chat: the one the page opens with
        let mut b = SAVED.to_vec();
        b.extend(check(&o).to_le_bytes()); b.extend(o);
        let f = self.saved_file();
        let tmp = f.with_extension(format!("{}.new", std::process::id()));
        let _ = std::fs::create_dir_all(f.parent().unwrap());
        let write = || -> std::io::Result<()> {
            let mut opt = std::fs::OpenOptions::new(); opt.write(true).create(true).truncate(true);
            #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; opt.mode(0o600); }  // it holds words of the conversation
            std::io::Write::write_all(&mut opt.open(&tmp)?, &b)?;
            std::fs::rename(&tmp, &f)
        };
        if write().is_err() { let _ = std::fs::remove_file(&tmp); }
    }
    pub fn load(&self) {
        let Ok(b) = std::fs::read(self.saved_file()) else { return };
        let Some(r) = b.strip_prefix(SAVED).filter(|r| r.len() > 8 && r[..8] == check(&r[8..]).to_le_bytes()) else { return };
        let mut i = In(&r[8..]);
        let (mut l, mut t) = (Store::default(), Store::default());
        if l.get(&mut i).and_then(|_| t.get(&mut i)).is_some() { *self.logs.lock().unwrap() = l; *self.talks.lock().unwrap() = t; }
    }
}

impl Fold for Talk {
    fn feed(&mut self, e: V, _: &[u8], _: bool) {
        let kind = e.text("type");
        let when = || e.get("timestamp").and_then(|t| t.str()).map(|t| S::from(&*t));
        let (mut c, mut origin, mut kind) = (e.get("message").and_then(|m| m.get("content")), e.get("origin"), kind);
        if let Some(at) = e.get("attachment").filter(|a| *kind == *b"attachment" && a.is("type", "queued_command") && a.is("commandMode", "prompt")) {
            // typed while Claude was working, and read inside the running turn: the log has it as an attachment
            origin = at.get("origin"); c = at.get("prompt");
            if origin.is_some_and(|o| o.is("kind", "human") || o.is_true("asUser")) { kind = b"user".as_slice().into(); }
        }
        let page = origin.is_some_and(|o| o.is("kind", "plugin") && o.is("name", "team-kit") && o.is_true("asUser"));  // typed on this page
        match &*kind {
            b"api-request-blob" => {
                for b in c.into_iter().flat_map(|c| c.items()) {
                    let raw = if b.is("type", "text") { b.text("text").into_owned() } else if b.is("type", "tool_result") { text_of(b.get("content")) } else { continue };
                    let mut r = &raw[..];
                    while let Some((talk, e)) = between(r, "<voice-call-talk>", "</voice-call-talk>") {
                        r = &r[e..];
                        let talk = strip(talk);
                        let (who, said) = talk.iter().position(|c| *c == b':').map_or((talk, &b""[..]), |k| (&talk[..k], &talk[k + 1..]));
                        self.ops.push(Op::Said(talk.into(), Item::Voice { who: strip(who).into(), text: cut(strip(said), 4000).into(), when: None, timed: false }));
                    }
                }
            }
            b"system" if e.is("subtype", "voice_call_talk") => {
                for l in e.text("content").split(|c| *c == b'\n') {
                    let Some(k) = find(l, b" (voice): ", 0).filter(|k| *k > 0) else { continue };
                    let mut i = 0; let mut ok = true;
                    while i < k { let (c, n) = cp(l, i); if !(is_word(c) || c == 32 && i > 0) { ok = false; break; } i += n; }
                    if !ok { continue; }
                    self.ops.push(Op::Said(l.into(), Item::Voice { who: l[..k + 8].into(), text: cut(&l[k + 10..], 4000).into(), when: when(), timed: true }));
                }
            }
            b"system" if e.is("subtype", "local_command") => if let Some(k) = call_mark(&e.text("content")) { self.ops.push(Op::Mark(k, when())); },
            b"user" | b"assistant" => {
                let own = *kind == *b"assistant";
                let ops = &mut self.ops;
                let text = |ops: &mut Vec<Op>, t: &[u8]| {
                    let t = clean(t);
                    if t.is_empty() || find(&t, b"VoiceCallRecord", 0).is_some() { return; }
                    ops.push(Op::Item(match if own { None } else { note_of(&t) } {
                        Some((a, b)) => Item::Note { text: cut(&a, 200).into(), detail: cut(&b, 4000).into(), when: when() },
                        None => Item::Text { own, text: cut(&t, 8000).into(), when: when(), page },
                    }));
                };
                if let Some(t) = c.and_then(|c| c.str()) { return text(ops, &t); }
                for b in c.into_iter().flat_map(|c| c.items()) {
                    if b.is("type", "text") { text(ops, &b.text("text")); }
                    else if b.is("type", "tool_use") && !b.is("name", "VoiceCallRecord") {
                        let mut input = vec![];
                        match b.get("input") { Some(i) => i.dump(&mut input, true, 0), None => input.extend(b"null") }
                        ops.push(Op::Use(TCall { id: (&*b.text("id")).into(), title: call_title(&b.text("name"), b.get("input")).into(), name: (&*b.text("name")).into(), input: cut(&input, 2000).into(), result: None, error: false }, when()));
                    } else if b.is("type", "tool_result") {
                        let r = text_of(b.get("content"));
                        ops.push(Op::Result((&*b.text("tool_use_id")).into(), cut(&clean(&r), 3000).into(), b.yes("is_error"), says_failed(b)));
                    }
                }
            }
            _ => {}
        }
    }
    fn join(&mut self, b: Talk) {
        for op in b.ops {
            match op {
                Op::Item(i) => { self.items.push(i); self.run = false; }
                Op::Said(k, i) => if self.heard.insert(k) { self.items.push(i); },
                Op::Mark(k, when) => if self.open || k != 2 { self.open = k == 0; self.run = false; self.items.push(Item::Note { text: (if k == 0 { &b"Call started"[..] } else { b"Call ended" }).into(), detail: b""[..].into(), when }); },
                Op::Use(c, when) => {
                    let at = if self.run { self.items.iter().rposition(|i| matches!(i, Item::Tools { .. })) } else { None };
                    let at = at.unwrap_or_else(|| { self.items.push(Item::Tools { calls: vec![], when }); self.run = true; self.items.len() - 1 });
                    if let Item::Tools { calls, .. } = &mut self.items[at] { self.calls.insert(c.id.clone(), (at, calls.len())); calls.push(c); }
                }
                Op::Result(id, text, hard, soft) => if let Some((i, k)) = self.calls.get(&id) {
                    if let Item::Tools { calls, .. } = &mut self.items[*i] { let c = &mut calls[*k]; c.error = hard || soft && *c.name == *b"SendMessage"; c.result = Some(text); }
                },
            }
        }
    }
}

fn norm(t: &[u8]) -> Vec<u8> { let v: Vec<&[u8]> = split(t).collect(); cut(&v.join(&b' '), 200).to_vec() }

pub fn conversation_view(app: &App, sid: &str, aid: &str, after: Option<f64>, before: Option<f64>) -> Vec<u8> {
    let Some(s) = app.find(sid) else { return error("no session") };
    let only_call = aid == "call";
    let aid = if only_call { "lead" } else { aid };
    if aid.is_empty() || !aid.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') { return error("bad agent id"); }
    let dir = helper_dir(&s);
    let path = if aid == "lead" { s.path.clone() } else { helper_log(&dir, aid) };
    let mut tape = Tape::default();
    let helper_of: HashMap<Vec<u8>, String> = app.helpers(&dir).into_iter().filter_map(|h| Some((tape.parse(&h.meta)?.text("toolUseId").into_owned(), h.id))).filter(|x| !x.0.is_empty()).collect();
    let mut store = app.talks.lock().unwrap();
    app.read(store.update(std::slice::from_ref(&path)));
    let none = Talk::default();
    let talk = store.logs.get(&path).map_or(&none, |l| &l.acc);
    // a spoken line the call passed on is also a typed message: show it once, as the message
    let typed: HashSet<Vec<u8>> = if only_call { HashSet::new() } else { talk.items.iter().filter_map(|i| if let Item::Text { own: false, text, .. } = i { Some(norm(text)) } else { None }).collect() };
    let mut t = None;
    let mut rows: Vec<(&Item, Option<f64>)> = vec![];
    for it in &talk.items {
        let keep = match it { Item::Voice { who, text, .. } => only_call || !(who.starts_with(b"User") && typed.contains(&norm(text))), Item::Note { text, .. } => !only_call || text.starts_with(b"Call "), _ => !only_call };
        if !keep { continue; }
        let (Item::Voice { when, .. } | Item::Note { when, .. } | Item::Text { when, .. } | Item::Tools { when, .. }) = it;
        t = when.as_deref().and_then(ts).filter(|x| *x != 0.0).or(t);
        rows.push((it, t));
    }
    let mut keep = 300;
    if after.is_some() || before.is_some() {
        let (lo, hi) = (after.unwrap_or(0.0), before.filter(|b| *b != 0.0).unwrap_or(f64::INFINITY));
        rows.retain(|(_, t)| t.is_some_and(|t| lo <= t && t < hi));
        keep = 2000;
    }
    let total = rows.len();
    let mut o = Vec::with_capacity(1 << 18);
    let mut j = O::new(&mut o);
    let r = j.key("items"); r.push(b'[');
    for (n, (it, t)) in rows[total.saturating_sub(keep)..].iter().enumerate() {
        if n > 0 { r.extend(b", "); }
        let mut k = O::new(r);
        match it {
            Item::Voice { who, text, when, timed } => { k.s("kind", b"voice"); k.s("who", who); k.s("text", text); if *timed { k.os("time", when.as_deref()); } }
            Item::Note { text, detail, when } => { k.s("kind", b"note"); k.s("text", text); k.s("detail", detail); k.os("time", when.as_deref()); }
            Item::Text { own, text, when, page } => { k.s("kind", if *own { b"assistant" } else { b"user" }); k.s("text", text); k.os("time", when.as_deref()); if *page { k.b("via", true); } }
            Item::Tools { calls, when } => {
                k.s("kind", b"tools");
                let q = k.key("calls"); q.push(b'[');
                for (n, c) in calls.iter().enumerate() {
                    if n > 0 { q.extend(b", "); }
                    let mut x = O::new(q);
                    x.s("id", &c.id); x.s("name", &c.name); x.s("title", &c.title); x.s("input", &c.input); x.os("result", c.result.as_deref()); x.b("error", c.error);
                    x.os("helper", helper_of.get(&*c.id).map(|h| h.as_bytes()));
                    x.end();
                }
                q.push(b']');
                k.os("time", when.as_deref()); k.s("key", &calls[0].id);
                k.i("failed", calls.iter().filter(|c| c.error).count() as i64); k.i("running", calls.iter().filter(|c| c.result.is_none()).count() as i64);
                k.i("helpers", calls.iter().filter(|c| helper_of.contains_key(&*c.id)).count() as i64);
            }
        }
        k.of("t", *t);
        k.end();
    }
    r.push(b']');
    j.i("total", total as i64);
    j.end();
    o
}

pub fn usage_view(app: &App, sid: &str) -> Vec<u8> {  // tokens only so far: no process samples
    let mut o = vec![];
    let mut j = O::new(&mut o);
    let now = now();
    let q = j.key("agents"); q.push(b'{');
    if let Some(s) = app.find(sid) {
        let dir = helper_dir(&s);
        let hs = app.helpers(&dir);
        let paths: Vec<PathBuf> = std::iter::once(s.path.clone()).chain(hs.iter().map(|h| helper_log(&dir, &h.id))).collect();
        let mut store = app.logs.lock().unwrap();
        app.read(store.update(&paths));
        for (i, p) in paths.iter().enumerate() {
            let mut n = [[0i64; 4]; 2];
            if let Some(l) = store.logs.get(p) { for u in l.acc.seen.values().filter(|u| u.t != 0.0) { for k in 0..4 { n[0][k] += u.n[k]; if u.t >= now - 3600.0 { n[1][k] += u.n[k]; } } } }
            if i > 0 { q.extend(b", "); }
            quote(q, if i == 0 { b"lead" } else { hs[i - 1].id.as_bytes() }); q.extend(b": ");
            let mut k = O::new(q);
            for (name, s) in [("tokens", n[0]), ("hour", n[1])] { let mut x = O::new(k.key(name)); x.i("in", s[0]); x.i("cacheWrite", s[1]); x.i("cacheRead", s[2]); x.i("out", s[3]); x.i("total", s.iter().sum()); x.end(); }
            k.end();
        }
    }
    q.push(b'}');
    j.f("now", now);
    j.end();
    o
}
