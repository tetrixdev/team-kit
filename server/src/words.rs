//! What a row of a log says: titles for tool calls, what sort of work a call is, notes and commands.
//! Written out by hand instead of with regular expressions; compare.py holds the answers against the Python they replace.
use crate::{json::{cp, K, V}, py::*};
use std::borrow::Cow;

pub fn text_of(c: Option<V>) -> Vec<u8> {
    let Some(c) = c else { return vec![] };
    if let Some(s) = c.str() { return s.into_owned(); }
    let mut o = vec![];
    for (i, b) in c.items().filter(|b| b.is("type", "text")).enumerate() { if i > 0 { o.push(b'\n'); } o.extend_from_slice(&b.text("text")); }
    o
}

/// The text without system reminders and caveats, stripped.
pub fn clean(t: &[u8]) -> Cow<'_, [u8]> {
    let mut out: Option<Vec<u8>> = None;
    let (mut from, mut i) = (0, 0);
    while let Some(k) = find(t, b"<", i) {
        i = k + 1;
        for (open, close) in [("<system-reminder>", "</system-reminder>"), ("<local-command-caveat>", "</local-command-caveat>")] {
            if t[k..].starts_with(open.as_bytes()) {
                if let Some(e) = find(t, close.as_bytes(), k + open.len()) {
                    out.get_or_insert_with(Vec::new).extend_from_slice(&t[from..k]);
                    from = e + close.len(); i = from;
                }
            }
        }
    }
    match out { Some(mut o) => { o.extend_from_slice(&t[from..]); Cow::Owned(strip(&o).to_vec()) } None => Cow::Borrowed(strip(t)) }
}

pub fn tail(p: &[u8]) -> Vec<u8> { if chars(p) <= 58 { p.to_vec() } else { cat("…", last(p, 57)) } }
pub fn head(t: &[u8], n: usize) -> Vec<u8> {
    let mut o = vec![];
    for w in split(t) { if !o.is_empty() { o.push(b' '); } o.extend_from_slice(w); if o.len() > n * 4 + 8 { break; } }
    if chars(&o) <= n { o } else { join(&[cut(&o, n - 1), "…".as_bytes()]) }
}

pub fn call_title(name: &[u8], inp: Option<V>) -> Vec<u8> {
    let g = |ks: &[&str]| -> Vec<u8> {
        for k in ks { if let Some(s) = inp.and_then(|i| i.get(k)).and_then(|v| v.str()) { let s = strip(&s); if !s.is_empty() { return s.to_vec(); } } }
        vec![]
    };
    match name {
        b"Bash" => { let d = g(&["description"]); if d.is_empty() { cat("$ ", head(&g(&["command"]), 72)) } else { d } }
        b"Read" => cat("Read ", tail(&g(&["file_path"]))),
        b"Write" => cat("Wrote ", tail(&g(&["file_path"]))),
        b"Edit" | b"MultiEdit" | b"NotebookEdit" => cat("Edited ", tail(&g(&["file_path", "notebook_path"]))),
        b"Grep" | b"Glob" => cat("Searched for ", head(&g(&["pattern"]), 50)),
        b"Agent" | b"Task" => cat("Delegated: ", head(&g(&["description", "prompt"]), 72)),
        b"WebSearch" => cat("Searched the web: ", head(&g(&["query"]), 50)),
        b"WebFetch" => cat("Read ", head(&g(&["url"]), 60)),
        b"Skill" => cat("Skill: ", g(&["skill"])),
        b"ToolSearch" => b"Loaded tools".to_vec(),
        b"SubagentHandback" => b"Reported back".to_vec(),
        b"SendMessage" => cat("Messaged ", g(&["to"])),
        _ if name.starts_with(b"mcp__") => {
            let mut parts = vec![]; let mut rest = name;
            while let Some(k) = find(rest, b"__", 0) { parts.push(&rest[..k]); rest = &rest[k + 2..]; }
            parts.push(rest);
            let mut o: Vec<u8> = parts[parts.len() - 1].iter().map(|c| if *c == b'_' { b' ' } else { *c }).collect();
            o.extend(b" ("); o.extend_from_slice(parts[1]); o.push(b')');
            let x = g(&["agent", "query", "slug", "title"]);
            if !x.is_empty() { o.extend(b": "); o.extend(head(&x, 40)); }
            o
        }
        _ => name.to_vec(),
    }
}

