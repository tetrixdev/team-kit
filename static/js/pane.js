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
  pane.shown = want; pane.asked = false; clearTimeout(pane.late); pane.halted = false; guardHeld(false);  // another page, or this one anew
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
  // No allow-modals: a dialog of the shown page would take the keys while somebody writes here. Opened in a tab of its own it may (PANE_CSP).
  const box = "allow-scripts allow-forms allow-popups";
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
// Two tabs of this page can be in sight at once: the one last used is the one the person means.
const paneTab1 = Math.random().toString(36).slice(2); let paneUsed = 0, paneNoted = 0;
function paneUse() {
  paneUsed = Date.now(); if (Math.abs(paneUsed - paneNoted) < 1000) return;
  paneNoted = paneUsed; try { localStorage.setItem("teamKitUsed:" + sid, paneTab1); } catch {}
}
for (const n of ["pointerdown", "keydown", "wheel", "focus"]) addEventListener(n, paneUse, { capture: true, passive: true });
addEventListener("blur", () => { if (document.activeElement?.localName === "iframe") paneUse(); });  // a click in the shown page
if (document.hasFocus()) paneUse();
async function paneTurn(seq) {  // may this tab draw screenshot `seq`? The one last used at once, another when that one does not
  const key = "teamKitShot:" + sid, get = k => { try { return localStorage.getItem(k); } catch { return null; } }, last = get("teamKitUsed:" + sid);
  if (last && last !== paneTab1) for (let i = 0; i < 8; i++) { if (get(key) === String(seq)) return false; await new Promise(r => setTimeout(r, 100)); }
  try { localStorage.setItem(key, seq); } catch {}
  return true;
}
async function paneLook(ask) {
  if (pane.asked === ask.n) return;
  pane.asked = ask.n;
  const id = sid, state = !pane.cur ? "none" : pane.min ? "minimised" : ag.open ? "covered" : pane.halted || paneHeld() ? "stopped" : "open";
  const view = state === "open" && pane.cur.kind === "html" ? await paneRead(ask) : null;
  const r = await askOwn("/api/pane-looked", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, n: ask.n, state, front: document.visibilityState === "visible", ago: document.hasFocus() ? 0 : Math.round((Date.now() - paneUsed) / 1000), view }) });
  await r.text();  // unread, the browser keeps the request open
}
// Any page can send messages to the one around it, and enough of them, or big ones, slow this page down even when
// nobody listens (seen: requests here took seconds, or got no answer). So they are counted and weighed, never used.
// Only what lasts counts. Each message fills a bucket that runs empty at the speed this page can bear; a tenth of a
// second in which one runs over is a strike, a strike is forgotten in 2 seconds, and five of them mean overload. So a
// burst of any number, one big message, or what waited while this page was busy passes: that is over in a strike or two.
// Everything not sent by this page itself counts: a frame inside the shown page can send too.
const PANE_FLOOD = { count: [1000, 1000], size: [20e6, 30e6], ms: [100, 200] }, PANE_STRIKES = 5;  // messages, characters or bytes, time to unpack them: what a second takes away, and what fits
const paneCalm = at => ({ at, count: 0, size: 0, ms: 0, strikes: 0, struck: 0 });
let paneMsgs = paneCalm(0);
function paneWeigh(m, now, more) {  // adds one message to the buckets `m`; true: this goes on
  const s = (now - m.at) / 1000; m.at = now; m.strikes = Math.max(0, m.strikes - s / 2); let over = false;
  for (const k in PANE_FLOOD) { const [out, fits] = PANE_FLOOD[k], v = Math.max(0, m[k] - s * out) + more[k]; if (v > fits) over = true; m[k] = Math.min(v, fits); }
  if (over && now - m.struck >= 100) { m.struck = now; m.strikes++; }
  return m.strikes > PANE_STRIKES - 1;
}
function paneMessage(e) {
  if (!pane.frame || e.source === window) return;
  if (!pane.asked && pane.cur?.kind === "html" && e.source === pane.frame.contentWindow && e.data?.teamKit === "dialog") {  // said once for what is shown now; any page can send this, so nothing of it is shown
    pane.asked = true; $("#panefail").textContent = "This page wanted to open a dialog or print, which the side window doesn't allow. It can do that in a tab of its own: use the button above."; $("#panefail").hidden = false;
  }
  const t = performance.now(), d = e.data, size = d?.length || d?.byteLength || 0, now = performance.now();
  if (!paneWeigh(paneMsgs, now, { count: 1, size, ms: now - t })) return;
  paneMsgs = paneCalm(now);
  if (pane.cur?.kind === "url") {  // somebody may have typed something there: it stays, and only the counting rests
    removeEventListener("message", paneMessage);
    const say = $("#panefail"), was = pane.cur.key; say.textContent = "This page sends so many messages that it slows everything here down. Close it if that bothers you."; say.hidden = false;
    setTimeout(() => { if (pane.cur?.key === was && say.textContent.startsWith("This page sends")) say.hidden = true; addEventListener("message", paneMessage); }, 30000);
    return;
  }
  paneStop("It kept sending the org chart page too many or too big messages, which slows everything here down. Reload starts it again.");
}
function paneStop(why) {
  for (const o of $("#panebody").querySelectorAll("iframe")) o.remove();
  clearTimeout(pane.late); pane.frame = null; pane.halted = true;  // pane.shown stays: it comes back with the reload button, a save or show_page
  $("#panenotehead").textContent = "This page was stopped";
  $("#panenotewhy").textContent = why;
  $("#panenoteopen").hidden = true; $("#panenote").hidden = false;
}
addEventListener("message", paneMessage);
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
// A browser doesn't let a page draw what is in a frame, so the shown page hands over a copy of its visible part as
// an SVG (panedraw.js). It is painted in an empty sandboxed frame made for it and thrown away after: inside a picture
// an SVG runs no script and loads nothing, and a picture that takes too long to paint holds up that frame, not this
// page. Pictures from the shown page's own folder are put in there too: the shown page itself may not read them.
const PANE_PNG = 24e6, PANE_PX = 16e6, PANE_SVG = 40e6, PANE_DRAW = 5, PANE_ALL = 8;  // most bytes, pixels and characters; seconds for the copy, and for all of it
const PANE_IMG = { pixels: 60e6, all: 100e6, bytes: 30e6, count: 100 };  // most pixels of one picture and of all, before any is unpacked
function panePng(d, w, h) {  // the picture's bytes, or null
  if (!(d?.png instanceof ArrayBuffer) || d.png.byteLength < 45 || d.png.byteLength > PANE_PNG) return null;
  const v = new DataView(d.png);
  return v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(8) === 13 && v.getUint32(12) === 0x49484452 && v.getUint32(16) === w && v.getUint32(20) === h ? d.png : null;
}
function panePixels(buf) {  // how many pixels a picture file unpacks to, from its first bytes; null: not a kind known here
  const b = new Uint8Array(buf), v = new DataView(buf), n = b.length, s = (i, k) => String.fromCharCode(...b.subarray(i, i + k));
  if (n < 30) return null;
  if (s(1, 3) === "PNG") return v.getUint32(16) * v.getUint32(20);
  if (s(0, 4) === "GIF8") return v.getUint16(6, true) * v.getUint16(8, true);
  if (s(0, 2) === "BM") return Math.abs(v.getInt32(18, true) * v.getInt32(22, true));
  if (v.getUint32(0) === 0x00000100) return 65536;  // ico
  if (s(0, 4) === "RIFF" && s(8, 4) === "WEBP") {
    const k = s(12, 4), u24 = i => b[i] | b[i + 1] << 8 | b[i + 2] << 16;
    if (k === "VP8X") return (u24(24) + 1) * (u24(27) + 1);
    if (k === "VP8L") { const x = v.getUint32(21, true); return ((x & 0x3fff) + 1) * ((x >>> 14 & 0x3fff) + 1); }
    return (v.getUint16(26, true) & 0x3fff) * (v.getUint16(28, true) & 0x3fff);
  }
  if (s(4, 4) === "ftyp") { let most = 0; for (let i = 8; i < Math.min(n - 16, 65536); i++) if (b[i] === 105 && s(i, 4) === "ispe") most = Math.max(most, v.getUint32(i + 8) * v.getUint32(i + 12)); return most || null; }
  if (b[0] === 0xff && b[1] === 0xd8) for (let i = 2; i + 9 < n && b[i] === 0xff;) {
    if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1])) return v.getUint16(i + 5) * v.getUint16(i + 7);
    i += b[i + 1] === 0xff ? 1 : 2 + v.getUint16(i + 2);
  }
  return null;
}
const paneData = blob => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(blob); });
// The pictures the copy names, as data; "" for one that can't be had. Only from the shown page's own folder.
async function panePictures(list, end) {
  const base = new URL(pane.cur.url, location.origin).href; let pixels = 0, bytes = 0;
  const got = await Promise.all(list.slice(0, PANE_IMG.count).map(async p => {
    try {
      const u = new URL(String(p).slice(0, 2000), base); if (!u.href.startsWith(base)) return null;
      const r = await fetch(u, { signal: AbortSignal.timeout(Math.max(1, end - performance.now())) }), type = (r.headers.get("Content-Type") || "").split(";")[0];
      if (!r.ok || !type.startsWith("image/") || +r.headers.get("Content-Length") > PANE_IMG.bytes) return null;
      return { type, buf: await r.arrayBuffer() };
    } catch { return null; }
  }));
  return Promise.all(got.map(async g => {
    if (!g) return "";
    const n = g.type === "image/svg+xml" ? 0 : panePixels(g.buf);
    if (n === null || n > PANE_IMG.pixels || pixels + n > PANE_IMG.all || bytes + g.buf.byteLength > PANE_IMG.bytes) return "";
    pixels += n; bytes += g.buf.byteLength; return paneData(new Blob([g.buf], { type: g.type }));
  }));
}
const PANE_PAINT = `<script>onmessage = async e => { if (e.source !== parent) return; const { svg, pictures, pw, ph } = e.data, port = e.ports[0]; try {
  let size = 0, gone = new Set(); const full = svg.replace(/data:image\\/x-tk,(\\d+);/g, (m, i) => { const p = pictures[i] || ""; size += p.length; if (p && size < 60e6) return p; gone.add(i); return "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"; });
  const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(full); }); await i.decode();
  const c = document.createElement("canvas"); c.width = pw; c.height = ph; c.getContext("2d").drawImage(i, 0, 0, pw, ph);
  const png = await (await new Promise(r => c.toBlob(r, "image/png"))).arrayBuffer(); port.postMessage({ png, gone: gone.size }, [png]);
} catch { port.postMessage(null); } }<\/script>`;
function paneRender(job, ms) {  // null: it failed or took too long
  return new Promise(done => {
    const f = document.createElement("iframe"), { port1, port2 } = new MessageChannel();
    const end = v => { clearTimeout(late); port1.close(); f.remove(); done(v); }, late = setTimeout(end, ms, null);
    f.setAttribute("sandbox", "allow-scripts"); f.setAttribute("aria-hidden", "true"); f.tabIndex = -1;
    f.style.cssText = "position:fixed;left:-9px;top:0;width:1px;height:1px;border:0;visibility:hidden";
    port1.onmessage = e => end(e.data); f.onload = () => f.contentWindow.postMessage(job, "*", [port2]);
    f.srcdoc = "<!doctype html>" + PANE_PAINT; document.body.append(f);
  });
}
const PANE_LOST = ["frame", "picture", "video", "canvas"];
// What stands in the window, as a canvas of its own, and how it went (for the tool's answer).
async function paneDraw(s) {
  const p = pane.cur, f = pane.frame, r = f?.getBoundingClientRect(), end = performance.now() + PANE_ALL * 1000;
  if (!p || paneBox.hidden) return { state: "none" };
  if (p.kind === "url") return { state: "url" };
  if (!r?.width || !r.height) return { state: "stopped" };
  const k = Math.min(s, Math.sqrt(PANE_PX / (r.width * r.height))), w = f.clientWidth, h = f.clientHeight, pw = Math.round(w * k), ph = Math.round(h * k);
  const got = await paneRead({ n: `draw ${Date.now()}`, wait: PANE_DRAW, draw: { w, h } }, d => typeof d?.svg === "string" && d.svg.length <= PANE_SVG && typeof d.info === "string" && d.info.length <= 300000 ? d : { svg: null });
  if (!got) return { state: "late" };
  if (!got.svg) return { state: "failed" };
  try {
    let info = {}; try { info = JSON.parse(got.info) || {}; } catch {}
    const lost = Object.fromEntries(PANE_LOST.map(x => [x, Math.max(0, Math.min(999, Math.floor(info.lost?.[x]) || 0))]));
    const pictures = await panePictures(Array.isArray(info.local) ? info.local : [], end - 1500);
    const out = await paneRender({ svg: got.svg, pictures, pw, ph }, Math.max(1000, end - performance.now())), png = panePng(out, pw, ph);
    if (!out) return { state: performance.now() >= end - 50 ? "late" : "failed" };
    if (!png) return { state: "failed" };
    lost.picture += out.gone;
    const c = document.createElement("canvas"); c.width = pw; c.height = ph;
    c.getContext("2d").drawImage(await createImageBitmap(new Blob([png], { type: "image/png" })), 0, 0);
    return { state: "drawn", canvas: c, lost, missing: PANE_LOST.reduce((n, x) => n + lost[x], 0) };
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
