// The window beside the timeline: a page or a piece of HTML that Claude shows (the `pane` of /api/pane).
// Wide: chat, timeline and window side by side. Without room for both (or at width 100) the window
// stands in the timeline's place and the chat stays. Minimised it is a tab beside the zoom buttons.
// Claude's actions carry a `rev`: each is applied once; in between, what the person does by hand wins.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
const PANE_TL = 460, PANE_WIN = 360, PANE_DEF = 50;  // px the timeline and the window each need; the first width, in percent
const pane = { cur: null, sid: null, rev: null, min: false, width: null, frame: null, shown: "", late: 0, was: "", asked: 0 };
const paneBox = $("#pane"), paneDiv = $("#panediv"), paneTab = $("#panetab");
// The person's own width, remembered per session (minimised or not is the server's to remember).
const paneOwn = {
  get() { try { const w = +localStorage.getItem("teamKitPane:" + sid); return w >= 20 && w <= 100 ? w : null; } catch { return null; } },
  set(w) { try { localStorage.setItem("teamKitPane:" + sid, w); } catch {} },
};
// Tells the server what was done by hand. The page has done it already; when the server did not take it,
// the window comes back (it would anyway, in the next tab) and says why.
async function paneTell(action, width) {
  const id = sid, was = pane.cur; let why = "";
  try {
    const r = await askOwn("/api/pane", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, width }) });
    if (!r.ok) why = r.status === 403 ? "the org chart server refused it. Reload this page and try again." : `the org chart server answered ${r.status}.`;
  } catch { why = "the org chart server does not answer. Run /team-chart in Claude Code to start it again."; }
  if (id !== sid) return;
  if (why && action === "close" && !pane.cur) paneTake(was);
  if (why && action === "minimise" && pane.cur) { pane.min = false; paneLayout(); }
  $("#panefail").hidden = !why;
  $("#panefail").textContent = why && `${{ close: "Not closed", minimise: "Not minimised" }[action] || "Not saved for the next time"}: ${why}`;
}

// ---- What the server says ----
function paneLive(es) {  // called with every new live connection; the server sends the window's state at once
  if (pane.sid !== sid) { paneTake(null); pane.sid = sid; }
  const id = sid;
  es.addEventListener("pane", e => { if (id === sid) try { paneTake(JSON.parse(e.data).pane); } catch (err) { console.error("pane", err); } });
  es.addEventListener("look", e => { if (id === sid) paneLook(JSON.parse(e.data)).catch(err => console.error("look", err)); });
}
function paneTake(p) {
  if (!p || !p.key) { if (pane.cur) { pane.cur = null; pane.rev = null; paneFrame(null); paneLayout(); } return; }
  if (pane.rev !== p.rev) { $("#panefail").hidden = true; pane.rev = p.rev; pane.min = p.state === "minimised"; pane.width = p.width ?? paneOwn.get() ?? p.personWidth ?? PANE_DEF; }
  pane.cur = p;
  paneHead(p); paneFrame(p); paneLayout();
}

