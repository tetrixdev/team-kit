//! Reads Claude Code's logs. Every row is parsed once; what the views need of it goes into a State, and the
//! States of neighbouring stretches of a log can be joined. So a log is read in stretches on several cores,
//! and what is added later is one more stretch.
use crate::{bin, json::*, py::*, saved::*, words::*};
use std::{collections::HashMap, fs::File, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::{atomic::{AtomicUsize, Ordering::Relaxed}, Mutex}};

pub type S = Box<[u8]>;
fn bx(s: &[u8]) -> S { s.into() }

#[derive(Default)]
pub struct Msg { pub to: S, pub text: S, pub summary: S }
pub struct Call { pub id: S, pub name: S, pub kind: &'static str, pub title: S, pub msg: Option<Msg> }
/// One row as an event: the model's output (out), or what came back or was said to it.
pub struct Ev { pub t: f64, pub out: bool, pub msg: Option<S>, pub calls: Vec<Call>, pub stop: Option<S>, pub results: Vec<S>, pub errs: Vec<(S, bool)>, pub note: bool }
#[derive(Clone, Copy, Default)]
pub struct Use { pub t: f64, pub n: [i64; 4], pub sum: [i64; 2] }  // n: input, cache write, cache read, output; sum: (output, context) as the head counts them

#[derive(Default)]
pub struct State {
    pub first: Option<f64>, pub last: Option<f64>, pub cwd: Option<S>, pub ask: Option<S>, pub last_step: Option<S>, pub steps: i64, pub ctx: Option<i64>,
    pub seen: HashMap<S, Use>, pub title: Option<S>, marks: Vec<(u8, Option<S>)>, pub call: (bool, Option<S>),
    pub evs: Vec<Ev>, sends: Vec<S>,
}

impl State {
    pub fn feed(&mut self, e: V, line: &[u8], valid: bool) {
        let m = e.get("message");
        let t = e.get("timestamp").and_then(|t| t.str()).and_then(|t| ts(&t)).filter(|t| *t != 0.0);
        if t.is_some() { if self.first.is_none() { self.first = t; } self.last = t; }
        if self.cwd.is_none() { self.cwd = e.get("cwd").and_then(|c| c.str()).filter(|c| !c.is_empty()).map(|c| bx(&c)); }
        let kind = e.text("type");
        let (user, own) = (*kind == *b"user", *kind == *b"assistant");
        let c = m.and_then(|m| m.get("content"));
        if user && self.ask.is_none() {
            let t = text_of(c); let t = clean(&t);
            if !t.is_empty() && !is_note(&t) { self.ask = Some(bx(cut(&t, 400))); }
        }
        if let (Some(u), Some(id)) = (m.and_then(|m| m.get("usage")).filter(|u| u.truthy()), m.and_then(|m| m.get("id")).and_then(|i| i.str()).filter(|i| !i.is_empty())) {
            let n = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"].map(|k| u.int(k));
            let ctx = n[0] + n[1] + n[2];
            let x = self.seen.entry(bx(&id)).or_default();
            x.sum = [n[3], ctx];
            if let (true, Some(t)) = (own, t) { x.t = t; x.n = n; }
            self.ctx = Some(ctx);
        }
        if own {
            self.steps += 1;
            if is_list(c) { for b in c.unwrap().items() {
                if b.is("type", "tool_use") { if !b.is("name", "VoiceCallRecord") { self.last_step = Some(call_title(&b.text("name"), b.get("input")).into()); } }
                else if b.is("type", "text") { let t = b.text("text"); let t = strip(&t); if !t.is_empty() { self.last_step = Some(cat("wrote: ", cut(t, 120)).into()); } }
            } }
        }
        if self.title.is_none() && matches!(&*kind, b"summary" | b"custom-title") {
            self.title = ["summary", "title"].iter().find_map(|k| e.get(k)?.str().filter(|s| !s.is_empty()).map(|s| bx(&s)));
        }
        if *kind == *b"system" && e.is("subtype", "local_command") {
            if let Some(k) = call_mark(&e.text("content")) { self.marks.push((k, e.get("timestamp").and_then(|t| t.str()).map(|t| bx(&t)))); }
        }
        // the large request copies and bookkeeping rows say nothing about time spent
        if !valid || !(user || own) || line.starts_with(b"{\"type\":\"") && !line.starts_with(b"{\"type\":\"user\"") && !line.starts_with(b"{\"type\":\"assistant\"") { return; }
        let Some(t) = t else { return };
        let word = c.and_then(|c| c.str());  // the whole content as one text
        let blocks = || c.into_iter().flat_map(|c| c.items());
        let id = |b: V, k: &str| bx(&b.text(k));
        if own {
            let (mut calls, mut out) = (vec![], word.as_ref().is_some_and(|w| !strip(w).is_empty()));
            for b in blocks() {
                if b.is("type", "tool_use") {
                    let (name, inp) = (b.text("name"), b.get("input").filter(|i| i.is_obj()));
                    let g = |k: &str, n: usize| -> S { inp.and_then(|i| i.get(k)).filter(|v| v.truthy()).map_or(bx(b""), |v| bx(cut(&v.pystr(), n))) };
                    let msg = match &*name {
                        b"SendMessage" => { self.sends.push(id(b, "id")); Some(Msg { to: g("to", 9999), text: g("message", 30000), summary: g("summary", 200) }) }
                        b"Agent" | b"Task" => Some(Msg { to: bx(b""), text: g("prompt", 30000), summary: g("description", 200) }),
                        b"SubagentHandback" => Some(Msg { to: bx(b""), text: g("message", 30000), summary: bx(b"report") }),
                        _ => None,
                    };
                    calls.push(Call { id: id(b, "id"), kind: call_kind(&name, inp), title: call_title(&name, inp).into(), name: bx(&name), msg });
                    out = true;
                } else if b.is("type", "text") && !strip(&b.text("text")).is_empty() { out = true; }
            }
            if out {
                let get = |k| m.and_then(|m| m.get(k)).and_then(|v| v.str()).map(|v| bx(&v));
                self.evs.push(Ev { t, out: true, msg: get("id"), calls, stop: get("stop_reason"), results: vec![], errs: vec![], note: false });
            }
        } else {
            let (mut results, mut errs) = (vec![], vec![]);
            for b in blocks().filter(|b| b.is("type", "tool_result")) {
                let r = id(b, "tool_use_id");
                let hard = b.yes("is_error");
                if hard || says_failed(b) { errs.push((r.clone(), hard)); }
                results.push(r);
            }
            let texts = || blocks().filter(|b| b.is("type", "text"));
            let said = results.is_empty() && (word.as_ref().is_some_and(|w| !strip(w).is_empty()) || texts().any(|b| !strip(&b.text("text")).is_empty()));
            if !results.is_empty() || said {
                let note = results.is_empty() && (e.get("origin").is_some_and(|o| o.is("kind", "task-notification")) || e.yes("isCompactSummary")
                    || match &word { Some(w) => quiet_row(w), None => texts().all(|b| quiet_row(&b.text("text"))) });
                self.evs.push(Ev { t, out: false, msg: None, calls: vec![], stop: None, results, errs, note });
            }
        }
    }

