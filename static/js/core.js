// Shared helpers: $, esc, time and number formats, the screenshot hand-off, agent logos.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const params = new URLSearchParams(location.search);
let sid = params.get("id") || "";
let openAgent = null, lastData = null, viewSeq = null, snapSeq = null;

// Claude asked for a screenshot: the page draws itself (modern-screenshot) and sends the PNG back.
function loadShotLib() {
  if (window.modernScreenshot) return Promise.resolve(window.modernScreenshot);
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = "/vendor/modern-screenshot.js";
    s.onload = () => ok(window.modernScreenshot); s.onerror = fail; document.head.appendChild(s); });
}
// Sticky and fixed boxes are drawn where the person sees them. The copy the library draws cannot
// scroll: every scrolled box (the page too) has its content shifted back by its scroll offset
// (restoreScrollPosition), which carries a sticky box away from where it sticks and a fixed one
// with the shifted page. So each is measured here and pinned in the copy: a sticky box moved by
// how far it sticks (its place minus its place unstuck), a fixed one placed absolutely at its
// place in the window, relative to the shifted body (its containing block in the copy).
function pinBoxes() {
  const els = [...document.body.querySelectorAll("*")].filter(e => /^(sticky|fixed)$/.test(getComputedStyle(e).position) && e.getClientRects().length);
  const at = els.map(e => e.getBoundingClientRect()), pos = els.map(e => getComputedStyle(e).position), keep = els.map(e => e.style.position);
  els.forEach((e, i) => { if (pos[i] === "sticky") e.style.position = "static"; });
  const loose = els.map(e => e.getBoundingClientRect()), body = document.body.getBoundingClientRect();
  els.forEach((e, i) => { e.style.position = keep[i]; });
  const pins = new Map(), late = [];
  els.forEach((e, i) => {
    const r = at[i], key = String(i);
    if (pos[i] === "sticky") {
      // Stuck by its bottom edge (the legend under a long timeline): in the copy, which shifts the
      // page back by its scroll, it lands far outside whether or not it sticks now. So it is hidden
      // there and drawn on its own afterwards, at its place in the window.
      if (getComputedStyle(e).bottom !== "auto") {
        late.push(e); pins.set(key, { visibility: "hidden" }); e.setAttribute("data-shot-pin", key); return;
      }
      if (Math.abs(r.top - loose[i].top) < 0.5 && Math.abs(r.left - loose[i].left) < 0.5) return;
      pins.set(key, { position: "relative", top: `${r.top - loose[i].top}px`, left: `${r.left - loose[i].left}px`, bottom: "auto", right: "auto" });
    } else {
      pins.set(key, { position: "absolute", top: `${r.top - body.top}px`, left: `${r.left - body.left}px`, bottom: "auto", right: "auto",
        width: `${r.width}px`, height: `${r.height}px`, margin: "0", transform: "none" });
    }
    e.setAttribute("data-shot-pin", key);
  });
  pins.late = late;
  return pins;
}
// The library copies every element with all its styles, and most of this page is scrolled out of sight (seen:
// 220 of 2459 elements in sight, 2.9 s of drawing). A box out of sight keeps its place and size in the copy;
// what is in it is left out. Kept whole: anything with a part in sight or within 200 px of it, and what takes
// its size or text from its content (tables, menus, inline boxes, drawings).
function shotFilter() {
  const near = new Set(), W = innerWidth + 200, H = innerHeight + 200;
  for (const e of document.body.querySelectorAll("*")) {
    if (near.has(e)) continue;
    const rects = [...e.getClientRects()];
    if (rects.length ? rects.some(r => r.right > -200 && r.bottom > -200 && r.left < W && r.top < H) : getComputedStyle(e).display === "contents")
      for (let p = e; p && !near.has(p); p = p.parentElement) near.add(p);
  }
  const whole = new Map(), keeps = p => p === document.documentElement || p === document.body || near.has(p) || !(p instanceof HTMLElement) || !!p.closest("head, table, select")
    || /^(inline|contents)$/.test(getComputedStyle(p).display);
  return n => { const p = n.parentElement; if (!p) return true; if (!whole.has(p)) whole.set(p, keeps(p)); return whole.get(p); };
}
async function takeShot(seq, session) {
  if (!await paneTurn(seq)) return;
  let pins = new Map();
  try {
    const ms = await loadShotLib();
    // What is on screen, as the person sees it: the window's size times devicePixelRatio, scrolled
    // where it is (the page and every scrolled box in it); canvases (the timeline) come along as images.
    const w = innerWidth, h = innerHeight, s = devicePixelRatio || 1;
    const bg = getComputedStyle(document.body).backgroundColor;
    // First the page in the side window, which draws itself: drawing this one keeps the browser busy for seconds, and its answer would wait behind that.
    const frame = pane.frame?.getBoundingClientRect(), shown = await paneDraw(s).catch(() => ({ state: "failed" }));
    pins = pinBoxes();
    const drawn = await ms.domToCanvas(document.documentElement, { width: w, height: h, scale: s, backgroundColor: bg,
      features: { restoreScrollPosition: true }, filter: shotFilter(),
      onCloneEachNode: c => { const p = c.getAttribute && pins.get(c.getAttribute("data-shot-pin"));
        if (p) for (const [k, v] of Object.entries(p)) c.style.setProperty(k, v, "important"); } });
    // The file has exactly that size whatever the library returned: no stretching, no strip.
    const out = document.createElement("canvas");
    out.width = Math.round(w * s); out.height = Math.round(h * s);
    const g = out.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, out.width, out.height);
    g.drawImage(drawn, 0, 0);
    paneShot(g, s, shown, frame);
    // Second pass: each far-stuck sticky box drawn alone, put where the window shows it.
    for (const e of pins.late || []) {
      const r = e.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const one = await ms.domToCanvas(e, { scale: s, backgroundColor: bg });
      g.drawImage(one, Math.round(r.left * s), Math.round(r.top * s), Math.round(r.width * s), Math.round(r.height * s));
    }
    const png = out.toDataURL("image/png");
    await fetch("/api/snap-upload", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seq, session, png, pane: { state: shown.state, lost: shown.lost || {} }, size: `${w}x${h} window, devicePixelRatio ${s}, PNG ${out.width}x${out.height}` }) });
  } catch (e) { console.error("screenshot failed", e); }
  finally { for (const e of document.querySelectorAll("[data-shot-pin]")) e.removeAttribute("data-shot-pin"); }
}