// ---- The frame ----
// The same server under another loopback name counts too: it hands out this page, write token included.
const isLoop = h => /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\])$/i.test(h);
function paneUrl(p) {
  let u; try { u = new URL(p.url, location.href); } catch { return { why: "This is not a web address." }; }
  if (!/^https?:$/.test(u.protocol)) return { why: "Only http and https pages can be shown here." };
  const own = u.origin === location.origin || (isLoop(u.hostname) && isLoop(location.hostname) && u.port === location.port);
  if (p.kind === "url" && own) return { why: "This is the org chart's own page; it is not shown inside itself.", href: u.href };
  return { href: u.href, host: u.hostname };
}
function paneFrame(p) {
  const want = p ? JSON.stringify([p.key, p.v, p.kind, p.url, !!p.blocked]) : "";
  if (want === pane.shown) return;
  pane.shown = want; clearTimeout(pane.late);
  const body = $("#panebody"), old = pane.frame, at = p && paneUrl(p);
  const why = p && (at.why || (p.blocked ? p.why || "Its own settings forbid it." : ""));
  for (const f of body.querySelectorAll("iframe")) if (f !== old || !p || why) f.remove();
  $("#panenote").hidden = !why;
  if (!p || why) {
    pane.frame = null; if (!why) return;
    $("#panenotehead").textContent = at.why ? "This can't be shown here" : "This site refuses to be shown inside another page";
    $("#panenotewhy").textContent = why[0].toUpperCase() + why.slice(1);
    $("#panenoteopen").hidden = !at.href; if (at.href) $("#panenoteopen").href = at.href;
    return;
  }
  const f = document.createElement("iframe");
  const box = "allow-scripts allow-forms allow-popups allow-modals";
  // Claude's own HTML comes from this server, so it never gets this origin; a web page keeps its own (its login works).
  f.setAttribute("sandbox", p.kind === "url" ? box + " allow-same-origin allow-popups-to-escape-sandbox allow-downloads" : box);
  f.title = p.title || "Shown by Claude"; f.dataset.key = p.key;
  // The old content stays until the new one is there, so a reload doesn't flash.
  const same = old && old.dataset.key === p.key;
  const swap = () => { if (pane.frame !== f) return; clearTimeout(pane.late); f.classList.remove("wait"); for (const o of body.querySelectorAll("iframe")) if (o !== f) o.remove(); };
  pane.frame = f;
  if (same) { f.classList.add("wait"); f.onload = swap; pane.late = setTimeout(swap, 3000); } else if (old) old.remove();
  f.src = at.href; body.append(f);
}

