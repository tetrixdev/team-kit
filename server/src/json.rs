//! JSON as Python's json module reads and writes it. A row is parsed into a flat tape that is reused
//! from row to row, and strings stay slices of the row until somebody asks for them: most of a
//! transcript is tool output that no view shows.
//! Strings are WTF-8 bytes: a lone surrogate (JavaScript cuts emoji in half) survives as in Python.
use std::borrow::Cow;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum K { Null, True, False, Num, Str, StrE, Arr, Obj }

#[derive(Clone, Copy)]
pub struct Node { k: K, a: u32, b: u32, next: u32 }  // a..b: bytes of the row; next: the node after this one's children

#[derive(Default)]
pub struct Tape { n: Vec<Node> }

const DEPTH: u32 = 900;

/// The next byte that ends or breaks a plain run inside a string: a quote, a backslash or a control character.
#[inline]
fn stop(s: &[u8], mut i: usize) -> usize {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        use std::arch::x86_64::*;  // SSE2: part of every x86_64
        let (q, bs, lo) = (_mm_set1_epi8(b'"' as i8), _mm_set1_epi8(b'\\' as i8), _mm_set1_epi8(0x1f));
        while i + 16 <= s.len() {
            let x = _mm_loadu_si128(s.as_ptr().add(i) as *const __m128i);
            let m = _mm_or_si128(_mm_or_si128(_mm_cmpeq_epi8(x, q), _mm_cmpeq_epi8(x, bs)), _mm_cmpeq_epi8(_mm_min_epu8(x, lo), x));
            let m = _mm_movemask_epi8(m);
            if m != 0 { return i + m.trailing_zeros() as usize; }
            i += 16;
        }
    }
    #[cfg(target_arch = "aarch64")]
    unsafe {
        use std::arch::aarch64::*;  // NEON: part of every aarch64
        while i + 16 <= s.len() {
            let x = vld1q_u8(s.as_ptr().add(i));
            let m = vorrq_u8(vorrq_u8(vceqq_u8(x, vdupq_n_u8(b'"')), vceqq_u8(x, vdupq_n_u8(b'\\'))), vcleq_u8(x, vdupq_n_u8(0x1f)));
            let m = vget_lane_u64::<0>(vreinterpret_u64_u8(vshrn_n_u16::<4>(vreinterpretq_u16_u8(m))));
            if m != 0 { return i + (m.trailing_zeros() / 4) as usize; }
            i += 16;
        }
    }
    while i < s.len() && s[i] != b'"' && s[i] != b'\\' && s[i] >= 0x20 { i += 1; }
    i
}

struct P<'a> { s: &'a [u8], i: usize, n: &'a mut Vec<Node> }

