//! What was read of the logs, kept on disk, so a start reads only what was added since.
//! A plain binary file of our own making; anything unexpected in it (another version, cut short, damaged) and it is not used.
use std::{collections::{HashMap, HashSet}, hash::Hash, path::PathBuf};

pub struct In<'a>(pub &'a [u8]);
impl<'a> In<'a> { pub fn take(&mut self, n: usize) -> Option<&'a [u8]> { let (a, b) = (self.0.get(..n)?, self.0.get(n..)?); self.0 = b; Some(a) } }

pub trait Bin: Sized { fn put(&self, o: &mut Vec<u8>); fn get(i: &mut In) -> Option<Self>; }

macro_rules! num { ($($t:ty),*) => { $(impl Bin for $t {
    fn put(&self, o: &mut Vec<u8>) { o.extend(self.to_le_bytes()) }
    fn get(i: &mut In) -> Option<Self> { Some(<$t>::from_le_bytes(i.take(size_of::<$t>())?.try_into().ok()?)) }
})* } }
num!(u8, u32, u64, i64, i128, f64);

impl Bin for bool { fn put(&self, o: &mut Vec<u8>) { o.push(*self as u8) } fn get(i: &mut In) -> Option<Self> { Some(u8::get(i)? != 0) } }
impl Bin for usize { fn put(&self, o: &mut Vec<u8>) { (*self as u32).put(o) } fn get(i: &mut In) -> Option<Self> { Some(u32::get(i)? as usize) } }
impl Bin for Box<[u8]> { fn put(&self, o: &mut Vec<u8>) { self.len().put(o); o.extend_from_slice(self) } fn get(i: &mut In) -> Option<Self> { let n = usize::get(i)?; Some(i.take(n)?.into()) } }
impl Bin for PathBuf {
    fn put(&self, o: &mut Vec<u8>) { let b: Box<[u8]> = self.to_string_lossy().as_bytes().into(); b.put(o) }
    fn get(i: &mut In) -> Option<Self> { Some(String::from_utf8(Box::<[u8]>::get(i)?.into_vec()).ok()?.into()) }
}
/// One of a few fixed words: kept as its place in the list.
impl Bin for &'static str {
    fn put(&self, o: &mut Vec<u8>) { o.push(WORDS.iter().position(|w| w == self).unwrap_or(0) as u8) }
    fn get(i: &mut In) -> Option<Self> { WORDS.get(u8::get(i)? as usize).copied() }
}
const WORDS: [&str; 5] = ["run", "read", "edit", "talk", "ask"];
impl<T: Bin> Bin for Option<T> {
    fn put(&self, o: &mut Vec<u8>) { match self { Some(v) => { o.push(1); v.put(o) } None => o.push(0) } }
    fn get(i: &mut In) -> Option<Self> { Some(if bool::get(i)? { Some(T::get(i)?) } else { None }) }
}
impl<T: Bin> Bin for Vec<T> {
    fn put(&self, o: &mut Vec<u8>) { self.len().put(o); for v in self { v.put(o) } }
    fn get(i: &mut In) -> Option<Self> { let n = usize::get(i)?; let mut v = Vec::with_capacity(n.min(i.0.len())); for _ in 0..n { v.push(T::get(i)?) } Some(v) }
}
impl<A: Bin, B: Bin> Bin for (A, B) { fn put(&self, o: &mut Vec<u8>) { self.0.put(o); self.1.put(o) } fn get(i: &mut In) -> Option<Self> { Some((A::get(i)?, B::get(i)?)) } }
impl<T: Bin + Copy + Default, const N: usize> Bin for [T; N] {
    fn put(&self, o: &mut Vec<u8>) { for v in self { v.put(o) } }
    fn get(i: &mut In) -> Option<Self> { let mut a = [T::default(); N]; for v in &mut a { *v = T::get(i)? } Some(a) }
}
impl<K: Bin + Hash + Eq, V: Bin> Bin for HashMap<K, V> {
    fn put(&self, o: &mut Vec<u8>) { self.len().put(o); for (k, v) in self { k.put(o); v.put(o) } }
    fn get(i: &mut In) -> Option<Self> { let n = usize::get(i)?; let mut m = HashMap::with_capacity(n.min(i.0.len())); for _ in 0..n { m.insert(K::get(i)?, V::get(i)?); } Some(m) }
}
impl<K: Bin + Hash + Eq> Bin for HashSet<K> {
    fn put(&self, o: &mut Vec<u8>) { self.len().put(o); for k in self { k.put(o) } }
    fn get(i: &mut In) -> Option<Self> { let n = usize::get(i)?; let mut m = HashSet::with_capacity(n.min(i.0.len())); for _ in 0..n { m.insert(K::get(i)?); } Some(m) }
}
/// A struct, field by field.
#[macro_export]
macro_rules! bin { ($t:ty { $($f:ident),* }) => { impl $crate::saved::Bin for $t {
    fn put(&self, o: &mut Vec<u8>) { $(self.$f.put(o);)* }
    fn get(i: &mut $crate::saved::In) -> Option<Self> { $(let $f = $crate::saved::Bin::get(i)?;)* Some(Self { $($f),* }) }
} } }

pub fn check(b: &[u8]) -> u64 {  // against a file cut short or damaged, not against malice: the folder is the person's own
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for c in b.chunks(8) { let mut x = [0; 8]; x[..c.len()].copy_from_slice(c); h = (h ^ u64::from_le_bytes(x)).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(29); }
    h ^ b.len() as u64
}