const NOTES: [(&str, &str); 4] = [("<task-notification>", "Background task finished"), ("<command-name>", "Command"), ("<local-command", "Command output"),
    ("Another Claude session sent a message", "Report from a helper")];

pub fn is_note(t: &[u8]) -> bool { let h = cut(t, 200); NOTES.iter().any(|(m, _)| find(h, m.as_bytes(), 0).is_some()) }

pub fn note_of(t: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let h = cut(t, 200);
    let (mark, label) = NOTES.iter().find(|(m, _)| find(h, m.as_bytes(), 0).is_some())?;
    Some(match *mark {
        "<command-name>" => {
            let out = between(t, "<local-command-stdout>", "</local-command-stdout>").map_or(vec![], |x| strip(x.0).to_vec());
            let name = between(t, "<command-name>", "</command-name>").map(|(n, e)| {
                let args = if t[e..].starts_with(b"<command-args>") { between(&t[e..], "<command-args>", "</command-args>").map_or(&b""[..], |x| x.0) } else { b"" };
                strip(&join(&[n, b" ", args])).to_vec()
            });
            (name.unwrap_or_else(|| label.as_bytes().to_vec()), out)
        }
        "<task-notification>" => (between(t, "<summary>", "</summary>").map_or(label.as_bytes().to_vec(), |x| strip(x.0).to_vec()), vec![]),
        _ => (label.as_bytes().to_vec(), strip(&untag(t)).to_vec()),
    })
}

/// Without tags: <[/\\]*[A-Za-z][^<>]*>
fn untag(t: &[u8]) -> Vec<u8> {
    let (mut o, mut i) = (Vec::with_capacity(t.len()), 0);
    while i < t.len() {
        if t[i] == b'<' {
            let mut j = i + 1;
            while matches!(t.get(j), Some(b'/' | b'\\')) { j += 1; }
            if t.get(j).is_some_and(u8::is_ascii_alphabetic) {
                while j < t.len() && t[j] != b'<' && t[j] != b'>' { j += 1; }
                if t.get(j) == Some(&b'>') { i = j + 1; continue; }
            }
        }
        o.push(t[i]); i += 1;
    }
    o
}

/// Whether a SendMessage result says it did not arrive: {"success":false,...} without is_error.
pub fn says_failed(b: V) -> bool {
    let Some(c) = b.get("content") else { return false };
    // (most results are long: look at the first text block, and only then at the whole)
    let first = if c.is_str() { Some(c) } else { c.items().find(|b| b.is("type", "text")).and_then(|b| b.get("text")) };
    if first.is_none_or(|f| { let r = f.raw(); let r = lstrip(r); !(r.first().is_none_or(|c| *c == b'{' || *c == b'\\')) }) { return false; }
    let t = text_of(Some(c));
    let mut s = lstrip(&t);
    for w in [&b"{"[..], b"\"success\"", b":", b"false"] { let Some(r) = s.strip_prefix(w) else { return false }; s = if w == b"false" { r } else { lstrip(r) }; }
    s.is_empty() || !is_word(cp(s, 0).0)
}

/// The '/voice call' marks: 0 started, 1 ended, 2 not on a call.
pub fn call_mark(t: &[u8]) -> Option<u8> {
    let (open, mut i) = (b"<local-command-stdout>", 0);
    while let Some(k) = find(t, open, i) {
        let r = &t[k + open.len()..];
        for (n, w) in ["Started a call", "Ended the call", "Not on a call"].iter().enumerate() { if r.starts_with(w.as_bytes()) { return Some(n as u8); } }
        i = k + 1;
    }
    None
}