impl P<'_> {
    #[inline]
    fn ws(&mut self) { while let Some(b' ' | b'\n' | b'\r' | b'\t') = self.s.get(self.i) { self.i += 1; } }
    #[inline]
    fn push(&mut self, k: K, a: usize, b: usize) -> usize { let at = self.n.len(); self.n.push(Node { k, a: a as u32, b: b as u32, next: at as u32 + 1 }); at }
    fn string(&mut self) -> Option<()> {
        let a = self.i + 1;
        let (mut i, mut esc) = (a, false);
        loop {
            i = stop(self.s, i);
            match self.s.get(i)? {
                b'"' => break,
                b'\\' => {
                    esc = true;
                    match self.s.get(i + 1)? {
                        b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => i += 2,
                        b'u' => { if !self.s.get(i + 2..i + 6)?.iter().all(u8::is_ascii_hexdigit) { return None; } i += 6; }
                        _ => return None,
                    }
                }
                _ => return None,  // a control character: not JSON
            }
        }
        self.push(if esc { K::StrE } else { K::Str }, a, i);
        self.i = i + 1;
        Some(())
    }
    fn word(&mut self, w: &[u8], k: K) -> Option<()> {
        if !self.s[self.i..].starts_with(w) { return None; }
        self.push(k, self.i, self.i + w.len()); self.i += w.len(); Some(())
    }
    fn number(&mut self) -> Option<()> {
        let (a, s) = (self.i, self.s);
        let d = |mut j: usize| { while s.get(j).is_some_and(u8::is_ascii_digit) { j += 1; } j };
        let mut j = a + (s[a] == b'-') as usize;
        if s[j..].starts_with(b"Infinity") { self.i = j + 8; self.push(K::Num, a, self.i); return Some(()); }
        let e = if s.get(j) == Some(&b'0') { j + 1 } else { d(j) };
        if e == j { return None; }
        j = e;
        if s.get(j) == Some(&b'.') && d(j + 1) > j + 1 { j = d(j + 1); }
        if let Some(b'e' | b'E') = s.get(j) {
            let k = j + 1 + matches!(s.get(j + 1), Some(b'+' | b'-')) as usize;
            if d(k) > k { j = d(k); }
        }
        self.push(K::Num, a, j); self.i = j; Some(())
    }
    fn value(&mut self, depth: u32) -> Option<()> {
        if depth > DEPTH { return None; }
        match *self.s.get(self.i)? {
            b'"' => self.string(),
            c @ (b'{' | b'[') => {
                let (obj, close) = (c == b'{', if c == b'{' { b'}' } else { b']' });
                let at = self.push(if obj { K::Obj } else { K::Arr }, self.i, self.i);
                self.i += 1; self.ws();
                if self.s.get(self.i) == Some(&close) { self.i += 1; } else {
                    loop {
                        if obj {
                            if self.s.get(self.i) != Some(&b'"') { return None; }
                            self.string()?; self.ws();
                            if self.s.get(self.i) != Some(&b':') { return None; }
                            self.i += 1; self.ws();
                        }
                        self.value(depth + 1)?; self.ws();
                        match self.s.get(self.i)? { b',' => { self.i += 1; self.ws(); } x if *x == close => { self.i += 1; break; } _ => return None }
                    }
                }
                let next = self.n.len() as u32;
                self.n[at].next = next; self.n[at].b = self.i as u32;
                Some(())
            }
            b't' => self.word(b"true", K::True), b'f' => self.word(b"false", K::False), b'n' => self.word(b"null", K::Null),
            b'N' => self.word(b"NaN", K::Num), b'I' => self.word(b"Infinity", K::Num),
            _ => self.number(),
        }
    }
}

impl Tape {
    /// The value in s, or None when Python's json.loads would raise ValueError.
    pub fn parse<'a>(&'a mut self, s: &'a [u8]) -> Option<V<'a>> {
        self.n.clear();
        let mut p = P { s, i: 0, n: &mut self.n };
        p.ws(); p.value(0)?; p.ws();
        if p.i != s.len() { return None; }
        Some(V { s, n: &self.n, i: 0 })
    }
}

#[derive(Clone, Copy)]
pub struct V<'a> { s: &'a [u8], n: &'a [Node], i: u32 }