    /// Takes in the State of the stretch right after this one.
    pub fn join(&mut self, b: State) {
        if self.first.is_none() { self.first = b.first; }
        if b.last.is_some() { self.last = b.last; }
        if self.cwd.is_none() { self.cwd = b.cwd; }
        if self.ask.is_none() { self.ask = b.ask; }
        if self.title.is_none() { self.title = b.title; }
        if b.last_step.is_some() { self.last_step = b.last_step; }
        if b.ctx.is_some() { self.ctx = b.ctx; }
        self.steps += b.steps;
        for (k, v) in b.seen { let x = self.seen.entry(k).or_default(); x.sum = v.sum; if v.t != 0.0 { x.t = v.t; x.n = v.n; } }
        for (k, when) in b.marks { if self.call.0 || k != 2 { self.call = (k == 0, when); } }
        self.sends.extend(b.sends);
        if !b.evs.is_empty() {
            let at = self.evs.len();
            self.evs.extend(b.evs);
            for ev in &mut self.evs[at..] { ev.errs.retain(|(id, hard)| *hard || self.sends.contains(id)); }
            self.evs.sort_by(|a, b| a.t.total_cmp(&b.t));
        }
    }
}

bin!(Msg { to, text, summary });
bin!(Call { id, name, kind, title, msg });
bin!(Ev { t, out, msg, calls, stop, results, errs, note });
bin!(Use { t, n, sum });
bin!(State { first, last, cwd, ask, last_step, steps, ctx, seen, title, marks, call, evs, sends });

/// Something that is built from a log, stretch by stretch.
pub trait Fold: Default + Send + Bin { fn feed(&mut self, e: V, line: &[u8], valid: bool); fn join(&mut self, b: Self); }
impl Fold for State { fn feed(&mut self, e: V, l: &[u8], v: bool) { State::feed(self, e, l, v) } fn join(&mut self, b: Self) { State::join(self, b) } }

pub struct Log<F> { file: (u64, u64), pub off: u64, mtime: i128, mark: Vec<u8>, pub acc: F }

#[cfg(unix)]
fn ident(m: &std::fs::Metadata) -> (u64, u64) { use std::os::unix::fs::MetadataExt; (m.dev(), m.ino()) }
#[cfg(not(unix))]
fn ident(m: &std::fs::Metadata) -> (u64, u64) { (0, m.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64)) }
pub fn mtime_ns(m: &std::fs::Metadata) -> i128 { m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i128) }

