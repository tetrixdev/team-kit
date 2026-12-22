//! Agent files: their frontmatter, and which roles a session has.
use crate::{json::Tape, py::*, views::App};
use std::path::{Path, PathBuf};

pub struct Def { pub kind: Vec<u8>, pub name: Vec<u8>, pub description: Vec<u8>, pub source: String, pub file: Option<String> }

/// The plain text of one simple YAML value: quoted, folded, or a list (joined with commas).
pub fn value(v: &str) -> String {
    let st = |s: &str| String::from_utf8_lossy(strip(s.as_bytes())).into_owned();
    let mut l = v.split('\n');
    let first = l.next().unwrap();
    let more: Vec<&str> = l.collect();
    if first.starts_with(['|', '>']) && first[1..].chars().all(|c| c == '-' || c == '+' || c.is_numeric()) { return st(&more.join(if first.starts_with('|') { "\n" } else { " " })); }
    if first.is_empty() && !more.is_empty() && more.iter().all(|x| x.starts_with('-')) { return more.iter().map(|x| value(&st(&x[1..]))).collect::<Vec<_>>().join(", "); }
    let mut one = st(&std::iter::once(first).chain(more).collect::<Vec<_>>().join(" "));
    let b = one.as_bytes();
    if let Some(q @ (b'"' | b'\'')) = b.first().copied() {  // a comment after a quoted text
        let mut i = 1;
        while i < b.len() { if q == b'"' && b[i] == b'\\' { i += 2; } else if b[i] == q { if q == b'\'' && b.get(i + 1) == Some(&q) { i += 2; } else { break; } } else { i += 1; } }
        if i < b.len() { let r = lstrip(&b[i + 1..]); if r.len() < b.len() - i - 1 && r.first() == Some(&b'#') { one.truncate(i + 1); } }
    }
    let inner = |s: &str| s[1..s.len() - 1].to_string();
    if one.len() > 1 && one.starts_with('[') && one.ends_with(']') { return inner(&one).split(',').map(st).filter(|x| !x.is_empty()).map(|x| value(&x)).collect::<Vec<_>>().join(", "); }
    if one.len() > 1 && one.starts_with('"') && one.ends_with('"') { let mut t = Tape::default(); return t.parse(one.as_bytes()).and_then(|v| v.str()).map_or(inner(&one), |s| String::from_utf8_lossy(&s).into_owned()); }
    if one.len() > 1 && one.starts_with('\'') && one.ends_with('\'') { return inner(&one).replace("''", "'"); }
    let b = one.as_bytes();
    let cut = (0..b.len()).find(|i| b[*i] == b'#' && *i > 0 && b[i - 1].is_ascii_whitespace()).map_or(one.len(), |i| i - 1);
    st(&one[..cut])
}

/// The fields of an agent file's frontmatter; None without one.
pub fn frontmatter(text: &str) -> Option<Vec<(String, String)>> {
    let t = text.strip_prefix('\u{feff}').unwrap_or(text);
    let blank = |l: &str| l.starts_with("---") && l[3..].chars().all(|c| c == ' ' || c == '\t');
    let mut lines = t.split('\n');
    if !blank(lines.next()?) { return None; }
    let (mut f, mut on, mut closed): (Vec<(String, String)>, bool, bool) = (vec![], false, false);
    for l in lines {
        if blank(l) { closed = true; break; }
        let n = l.bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-').count();
        let rest = l[n..].trim_start_matches([' ', '\t']);
        if n > 0 && !l.starts_with(|c: char| c.is_ascii_digit() || c == '-') && rest.starts_with(':') && rest[1..].chars().next().is_none_or(|c| is_space(c as u32)) {
            let v = String::from_utf8_lossy(strip(&rest.as_bytes()[1..])).into_owned();
            match f.iter_mut().find(|x| x.0 == l[..n]) { Some(x) => { x.1 = v; let k = f.iter().position(|x| x.0 == l[..n]).unwrap(); let x = f.remove(k); f.push(x); } None => f.push((l[..n].into(), v)) }
            on = true;
        } else if on && (l.starts_with([' ', '\t']) && !l.trim().is_empty() || l.starts_with("- ") || l.starts_with("-\t")) {
            let x = f.last_mut().unwrap(); x.1.push('\n'); x.1.push_str(&String::from_utf8_lossy(strip(l.as_bytes())));
        } else if !strip(l.as_bytes()).is_empty() { on = false; }
    }
    closed.then(|| f.into_iter().map(|(k, v)| (k, value(&v))).collect())
}

/// The plugin's roles, the person's and the project's.
pub fn definitions(app: &App, cwd: Option<&[u8]>) -> Vec<Def> {
    let mut defs: Vec<Def> = vec![];
    let mut from: Vec<(PathBuf, &str)> = vec![(app.root.join("agents"), "team-kit:"), (app.home.join(".claude/agents"), "")];
    if let Some(c) = cwd { from.push((Path::new(&*String::from_utf8_lossy(c)).join(".claude/agents"), "")); }
    for (dir, prefix) in from {
        let mut files: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|f| f.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".md") && !n.starts_with('.')).collect();
        files.sort();
        for n in files {
            let f = dir.join(&n);
            let Ok(b) = std::fs::read(&f) else { continue };
            let Some(fm) = frontmatter(&String::from_utf8_lossy(&b).replace("\r\n", "\n")) else { continue };
            let get = |k: &str| fm.iter().find(|x| x.0 == k).map_or("", |x| &x.1);
            if get("name").is_empty() { continue; }
            let kind = format!("{prefix}{}", get("name")).into_bytes();
            let d = Def { kind: kind.clone(), name: get("name").into(), description: get("description").into(), source: dir.to_string_lossy().into(), file: Some(f.to_string_lossy().into()) };
            match defs.iter_mut().find(|x| x.kind == kind) { Some(x) => *x = d, None => defs.push(d) }
        }
    }
    defs
}