impl<'a> V<'a> {
    #[inline]
    fn nd(&self) -> Node { self.n[self.i as usize] }
    pub fn kind(&self) -> K { self.nd().k }
    pub fn is_obj(&self) -> bool { self.nd().k == K::Obj }
    pub fn is_str(&self) -> bool { matches!(self.nd().k, K::Str | K::StrE) }
    pub fn raw(&self) -> &'a [u8] { let n = self.nd(); &self.s[n.a as usize..n.b as usize] }
    fn step(&self, i: u32) -> V<'a> { V { i, ..*self } }
    pub fn items(self) -> impl Iterator<Item = V<'a>> {
        let (mut i, end) = if self.kind() == K::Arr { (self.i + 1, self.nd().next) } else { (0, 0) };
        std::iter::from_fn(move || { if i >= end { return None; } let v = self.step(i); i = v.nd().next; Some(v) })
    }
    pub fn pairs(self) -> impl Iterator<Item = (V<'a>, V<'a>)> {
        let (mut i, end) = if self.is_obj() { (self.i + 1, self.nd().next) } else { (0, 0) };
        std::iter::from_fn(move || { if i >= end { return None; } let (k, v) = (self.step(i), self.step(i + 1)); i = v.nd().next; Some((k, v)) })
    }
    /// d.get(key) where null counts as absent; of a key given twice the last, as in Python.
    pub fn get(self, key: &str) -> Option<V<'a>> {
        let mut got = None;
        for (k, v) in self.pairs() {
            if (k.nd().k == K::Str && k.raw() == key.as_bytes()) || (k.nd().k == K::StrE && *k.str().unwrap() == *key.as_bytes()) { got = Some(v); }
        }
        got.filter(|v| v.kind() != K::Null)
    }
    pub fn str(&self) -> Option<Cow<'a, [u8]>> {
        match self.nd().k { K::Str => Some(Cow::Borrowed(self.raw())), K::StrE => Some(Cow::Owned(unescape(self.raw()))), _ => None }
    }
    pub fn text(self, key: &str) -> Cow<'a, [u8]> { self.get(key).and_then(|v| v.str()).unwrap_or(Cow::Borrowed(b"")) }
    pub fn is(self, key: &str, val: &str) -> bool { self.get(key).is_some_and(|v| v.is_str() && *v.str().unwrap() == *val.as_bytes()) }
    pub fn truthy(&self) -> bool {
        match self.kind() { K::Null | K::False => false, K::True => true, K::Str | K::StrE => !self.raw().is_empty(), K::Arr | K::Obj => self.nd().next > self.i + 1,
            K::Num => self.f64().is_some_and(|x| x != 0.0) }
    }
    pub fn yes(self, key: &str) -> bool { self.get(key).is_some_and(|v| v.truthy()) }
    pub fn is_true(self, key: &str) -> bool { self.get(key).is_some_and(|v| v.kind() == K::True) }
    pub fn f64(&self) -> Option<f64> { if self.kind() == K::Num { std::str::from_utf8(self.raw()).ok()?.parse().ok() } else { None } }
    pub fn int(self, key: &str) -> i64 { self.get(key).filter(|v| v.kind() == K::Num).and_then(|v| std::str::from_utf8(v.raw()).ok()?.parse().ok()).unwrap_or(0) }
    fn is_int(&self) -> bool { !self.raw().iter().any(|c| matches!(c, b'.' | b'e' | b'E' | b'N' | b'I')) }

    /// json.dumps(v), or with indent=1 and ensure_ascii=False for pretty.
    pub fn dump(&self, o: &mut Vec<u8>, pretty: bool, depth: usize) {
        let nl = |o: &mut Vec<u8>, d: usize| { o.push(b'\n'); o.resize(o.len() + d, b' '); };
        match self.kind() {
            K::Null => o.extend(b"null"), K::True => o.extend(b"true"), K::False => o.extend(b"false"),
            K::Num => self.num(o),
            K::Str | K::StrE => if pretty { quote_raw(o, &self.str().unwrap()) } else { quote(o, &self.str().unwrap()) },
            k => {
                let (open, close) = if k == K::Arr { (b'[', b']') } else { (b'{', b'}') };
                o.push(open);
                let mut first = true;
                let mut sep = |o: &mut Vec<u8>| { if !first { o.extend(if pretty { &b","[..] } else { b", " }); } if pretty { nl(o, depth + 1); } first = false; };
                if k == K::Arr { for v in self.items() { sep(o); v.dump(o, pretty, depth + 1); } }
                else {
                    // of a key given twice: the first's place, the last's value
                    let all: Vec<_> = self.pairs().map(|(k, v)| (k.str().unwrap(), v)).collect();
                    for (i, (k, _)) in all.iter().enumerate() {
                        if all[..i].iter().any(|x| x.0 == *k) { continue; }
                        let v = all.iter().rev().find(|x| x.0 == *k).unwrap().1;
                        sep(o); if pretty { quote_raw(o, k) } else { quote(o, k) } o.extend(b": "); v.dump(o, pretty, depth + 1);
                    }
                }
                if pretty && !first { nl(o, depth); }
                o.push(close);
            }
        }
    }
    fn num(&self, o: &mut Vec<u8>) {
        if self.is_int() { o.extend(if self.raw() == b"-0" { b"0" } else { self.raw() }) } else {
            match self.raw() { b"NaN" => o.extend(b"NaN"), b"Infinity" => o.extend(b"Infinity"), b"-Infinity" => o.extend(b"-Infinity"), _ => float(o, self.f64().unwrap_or(0.0)) }
        }
    }
    /// str(v) in Python.
    pub fn pystr(&self) -> Vec<u8> { if let Some(s) = self.str() { return s.into_owned(); } let mut o = vec![]; self.repr(&mut o); o }
    fn repr(&self, o: &mut Vec<u8>) {
        match self.kind() {
            K::Null => o.extend(b"None"), K::True => o.extend(b"True"), K::False => o.extend(b"False"),
            K::Num => match self.raw() { b"NaN" => o.extend(b"nan"), b"Infinity" => o.extend(b"inf"), b"-Infinity" => o.extend(b"-inf"), _ => self.num(o) },
            K::Str | K::StrE => repr_str(o, &self.str().unwrap()),
            K::Arr => { o.push(b'['); for (i, v) in self.items().enumerate() { if i > 0 { o.extend(b", "); } v.repr(o); } o.push(b']'); }
            K::Obj => { o.push(b'{'); for (i, (k, v)) in self.pairs().enumerate() { if i > 0 { o.extend(b", "); } k.repr(o); o.extend(b": "); v.repr(o); } o.push(b'}'); }
        }
    }
}