const UNIT: u64 = 1 << 21;

#[derive(Default)]
struct Reader { buf: Vec<u8>, tape: Tape }
impl Reader {
    /// Feeds the rows that start in [a, b) of the file, each up to its line end, wherever that is; where the last one ended.
    fn run<F: Fold>(&mut self, f: &mut File, from: u64, a: u64, b: u64, acc: &mut F) -> std::io::Result<u64> {
        let at = if a > from { a - 1 } else { a };  // the byte before: a row that starts exactly at a is ours
        f.seek(SeekFrom::Start(at))?;
        self.buf.clear();
        f.by_ref().take(b - at).read_to_end(&mut self.buf)?;
        let mut i = 0;
        if a > from { match self.buf.iter().position(|c| *c == b'\n') { Some(k) => i = k + 1, None => return Ok(from) } }
        let mut done = if a > from && i == 0 { from } else { at + i as u64 };
        let mut end = self.buf.len();
        while i < (b - at) as usize {
            let k = match memnl(&self.buf[i..end]) {
                Some(k) => i + k,
                None => {  // the row goes on past b
                    let mut scan = end;
                    loop {
                        let n = f.by_ref().take(1 << 18).read_to_end(&mut self.buf)?;
                        if n == 0 { return Ok(done); }  // a last line still being written: read next time
                        end = self.buf.len();
                        if let Some(k) = memnl(&self.buf[scan..end]) { break scan + k; }
                        scan = end;
                    }
                }
            };
            let line = &self.buf[i..k];

            let ok = std::str::from_utf8(line).is_ok();
            if ok { let e = self.tape.parse(line).filter(|e| e.is_obj()); if let Some(e) = e { acc.feed(e, line, true); } }
            else { let l = String::from_utf8_lossy(line).into_owned(); if let Some(e) = self.tape.parse(l.as_bytes()).filter(|e| e.is_obj()) { acc.feed(e, l.as_bytes(), false); } }
            i = k + 1;
            done = at + i as u64;
        }
        if self.buf.capacity() > 8 << 20 { self.buf = vec![]; }
        Ok(done)
    }
}

fn memnl(s: &[u8]) -> Option<usize> {  // the next line end, 32 bytes at a time
    let mut i = 0;
    for c in s.chunks_exact(32) { if c.iter().fold(false, |h, x| h | (*x == b'\n')) { return Some(i + c.iter().position(|x| *x == b'\n').unwrap()); } i += 32; }
    s[i..].iter().position(|x| *x == b'\n').map(|k| i + k)
}

pub struct Store<F> { pub logs: HashMap<PathBuf, Log<F>> }
impl<F> Default for Store<F> { fn default() -> Self { Store { logs: HashMap::new() } } }