fn word_end(s: &[u8], i: usize) -> bool { i >= s.len() || !is_word(cp(s, i).0) }
fn skip_ws(s: &[u8], i: usize) -> usize { s.len() - lstrip(&s[i.min(s.len())..]).len() }

fn read_shell(s: &[u8]) -> bool {
    let mut i = 0;
    loop {  // cd <somewhere> && (or ;), any number of times
        if !s[i..].starts_with(b"cd") { break; }
        let a = i + 2;
        let Some(e) = s[a..].iter().position(|c| matches!(c, b';' | b'&' | b'|')).map(|k| a + k) else { break };
        if e == a || !is_space(cp(s, a).0) || chars(&s[a..e]) < 2 { break; }
        let n = if s[e] == b';' { 1 } else if s[e..].starts_with(b"&&") { 2 } else { break };
        i = skip_ws(s, e + n);
    }
    let r = &s[i..];
    if ["grep", "rg", "find", "cat", "ls", "head", "tail"].iter().any(|w| r.starts_with(w.as_bytes()) && word_end(r, w.len())) { return true; }
    if !r.starts_with(b"sed") { return false; }
    let j = skip_ws(r, 3);
    j > 3 && r[j..].starts_with(b"-n") && word_end(r, j + 2)
}

/// At the very end, or before a last line end (Python's $).
fn at_end(s: &[u8], i: usize) -> bool { i == s.len() || (i + 1 == s.len() && s[i] == b'\n') }

/// Heredoc bodies are data: each goes, up to its end word; "cat <<EOF" stays.
fn no_heredocs(s: &[u8]) -> Vec<u8> {
    let (mut o, mut i) = (vec![], 0);
    'scan: while i < s.len() {
        if s[i..].starts_with(b"<<") {
            for dash in [true, false] {
                let mut j = i + 2;
                if dash { if s.get(j) != Some(&b'-') { continue; } j += 1; }
                j = skip_ws(s, j);
                let q = s.get(j).copied().filter(|c| matches!(c, b'\'' | b'"'));
                if q.is_some() { j += 1; }
                let a = j;
                while j < s.len() { let (c, n) = cp(s, j); if !is_word(c) { break; } j += n; }
                let w = &s[a..j.min(s.len())];
                if w.is_empty() || q.is_some() && s.get(j) != q.as_ref() { continue; }
                let Some(nl) = find(s, b"\n", j) else { continue };
                let mut p = nl + 1;
                let end = loop {
                    if s.get(p) == Some(&b'\n') {
                        let blank = |mut k: usize| { while matches!(s.get(k), Some(b' ' | b'\t')) { k += 1; } k };
                        let k = blank(p + 1);
                        if s[k..].starts_with(w) { let k = blank(k + w.len()); if k == s.len() || s[k] == b'\n' { break k; } }
                    }
                    if at_end(s, p) { break p; }
                    p += 1;
                };
                let whole = &s[i..end];
                o.extend_from_slice(whole.split(|c| *c == b'\n').next().unwrap());
                i = end;
                continue 'scan;
            }
        }
        o.push(s[i]); i += 1;
    }
    o
}

/// Quoted text becomes the word Q; a # comment outside quotes goes.
fn no_quotes(s: &[u8]) -> Vec<u8> {
    let (mut o, mut i) = (vec![], 0);
    while i < s.len() {
        match s[i] {
            b'\'' => if let Some(e) = find(s, b"'", i + 1) { o.extend(b" Q "); i = e + 1; continue; },
            b'"' => {
                let mut j = i + 1;
                while j < s.len() && s[j] != b'"' { if s[j] == b'\\' { if j + 1 >= s.len() || s[j + 1] == b'\n' { j = s.len(); break; } j += 2; } else { j += 1; } }
                if j < s.len() { o.extend(b" Q "); i = j + 1; continue; }
            }
            b'#' if i == 0 || matches!(s[i - 1], b';' | b'&' | b'|' | b'(') || is_space(cp(s, { let mut k = i - 1; while k > 0 && s[k] & 0xc0 == 0x80 { k -= 1; } k }).0) => {
                while i < s.len() && s[i] != b'\n' { i += 1; } continue;
            }
            _ => {}
        }
        o.push(s[i]); i += 1;
    }
    o
}