fn repr_str(o: &mut Vec<u8>, s: &[u8]) {
    let q = if s.contains(&b'\'') && !s.contains(&b'"') { b'"' } else { b'\'' };
    o.push(q);
    for &c in s {
        match c { b'\n' => o.extend(b"\\n"), b'\r' => o.extend(b"\\r"), b'\t' => o.extend(b"\\t"), b'\\' => o.extend(b"\\\\"),
            c if c == q => { o.push(b'\\'); o.push(c) } c if c < 0x20 || c == 0x7f => o.extend(format!("\\x{c:02x}").bytes()), c => o.push(c) }
    }
    o.push(q);
}

pub fn put_cp(o: &mut Vec<u8>, c: u32) {
    match c {
        0..=0x7f => o.push(c as u8),
        0x80..=0x7ff => o.extend([0xc0 | (c >> 6) as u8, 0x80 | (c & 63) as u8]),
        0x800..=0xffff => o.extend([0xe0 | (c >> 12) as u8, 0x80 | (c >> 6 & 63) as u8, 0x80 | (c & 63) as u8]),
        _ => o.extend([0xf0 | (c >> 18) as u8, 0x80 | (c >> 12 & 63) as u8, 0x80 | (c >> 6 & 63) as u8, 0x80 | (c & 63) as u8]),
    }
}

/// The code point at s[i] and its length in bytes (s is WTF-8).
#[inline]
pub fn cp(s: &[u8], i: usize) -> (u32, usize) {
    let b = |k: usize| (s.get(i + k).copied().unwrap_or(0) & 63) as u32;
    match s[i] { c @ 0..=0x7f => (c as u32, 1), c @ 0..=0xdf => ((c as u32 & 31) << 6 | b(1), 2), c @ 0..=0xef => ((c as u32 & 15) << 12 | b(1) << 6 | b(2), 3),
        c => ((c as u32 & 7) << 18 | b(1) << 12 | b(2) << 6 | b(3), 4) }
}

fn unescape(s: &[u8]) -> Vec<u8> {
    let mut o = Vec::with_capacity(s.len());
    let hex = |i: usize| s.get(i..i + 4).and_then(|h| u32::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()).unwrap_or(0);
    let mut i = 0;
    while i < s.len() {
        let j = stop(s, i);
        o.extend_from_slice(&s[i..j]);
        if j >= s.len() { break; }
        i = j + 2;
        match s[j + 1] {
            b'n' => o.push(b'\n'), b't' => o.push(b'\t'), b'r' => o.push(b'\r'), b'b' => o.push(8), b'f' => o.push(12),
            b'u' => {
                let mut c = hex(i); i += 4;
                if (0xd800..0xdc00).contains(&c) && s[i..].starts_with(b"\\u") {
                    let d = hex(i + 2);
                    if (0xdc00..0xe000).contains(&d) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i += 6; }
                }
                put_cp(&mut o, c);
            }
            c => o.push(c),
        }
    }
    o
}