impl<F: Fold> Store<F> {
    /// Brings these logs up to date with their files, on as many cores as there is work for.
    /// The bytes that were read.
    pub fn update(&mut self, paths: &[PathBuf]) -> u64 {
        struct Job<'a> { path: &'a Path, from: u64, a: u64, b: u64 }
        let (mut jobs, mut touched) = (vec![], vec![]);
        for p in paths {
            let Ok(m) = std::fs::metadata(p) else { self.logs.remove(p); continue };
            let (size, id, mt) = (m.len(), ident(&m), mtime_ns(&m));
            let stale = self.logs.get(p).is_some_and(|c| c.file != id || size < c.off || size == c.off && c.mtime != 0 && c.mtime != mt
                || size > c.off && !c.mark.is_empty() && !same(p, c.off, &c.mark));
            if stale { self.logs.remove(p); }
            let c = self.logs.entry(p.clone()).or_insert_with(|| Log { file: id, off: 0, mtime: 0, mark: vec![], acc: F::default() });
            if c.off == size { continue; }
            let from = c.off;
            let mut a = from;
            while a < size { let b = (a + UNIT).min(size); jobs.push(Job { path: p, from, a, b }); a = b; }
            touched.push((p, size, mt));
        }
        if jobs.is_empty() { return 0; }
        // big ones first costs nothing here: units are about the same size
        let next = AtomicUsize::new(0);
        let done: Mutex<Vec<Option<(F, u64)>>> = Mutex::new((0..jobs.len()).map(|_| None).collect());
        let work = || {
            let mut r = Reader::default();
            loop {
                let i = next.fetch_add(1, Relaxed);
                let Some(j) = jobs.get(i) else { break };
                let mut acc = F::default();
                let end = File::open(j.path).and_then(|mut f| r.run(&mut f, j.from, j.a, j.b, &mut acc)).unwrap_or(j.from);
                done.lock().unwrap()[i] = Some((acc, end));
            }
        };
        let bytes: u64 = jobs.iter().map(|j| j.b - j.a).sum();
        let n = if bytes < 1 << 20 { 1 } else { threads().min(jobs.len()) };
        if n == 1 { work() } else { std::thread::scope(|s| { for _ in 0..n { s.spawn(work); } }); }
        for (j, r) in jobs.iter().zip(done.into_inner().unwrap()) {
            let (Some((acc, end)), Some(c)) = (r, self.logs.get_mut(j.path)) else { continue };
            c.acc.join(acc);
            c.off = c.off.max(end);
        }
        for (p, size, mt) in touched {
            let Some(c) = self.logs.get_mut(p) else { continue };
            c.mtime = if c.off == size { mt } else { 0 };
            let n = c.off.min(64);
            c.mark = vec![0; n as usize];
            if File::open(p).and_then(|mut f| { f.seek(SeekFrom::Start(c.off - n))?; f.read_exact(&mut c.mark) }).is_err() { c.mark.clear(); }
        }
        bytes
    }

    pub fn put(&self, paths: &[PathBuf], o: &mut Vec<u8>) {
        let l: Vec<_> = paths.iter().filter_map(|p| Some((p, self.logs.get(p)?))).collect();
        l.len().put(o);
        for (p, l) in l { p.put(o); l.file.put(o); l.off.put(o); l.mtime.put(o); o.push(l.mark.len() as u8); o.extend(&l.mark); l.acc.put(o); }
    }
    pub fn get(&mut self, i: &mut In) -> Option<()> {
        for _ in 0..usize::get(i)? {
            let (p, file, off, mtime) = (PathBuf::get(i)?, Bin::get(i)?, u64::get(i)?, i128::get(i)?);
            let n = u8::get(i)? as usize;
            let l = Log { file, off, mtime, mark: i.take(n)?.to_vec(), acc: F::get(i)? };
            self.logs.entry(p).or_insert(l);
        }
        Some(())
    }
}

fn same(p: &Path, off: u64, mark: &[u8]) -> bool {
    let mut b = vec![0; mark.len()];
    File::open(p).and_then(|mut f| { f.seek(SeekFrom::Start(off - mark.len() as u64))?; f.read_exact(&mut b) }).is_ok() && b == mark
}

pub fn threads() -> usize {
    static N: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *N.get_or_init(|| std::env::var("TK_THREADS").ok().and_then(|v| v.parse().ok()).unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()).min(8)))
}