// A request that needs the write token. The server makes a new token at every start and the page may
// stay open across one: a 403 fetches the token the server gives out now (in the page itself, which only
// this origin can read) and asks once more.
let TOKEN = document.querySelector('meta[name="team-kit-token"]')?.content || "";
async function askOwn(path, opts = {}) {
  const ask = () => fetch(path, { signal: AbortSignal.timeout(10000), ...opts, headers: { ...opts.headers, "X-Team-Kit-Token": TOKEN } });
  const r = await ask();
  if (r.status !== 403) return r;
  const now = (await (await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(5000) })).text()).match(/<meta name="team-kit-token" content="([\w-]+)">/)?.[1];
  if (!now || now === TOKEN) return r;
  TOKEN = now;
  return ask();
}

const ago = t => { if (!t) return "–"; const s = Math.max(0, Date.now()/1000 - t);
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s/60)}m ago` : `${(s/3600).toFixed(1)}h ago`; };
const k = n => n >= 1e6 ? (n/1e6).toFixed(1)+"M" : n >= 1e3 ? Math.round(n/1e3)+"k" : String(n||0);
const short = t => t.includes(":") ? t.split(":").pop() : t;
// Fills a <template> of orgchart.html and returns its HTML (see the note there): [data-text] gets
// d[key] as text, [data-html] / [data-swap] HTML the page made itself, [data-attr="attr:key ..."]
// attributes (left out when null or false), [data-if] is dropped when d[key] is empty.
function fill(id, d) {
  const root = document.getElementById(id).content.cloneNode(true), all = s => [...root.querySelectorAll(s)];
  for (const el of all("[data-if]")) { if (!d[el.dataset.if]) el.remove(); else el.removeAttribute("data-if"); }
  for (const el of all("[data-text]")) { el.textContent = d[el.dataset.text] ?? ""; el.removeAttribute("data-text"); }
  for (const el of all("[data-html]")) { el.innerHTML = d[el.dataset.html] ?? ""; el.removeAttribute("data-html"); }
  for (const el of all("[data-attr]")) {
    for (const p of el.dataset.attr.split(" ")) { const [a, key] = p.split(":"), v = d[key]; if (v == null || v === false) el.removeAttribute(a); else el.setAttribute(a, v); }
    el.removeAttribute("data-attr");
  }
  const box = document.createElement("div"); box.append(root);
  for (const el of box.querySelectorAll("[data-swap]")) el.outerHTML = d[el.dataset.swap] ?? "";
  return box.innerHTML;
}
// Logos: the plugin's roles have their own, icons.json can assign one to any agent type (an emoji
// or an image); the rest keep a letter. Drawn in the agent's colour (`ink`, agentInk() in usage.js; without it the role's) on a tinted tile.
let ICONS = {};
// Font Awesome Free, from the plugin's own copy: a browser loads each font only when a logo of
// that style is shown, and caches it for good (the URL carries the version).
const FA_FACE = { s: ["tk-fa-s", "fa-solid-900", 900], r: ["tk-fa-r", "fa-regular-400", 400], b: ["tk-fa-b", "fa-brands-400", 400] };
async function loadIcons(strict = false) {  // strict: throw on failure, so start-up retries
  try {
    let d = await first("icons", sid);
    if (!d) { const r = await fetch(`/api/icons?id=${encodeURIComponent(sid)}`); if (!r.ok) throw new Error(`icons ${r.status}`); d = await r.json(); }
    ICONS = d.icons || {};
    if (!$("#fafaces") && d.fa) document.head.insertAdjacentHTML("beforeend", `<style id="fafaces">${Object.values(FA_FACE).map(([fam, file, w]) =>
      `@font-face{font-family:"${fam}";font-style:normal;font-weight:${w};font-display:block;src:url(/vendor/fontawesome/${file}.woff2?v=${encodeURIComponent(d.fa)}) format("woff2")}`).join("")}</style>`);
  } catch (e) { if (strict) throw e; }
}
function badge(type, letter, cls = "", ink = inkOf(type)) {
  const ic = ICONS[type] || ICONS[short(String(type))];
  const one = t => typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter().segment(t)].length === 1 : [...t].length <= 2;
  const fa = ic?.fa && FA_FACE[ic.style] && /^[0-9a-f]{2,5}$/.test(ic.fa);
  const inner = fa ? `<i class="fa" style="font-family:${FA_FACE[ic.style][0]};font-weight:${FA_FACE[ic.style][2]}">&#x${ic.fa};</i>` : (ic?.emoji && one(ic.emoji) ? `<span class="em">${esc(ic.emoji)}</span>` : ic?.src ? `<img src="${esc(ic.src)}" alt="">` : esc(letter));
  return `<span class="tile ${cls}" style="background:color-mix(in srgb, ${ink} 22%, transparent);color:${type === "lead" ? "var(--lead-ink)" : ink}">${inner}</span>`;
}