/// Whether a shell command mostly waits: sleep, wait, watch, a loop, tail -f.
pub fn waits(cmd: &[u8]) -> bool {
    for part in no_quotes(&no_heredocs(cmd)).split(|c| b";&|\n(){}`".contains(c)) {
        let w: Vec<&[u8]> = split(part).collect();
        let mut w = &w[..];
        while let Some(f) = w.first() { if ["do", "then", "else", "!", "time", "nohup", "sudo", "exec"].iter().any(|x| x.as_bytes() == *f) || f.contains(&b'=') && f[0] != b'-' { w = &w[1..]; } else { break; } }
        if w.first() == Some(&&b"timeout"[..]) { w = &w[1..]; while w.first().is_some_and(|f| f[0] == b'-') { w = &w[1..]; } w = w.get(1..).unwrap_or(&[]); }
        let Some(f) = w.first() else { continue };
        if ["sleep", "wait", "watch", "inotifywait", "while", "until"].iter().any(|x| x.as_bytes() == *f) { return true; }
        if *f == b"tail" && w[1..].iter().any(|x| x.starts_with(b"--follow") && (x.len() == 8 || x[8] == b'=') || x[0] == b'-' && {
            (1..x.len()).take_while(|k| x[*k] != b'-').any(|k| matches!(x[k], b'f' | b'F') && { let mut j = k + 1; while j < x.len() { let (c, n) = cp(x, j); if !is_word(c) { break; } j += n; } j >= x.len() })
        }) { return true; }
    }
    false
}

pub fn call_kind(name: &[u8], inp: Option<V>) -> &'static str {
    match name {
        b"AskUserQuestion" => return "ask",
        b"Agent" | b"Task" | b"SendMessage" | b"SubagentHandback" | b"Workflow" | b"VoiceCallRecord" => return "talk",
        b"Edit" | b"MultiEdit" | b"Write" | b"NotebookEdit" => return "edit",
        b"Read" | b"WebFetch" | b"WebSearch" | b"Grep" | b"Glob" | b"ToolSearch" | b"Skill" => return "read",
        _ if name.starts_with(b"ListMcpResources") => return "read",
        b"Bash" => {}
        _ => return "run",
    }
    let cmd = inp.and_then(|i| i.get("command")).filter(|c| c.truthy()).map_or(vec![], |c| c.pystr());
    let mut c = lstrip(&cmd);
    while c.first() == Some(&b'#') { c = find(c, b"\n", 0).map_or(&b""[..], |k| lstrip(&c[k + 1..])); }  // leading comment lines say nothing
    if !c.is_empty() && read_shell(c) && !waits(c) { "read" } else { "run" }
}

/// A slash command, its output, or a bookkeeping row: starts no work by itself.
pub fn quiet_row(t: &[u8]) -> bool {
    let s = lstrip(t);
    if let Some(r) = s.strip_prefix(b"<command-name>").or(s.strip_prefix(b"<command-message>")) { let _ = r; return true; }
    if let Some(r) = s.strip_prefix(b"<local-command-") { let mut j = 0; while j < r.len() { let (c, n) = cp(r, j); if !is_word(c) { break; } j += n; } return j > 0 && r.get(j) == Some(&b'>'); }
    if let Some(r) = s.strip_prefix(b"<system-reminder>") { return lstrip(r).starts_with(b"<tools-used-before-summary>"); }
    if s.first() != Some(&b'/') || !s.get(1).is_some_and(u8::is_ascii_lowercase) { return false; }
    let mut j = 2;
    while j < s.len() { let (c, n) = cp(s, j); if !is_word(c) && c != 58 && c != 45 { return is_space(c); } j += n; }
    true
}

pub fn is_list(v: Option<V>) -> bool { v.is_some_and(|v| v.kind() == K::Arr) }
