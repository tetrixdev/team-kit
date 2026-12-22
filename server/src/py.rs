//! The few Python string and time rules the page's data depends on, on WTF-8 bytes.
use crate::json::cp;
use std::borrow::Cow;

pub fn is_space(c: u32) -> bool { matches!(c, 9..=13 | 28..=32 | 0x85 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000) }
pub fn is_word(c: u32) -> bool { if c < 128 { (c as u8).is_ascii_alphanumeric() || c == 95 } else { char::from_u32(c).is_some_and(char::is_alphanumeric) } }

fn back(s: &[u8], mut e: usize) -> usize { e -= 1; while e > 0 && s[e] & 0xc0 == 0x80 { e -= 1; } e }
pub fn lstrip(s: &[u8]) -> &[u8] { let mut i = 0; while i < s.len() { let (c, n) = cp(s, i); if !is_space(c) { break; } i += n; } &s[i.min(s.len())..] }
pub fn rstrip(s: &[u8]) -> &[u8] { let mut e = s.len(); while e > 0 { let b = back(s, e); if !is_space(cp(s, b).0) { break; } e = b; } &s[..e] }
pub fn strip(s: &[u8]) -> &[u8] { rstrip(lstrip(s)) }
pub fn split(s: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut i = 0;
    std::iter::from_fn(move || {
        while i < s.len() { let (c, n) = cp(s, i); if !is_space(c) { break; } i += n; }
        if i >= s.len() { return None; }
        let a = i;
        while i < s.len() { let (c, n) = cp(s, i); if is_space(c) { break; } i += n; }
        i = i.min(s.len());
        Some(&s[a..i])
    })
}
/// s[:n] in characters.
pub fn cut(s: &[u8], n: usize) -> &[u8] {
    if s.len() <= n { return s; }
    let mut k = 0;
    for (i, c) in s.iter().enumerate() { if c & 0xc0 != 0x80 { if k == n { return &s[..i]; } k += 1; } }
    s
}
pub fn chars(s: &[u8]) -> usize { s.iter().filter(|c| **c & 0xc0 != 0x80).count() }
/// s[-n:] in characters.
pub fn last(s: &[u8], n: usize) -> &[u8] { let mut e = s.len(); for _ in 0..n { if e == 0 { break; } e = back(s, e); } &s[e..] }

pub fn find(s: &[u8], w: &[u8], from: usize) -> Option<usize> {
    if from > s.len() || w.is_empty() { return None; }
    let (f, mut i) = (w[0], from);
    while let Some(k) = s[i..].iter().position(|c| *c == f) { i += k; if s[i..].starts_with(w) { return Some(i); } i += 1; }
    None
}
/// The text between the first `open` and the next `close`.
pub fn between<'a>(s: &'a [u8], open: &str, close: &str) -> Option<(&'a [u8], usize)> {
    let a = find(s, open.as_bytes(), 0)? + open.len();
    let b = find(s, close.as_bytes(), a)?;
    Some((&s[a..b], b + close.len()))
}

fn days(y: i64, m: i64, d: i64) -> i64 {  // from 1970-01-01 (Howard Hinnant's days_from_civil, public domain)
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

/// Epoch seconds of an ISO time such as Claude Code writes ("2026-12-01T10:00:00.123Z"), as datetime.timestamp() gives them.
pub fn ts(s: &[u8]) -> Option<f64> {
    let num = |a: usize, b: usize| -> Option<i64> { let t = s.get(a..b)?; if !t.iter().all(u8::is_ascii_digit) { return None; } Some(t.iter().fold(0, |x, c| x * 10 + (c - b'0') as i64)) };
    let at = |i: usize| s.get(i).copied();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if at(4)? != b'-' || at(7)? != b'-' || !(1..=12).contains(&mo) || d < 1 || d > [31, 28 + (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) as i64, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo as usize - 1] { return None; }
    at(10)?;
    let (h, mi, se) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if at(13)? != b':' || at(16)? != b':' || h > 23 || mi > 59 || se > 59 { return None; }
    let (mut i, mut us, mut n) = (19, 0i64, 0);
    if matches!(at(i), Some(b'.' | b',')) { i += 1; while let Some(c @ b'0'..=b'9') = at(i) { if n < 6 { us = us * 10 + (c - b'0') as i64; n += 1; } i += 1; } if n == 0 { return None; } }
    for _ in n..6 { us *= 10; }
    let off = match at(i)? { b'Z' if s.len() == i + 1 => 0, c @ (b'+' | b'-') if s.len() == i + 6 && at(i + 3) == Some(b':') => (num(i + 1, i + 3)? * 3600 + num(i + 4, i + 6)? * 60) * if c == b'-' { -1 } else { 1 }, _ => return None };
    let secs = days(y, mo, d) * 86400 + h * 3600 + mi * 60 + se - off;
    Some((secs * 1_000_000 + us) as f64 / 1e6)
}

/// sum() of floats as Python 3.12 and later add them (Neumaier's compensation).
pub fn sum(it: impl Iterator<Item = f64>) -> Option<f64> {
    let (mut s, mut c, mut any) = (0.0f64, 0.0f64, false);
    for x in it { any = true; let t = s + x; c += if s.abs() >= x.abs() { (s - t) + x } else { (x - t) + s }; s = t; }
    any.then(|| if c != 0.0 && c.is_finite() { s + c } else { s })
}

pub fn lower(s: &[u8]) -> String { String::from_utf8_lossy(s).to_lowercase() }
pub fn join(parts: &[&[u8]]) -> Vec<u8> { parts.concat() }
pub fn cat<'a>(p: &str, s: impl Into<Cow<'a, [u8]>>) -> Vec<u8> { let mut o = p.as_bytes().to_vec(); o.extend_from_slice(&s.into()); o }