// ---- What is in view, and going to a section (show_page's `section`) ----
// The server asks; the reader it put into the shown page (panereader.js) looks. The shown page can be anything:
// each ask has a port of its own that takes one answer, and no other message from it is read;
// the answer is passed on as it is: a string with a length limit, never read or drawn here. "*": a sandboxed
// page has no origin to name; the ask holds nothing but the section's words.
function paneRead(ask, take = d => typeof d === "string" && d.length <= 64000 ? d : null) {
  return new Promise(done => {
    const ports = [], at = pane.frame; let again = 0, late = 0;
    const end = v => { clearInterval(again); clearTimeout(late); at?.removeEventListener("load", send); for (const p of ports) p.close(); done(v); };
    const send = () => {
      const f = pane.frame, { port1, port2 } = new MessageChannel(); if (!f?.contentWindow) return;
      ports.push(port1);
      port1.onmessage = e => { if (f === pane.frame) end(take(e.data)); };
      f.contentWindow.postMessage({ teamKit: "look", n: ask.n, go: ask.go, mark: ask.mark, draw: ask.draw }, "*", [port2]);
    };
    again = setInterval(send, 200); late = setTimeout(end, ask.wait * 1000, null); at?.addEventListener("load", send); send();  // again: a page that is still loading hears nothing
  });
}
async function paneLook(ask) {
  if (ask.n <= pane.asked) return;
  pane.asked = ask.n;
  const id = sid, state = !pane.cur ? "none" : pane.min ? "minimised" : ag.open ? "covered" : pane.cur.kind === "html" && !pane.frame ? "stopped" : "open";
  const view = state === "open" && pane.cur.kind === "html" ? await paneRead(ask) : null;
  const r = await askOwn("/api/pane-looked", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, n: ask.n, state, front: document.visibilityState === "visible", view }) });
  await r.text();  // unread, the browser keeps the request open
}
// Any page can send messages to the one around it, and enough of them, or big ones, slow this page down even when
// nobody listens (seen: requests here took seconds, or got no answer). So they are counted and weighed, never used;
// a page that floods is taken out. Everything not sent by this page itself counts: a frame inside the shown page can send too.
const PANE_FLOOD = { count: 1000, size: 20e6, ms: 100 };  // most in one second: messages, characters or bytes, time to unpack them
let paneMsgs = { from: 0, count: 0, size: 0, ms: 0 };
addEventListener("message", e => {
  if (!pane.frame || e.source === window) return;
  const m = e.timeStamp - paneMsgs.from > 1000 ? paneMsgs = { from: e.timeStamp, count: 0, size: 0, ms: 0 } : paneMsgs, t = performance.now(), d = e.data;
  m.count++; m.size += d?.length || d?.byteLength || 0; m.ms += performance.now() - t;
  if (m.count <= PANE_FLOOD.count && m.size <= PANE_FLOOD.size && m.ms <= PANE_FLOOD.ms) return;
  for (const o of $("#panebody").querySelectorAll("iframe")) o.remove();
  clearTimeout(pane.late); pane.frame = null;  // pane.shown stays: it comes back with the reload button, a save or show_page
  $("#panenotehead").textContent = "This page was stopped";
  $("#panenotewhy").textContent = "It sent the org chart page too many or too big messages, which slows everything here down. Reload starts it again.";
  $("#panenoteopen").hidden = true; $("#panenote").hidden = false;
});
const midCut = (s, n) => s.length <= n ? s : s.slice(0, Math.ceil(n * .6)) + "…" + s.slice(-Math.floor(n * .4 - 1));
function paneHead(p) {
  const name = p.title || (p.kind === "url" ? p.url : "Shown by Claude"), at = paneUrl(p);
  $("#panetitle").textContent = $("#panetitle").title = $("#panetabname").textContent = name;
  paneTab.title = `Show the window again: ${name}`; paneBox.setAttribute("aria-label", `Window: ${name}`);
  $("#paneaddr").hidden = p.kind !== "url"; $("#paneaddr").title = p.url || "";
  const open = $("#paneopen"); if (at.href) open.href = at.href; else open.removeAttribute("href");
  // A browser sends an app's login only to a page under the same host name: localhost and 127.0.0.1 are two.
  const other = p.kind === "url" && !p.blocked && at.host && isLoop(at.host) && isLoop(location.hostname) && at.host !== location.hostname && /^(localhost|127\.0\.0\.1)$/.test(at.host);
  $("#panehost").hidden = !other;
  if (other) { const u = new URL(location.href); u.hostname = at.host; $("#panehostlink").href = u.href; $("#panehostlink").textContent = `Open the org chart as ${at.host}`; }
}
// ---- chart_screenshot ----
// A browser doesn't let a page draw what is in a frame, so the shown page draws itself (panedraw.js) and hands
// over a PNG. That is data from a page that can be anything: only a real PNG of exactly the size asked for is taken.
const PANE_PNG = 24e6, PANE_PX = 16e6, PANE_DRAW = 5;  // most bytes and pixels; seconds
function panePng(d, w, h) {  // the picture's bytes, or null
  if (!(d?.png instanceof ArrayBuffer) || d.png.byteLength < 45 || d.png.byteLength > PANE_PNG) return null;
  const v = new DataView(d.png);
  return v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(8) === 13 && v.getUint32(12) === 0x49484452 && v.getUint32(16) === w && v.getUint32(20) === h ? d.png : null;
}
// Pictures from the shown page's own folder: only this page can read them, so it puts them in, where the shown page says they are.
async function panePictures(g, info, s) {
  let list = []; try { const d = JSON.parse(info); if (Array.isArray(d.pictures)) list = d.pictures.slice(0, 40); } catch {}
  const base = new URL(pane.cur.url, location.origin).href, nums = (v, n) => Array.isArray(v) && v.length === n && v.every(x => Number.isFinite(x) && Math.abs(x) < 1e5);
  let failed = 0;
  await Promise.all(list.map(async p => {
    try {
      const u = new URL(String(p.src).slice(0, 2000), base); if (!u.href.startsWith(base) || !nums(p.box, 4) || !nums(p.clip, 4)) throw 0;
      const i = new Image(); i.src = u.href;
      await Promise.race([i.decode(), new Promise((_, no) => setTimeout(no, 1500))]);
      const [x, y, w, h] = p.box, W = i.naturalWidth || w, H = i.naturalHeight || h, r = Math.max(0, Math.min(+p.round || 0, w / 2, h / 2));
      const k = p.fit === "contain" ? Math.min(w / W, h / H) : p.fit === "cover" ? Math.max(w / W, h / H) : p.fit === "none" ? 1 : p.fit === "scale-down" ? Math.min(1, w / W, h / H) : 0;
      const dw = k ? W * k : w, dh = k ? H * k : h;
      g.save(); g.scale(s, s); g.beginPath(); g.rect(p.clip[0], p.clip[1], p.clip[2] - p.clip[0], p.clip[3] - p.clip[1]); g.clip();
      g.beginPath(); g.roundRect(x, y, w, h, r); g.clip();
      g.drawImage(i, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); g.restore();
    } catch { failed++; }
  }));
  return failed;
}
// What stands in the window, as a canvas of its own, and how it went (for the tool's answer).
async function paneDraw(s) {
  const p = pane.cur, f = pane.frame, r = f?.getBoundingClientRect();
  if (!p || paneBox.hidden) return { state: "none" };
  if (p.kind === "url") return { state: "url" };
  if (!r?.width || !r.height) return { state: "stopped" };
  const k = Math.min(s, Math.sqrt(PANE_PX / (r.width * r.height))), w = f.clientWidth, h = f.clientHeight, pw = Math.round(w * k), ph = Math.round(h * k);
  const got = await paneRead({ n: `draw ${Date.now()}`, wait: PANE_DRAW, draw: { w, h, pw, ph } }, d => ({ png: panePng(d, pw, ph), info: typeof d?.info === "string" && d.info.length <= 64000 ? d.info : "" }));
  if (!got) return { state: "late" };
  if (!got.png) return { state: "failed" };
  try {
    const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true }); c.width = pw; c.height = ph;
    g.drawImage(await createImageBitmap(new Blob([got.png], { type: "image/png" })), 0, 0);
    let missing = 0; try { missing = Math.max(0, Math.min(999, Math.floor(JSON.parse(got.info).missing) || 0)); } catch {}
    missing += await panePictures(g, got.info, pw / w);
    g.getImageData(0, 0, 1, 1);  // throws when a picture may not be read back: the whole screenshot would fail on it
    return { state: "drawn", canvas: c, missing };
  } catch (e) { console.error("side window not drawn", e); return { state: "failed" }; }
}
const PANE_NOT = { url: "This page comes from another address; a browser doesn't let it be drawn in this picture.", late: "The page in the window did not draw itself in time.",
  failed: "The page in the window could not be drawn.", stopped: "The window shows no page." };