/// A JSON string as json.dumps writes it: ASCII only.
pub fn quote(o: &mut Vec<u8>, s: &[u8]) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let u = |o: &mut Vec<u8>, c: u32| o.extend([b'\\', b'u', HEX[(c >> 12 & 15) as usize], HEX[(c >> 8 & 15) as usize], HEX[(c >> 4 & 15) as usize], HEX[(c & 15) as usize]]);
    o.push(b'"');
    let (mut i, mut from) = (0, 0);
    while i < s.len() {
        let c = s[i];
        if (0x20..0x7f).contains(&c) && c != b'"' && c != b'\\' { i += 1; continue; }
        o.extend_from_slice(&s[from..i]);
        let mut n = 1;
        match c {
            b'"' => o.extend(b"\\\""), b'\\' => o.extend(b"\\\\"), b'\n' => o.extend(b"\\n"), b'\r' => o.extend(b"\\r"), b'\t' => o.extend(b"\\t"), 8 => o.extend(b"\\b"), 12 => o.extend(b"\\f"),
            0..=0x1f | 0x7f => u(o, c as u32),
            _ => { let (p, l) = cp(s, i); n = l; if p > 0xffff { let p = p - 0x10000; u(o, 0xd800 + (p >> 10)); u(o, 0xdc00 + (p & 0x3ff)); } else { u(o, p); } }
        }
        i += n; from = i;
    }
    o.extend_from_slice(&s[from..]);
    o.push(b'"');
}

/// A JSON string with ensure_ascii=False.
fn quote_raw(o: &mut Vec<u8>, s: &[u8]) {
    o.push(b'"');
    for &c in s {
        match c { b'"' => o.extend(b"\\\""), b'\\' => o.extend(b"\\\\"), b'\n' => o.extend(b"\\n"), b'\r' => o.extend(b"\\r"), b'\t' => o.extend(b"\\t"), 8 => o.extend(b"\\b"), 12 => o.extend(b"\\f"),
            0..=0x1f => o.extend(format!("\\u{c:04x}").bytes()), c => o.push(c) }
    }
    o.push(b'"');
}

/// repr(x) of a Python float: the shortest digits that read back as x.
pub fn float(o: &mut Vec<u8>, x: f64) {
    if x.is_nan() { return o.extend(b"NaN"); }
    if x.is_infinite() { return o.extend(if x > 0.0 { &b"Infinity"[..] } else { b"-Infinity" }); }
    let a = x.abs();
    if a != 0.0 && !(1e-4..1e16).contains(&a) {
        let s = format!("{x:e}");  // 1.5e-7: Python writes 1.5e-07, 1e+16
        let (m, e) = s.split_once('e').unwrap();
        let (sign, e) = if let Some(e) = e.strip_prefix('-') { ('-', e) } else { ('+', e) };
        return o.extend(format!("{m}e{sign}{e:0>2}").bytes());
    }
    let s = format!("{x:?}");
    // Exactly half way between two shortest texts Python takes the even digit, Rust the higher one.
    let last = s.as_bytes()[s.len() - 1];
    if s.len() >= 17 && last % 2 == 1 {
        let n = s.len() - s.find('.').unwrap() - 1;
        let exact = format!("{x:.60}");
        let less = format!("{}{}", &s[..s.len() - 1], (last - 1) as char);
        if exact.starts_with(&less) && exact.as_bytes()[exact.find('.').unwrap() + 1 + n] == b'5' && exact.trim_end_matches('0').len() == s.len() + 1 && less.parse() == Ok(x) { return o.extend(less.bytes()); }
    }
    o.extend(s.bytes());
}

/// Writes one JSON object, key by key, in json.dumps' spacing.
pub struct O<'a> { pub o: &'a mut Vec<u8>, first: bool }
impl<'a> O<'a> {
    pub fn new(o: &'a mut Vec<u8>) -> Self { o.push(b'{'); O { o, first: true } }
    pub fn key(&mut self, k: &str) -> &mut Vec<u8> { if !self.first { self.o.extend(b", "); } self.first = false; quote(self.o, k.as_bytes()); self.o.extend(b": "); self.o }
    pub fn s(&mut self, k: &str, v: &[u8]) { quote(self.key(k), v); }
    pub fn os(&mut self, k: &str, v: Option<&[u8]>) { let o = self.key(k); match v { Some(v) => quote(o, v), None => o.extend(b"null") } }
    pub fn f(&mut self, k: &str, v: f64) { float(self.key(k), v); }
    pub fn of(&mut self, k: &str, v: Option<f64>) { let o = self.key(k); match v { Some(v) => float(o, v), None => o.extend(b"null") } }
    pub fn i(&mut self, k: &str, v: i64) { self.key(k).extend(v.to_string().bytes()); }
    pub fn b(&mut self, k: &str, v: bool) { self.key(k).extend(if v { &b"true"[..] } else { b"false" }); }
    pub fn raw(&mut self, k: &str, v: &[u8]) { self.key(k).extend(v); }
    pub fn end(self) { self.o.push(b'}'); }
}