function paneShot(g, s, side, r) {  // r: where the frame stood when the picture was asked for
  if (!r?.width || side.state === "none" || side.state === "stopped") return;
  if (side.canvas) return g.drawImage(side.canvas, r.left * s, r.top * s, r.width * s, r.height * s);
  const st = getComputedStyle(paneBox); g.save();
  g.fillStyle = st.backgroundColor; g.fillRect(r.left * s, r.top * s, r.width * s, r.height * s);
  g.fillStyle = st.color; g.font = `${14 * s}px sans-serif`; g.textAlign = "center";
  g.fillText(PANE_NOT[side.state], (r.left + r.width / 2) * s, (r.top + r.height / 2) * s, r.width * s * .95); g.restore();
}
function paneAddr() {  // the address, cut in the middle to what fits
  const el = $("#paneaddr"), p = pane.cur; if (!p || el.hidden) return;
  const s = String(p.url).replace(/^https?:\/\//, "").replace(/\/$/, "");
  el.textContent = s; if (el.scrollWidth <= el.clientWidth || !el.clientWidth) return;
  let k = Math.max(8, Math.floor(s.length * el.clientWidth / el.scrollWidth)); el.textContent = midCut(s, k);
  while (k > 8 && el.scrollWidth > el.clientWidth) el.textContent = midCut(s, --k);
}

// ---- Layout ----
const paneSpace = () => { const l = $("#tlcols").getBoundingClientRect().left, W = document.documentElement.clientWidth; return { W, S: W - l }; };
function paneLayout() {
  const r = document.documentElement, b = document.body, own = ag.open, on = !own && !!pane.cur && !pane.min, { S } = paneSpace();  // own: the Agents view stands in the timeline's place (agents.js)
  const room = S >= PANE_TL + PANE_WIN + 180;  // side by side only where both are worth reading
  const over = own || on && (!room || pane.width >= 100), side = on && !over;
  const w = !on && !own ? 0 : over ? S + 10 : Math.round(Math.max(PANE_WIN, Math.min(S - PANE_TL, S * pane.width / 100)));
  r.style.setProperty("--panew", w + "px");
  b.classList.toggle("pane-side", side); b.classList.toggle("pane-over", over);
  paneBox.hidden = !on; paneTab.hidden = !(pane.cur && (pane.min || own)); paneDiv.hidden = !on || !room;
  paneDiv.setAttribute("aria-valuenow", Math.round(over ? 100 : w / S * 100));
  if (on) paneAddr();
  // The timeline measures itself again and keeps the moment at its bottom line, as after a window resize.
  const now = `${side}|${over}|${w}`, changed = now !== (pane.was || "false|false|0"); pane.was = now;
  if (changed) { $("#tlpop").classList.remove("show", "seg", "pinned"); dispatchEvent(new Event("resize")); }
}
addEventListener("resize", paneLayout);
new ResizeObserver(paneLayout).observe($("header"));

// ---- By hand ----
function paneMin(on) { if (!pane.cur) return; pane.min = on; paneLayout(); (on ? paneTab : $("#panemin")).focus(); paneTell(on ? "minimise" : "restore"); }
function paneSet(w, done) {  // percent of the space beside the chat; a timeline squeezed too far gives way to the window
  const { S } = paneSpace(), lo = Math.max(20, PANE_WIN / S * 100), hi = (S - PANE_TL) / S * 100;
  pane.width = w > (hi + 100) / 2 ? 100 : Math.max(lo, Math.min(hi, w));
  paneLayout(); if (done) { const p = Math.round(pane.width); paneOwn.set(p); paneTell("restore", p); }
}
$("#panemin").onclick = () => paneMin(true);
paneTab.onclick = () => { closeAgents(); if (pane.min) paneMin(false); };
$("#panereload").onclick = () => { pane.shown = ""; paneFrame(pane.cur); };
$("#paneclose").onclick = () => { paneTell("close"); paneTake(null); };
paneDiv.addEventListener("pointerdown", e => {
  if (e.button) return;
  e.preventDefault(); paneDiv.setPointerCapture(e.pointerId); document.body.classList.add("pane-drag");
  const from = pane.width; let raf = 0, x = e.clientX, moved = false;
  const at = () => { const { W, S } = paneSpace(); return (W - x) / S * 100; };
  const move = ev => { x = ev.clientX; moved ||= Math.abs(x - e.clientX) > 2; if (moved && !raf) raf = requestAnimationFrame(() => { raf = 0; paneSet(at()); }); };
  const end = ev => {
    cancelAnimationFrame(raf); document.body.classList.remove("pane-drag");
    for (const [n, f] of on) paneDiv.removeEventListener(n, f);
    if (ev.type === "pointercancel") { pane.width = from; paneLayout(); } else if (moved) paneSet(at(), true);
  };
  const on = [["pointermove", move], ["pointerup", end], ["pointercancel", end]];
  for (const [n, f] of on) paneDiv.addEventListener(n, f);
});
paneDiv.addEventListener("keydown", e => {
  const now = +paneDiv.getAttribute("aria-valuenow"), { S } = paneSpace(), hi = (S - PANE_TL) / S * 100;
  const w = { ArrowLeft: now >= hi - 1 ? 100 : now + 4, ArrowRight: now >= 100 ? hi : now - 4, Home: 20, End: 100 }[e.key];
  if (w === undefined) return;
  e.preventDefault(); paneSet(w, true);
});
