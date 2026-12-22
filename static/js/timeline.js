// Timeline view: agents as columns, time down, chat beside it, resources on the right.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// ---- Timeline: one column per agent, time runs down (newest at the bottom), messages as arrows ----
// One linear time scale for the columns. Only stretches with nothing at all happening (no agent
// working, no message, nothing said) for over 10 minutes are folded into a thin marker. The chat on
// the right keeps its own natural layout; it is coupled to the columns at the bottom line: the
// message whose time is at that line stands just above it there.
const KINDS = [["thinking", "Thinking"], ["read", "Reading, searching"], ["edit", "Editing"], ["run", "Running a command or tool"], ["talk", "Messaging, delegating"], ["ask", "Asking the person"], ["idle", "Idle"]];
const KLABEL = Object.fromEntries(KINDS);
const INKS = ["#d98a2b", "#3fa66f", "#e0646c", "#9a7bff", "#2aa5b0", "#d46aa6", "#7f8a99", "#b59a2f", "#5aa0e0"];
const ROLE_INK = { lead: "#d97757" };  // as --lead
const inkOf = type => ROLE_INK[type] || INKS[[...String(type)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % INKS.length];
const ZOOMS = [["100", "Normal", "100 px per minute"], ["day", "Overview", "The whole day on one screen"]];
const DMINLW = 14, HDR = 40, DTOP = 10, DQUIET = 2700, DFOLD = 18, TOP = 52, MINLW = 62, MAXLW = 110, MAXLW2 = 180, BOT = 14, GUT = 46, CG = 14, GAP = 20, QUIET = 600, FOLD = 30, CHUNK = 3600;
const tl = { ppm: 100, day: params.get("zoom") === "day", S: 100 / 60, win: +(params.get("win") ?? 3600), lo: null, end: null, first: null, live: false, edge: null,
  agents: [], by: {}, segs: {}, msgs: new Map(), conv: {}, src: "lead", seen: {}, msg: null, pinned: true, busy: false, again: false, lastFetch: 0,
  early: false, hover: null, lanes: {}, nl: 1, keys: [""], roles: ["lead"], wt: null, need: new Set(), peak: 1, pk: 1, sx: 0, top: TOP, bp: [], folds: [], cmap: [], chatSet: -1, headKey: "", load: null };
const pad2 = n => String(n).padStart(2, "0");
const clock = (t, secs) => { const d = new Date(t * 1000); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}${secs ? ":" + pad2(d.getSeconds()) : ""}`; };
const dur = s => s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad2(Math.round(s % 60))}s` : `${Math.floor(s / 3600)}h ${pad2(Math.round(s % 3600 / 60))}m`;
const durWords = s => s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h${Math.round(s % 3600 / 60) ? ` ${Math.round(s % 3600 / 60)} min` : ""}`;
const nameOf = a => a.id === "lead" ? "Lead" : short(a.type);
// A colour variable as the canvas can use it: the palette is light-dark(...), so it is resolved
// through a hidden element and kept until the theme changes (themeChanged() empties the cache).
const CSSV = new Map();
const cssVar = n => {
  if (!CSSV.has(n)) {
    const p = $("#cssprobe") || document.body.appendChild(Object.assign(document.createElement("i"), { id: "cssprobe", hidden: true }));
    p.style.color = ""; p.style.color = `var(${n}, transparent)`; CSSV.set(n, getComputedStyle(p).color);
  }
  return CSSV.get(n);
};
const endOf = a => a.done ? (a.last ?? a.first) : tl.end;

function startTimeline() {
  document.body.classList.add("timeline"); document.documentElement.classList.add("tlv");
  const p = new URLSearchParams(location.search); if (p.has("view")) { if (p.get("view") === "overview") { tl.day = true; p.set("zoom", "day"); } p.delete("view"); history.replaceState(null, "", "?" + p); }  // view=overview: a tab that show_in_chart opened
  return loadTimeline(true);
}
$("#tlzoom").innerHTML = ZOOMS.map(([v, l, t]) => `<button type="button" data-zoom="${v}" title="${t}">${l}</button>`).join("");
$("#tlzoom").onclick = e => { const b = e.target.closest("[data-zoom]"); if (b && tl.lo !== null) setDay(b.dataset.zoom === "day"); };
// Overview: the whole day (from local midnight, or from the start of an agent still at work after it)
// on one screen, linear. Normal: 100 px per minute, folded quiet stretches, scrolls.
function setDay(on, t) {
  const p = new URLSearchParams(location.search); on ? p.set("zoom", "day") : p.delete("zoom"); history.replaceState(null, "", "?" + p);
  const tRef = t ?? (tl.day ? null : tAt(refY()));
  tl.day = on; tl.chatUser = 0; dropHold(); $("#tlpop").classList.remove("show", "seg", "pinned");
  if (on) { tl.pinned = true; layout(); ensureDay(); return; }
  tl.pinned = t == null; layout(); if (tRef != null && t != null) scrollToY(Y(tRef));
}
function dayStart() {
  const d = new Date(); d.setHours(0, 0, 0, 0); let s = d / 1000;
  // Earlier only for work that runs across midnight (a stretch with gaps under 3 min), from that stretch's start.
  const mid = s;
  for (const a of tl.agents) {
    let t0 = null, t1 = -Infinity;
    for (const g of a.segs || []) {
      if (g[2] === "idle") continue; if (g[0] > mid + GAPJOIN) break;
      if (g[0] - t1 > GAPJOIN) t0 = g[0]; t1 = Math.max(t1, g[1]);
      if (t0 < mid && t1 > mid) s = Math.min(s, t0);
    }
  }
  return Math.max(s, tl.first ?? s);
}
async function ensureDay() {  // load back to the day's start (once; live updates add the rest)
  if (!tl.day || tl.lo === null || tl.lo <= dayStart() + 0.5) return;
  if (tl.busy || tl.early) { setTimeout(ensureDay, 200); return; }
  tl.early = true;
  try { await fetchBefore(Math.ceil(tl.lo - dayStart() + 60)); layout(); } catch {}
  tl.early = false;
  if (tl.again) { tl.again = false; loadTimeline(); }
}
function tlReset() { Object.assign(tl, { res: null, resT: 0, lo: null, end: null, agents: [], by: {}, segs: {}, msgs: new Map(), conv: {}, src: "lead", seen: {}, msg: null, pinned: true, hover: null, early: false }); }

// ---- Data: windows of the run, merged; earlier windows load when the person scrolls up ----
const api = (path, q) => fetch(`/api/${path}?id=${encodeURIComponent(sid)}&${q}`).then(r => r.json());
const convQ = (src, after, before) => api("conversation", `agent=${encodeURIComponent(src)}&after=${after}${before ? "&before=" + before : ""}`);
function takeAgents(d) {
  tl.agents = d.agents.map(({ segs, ...a }) => a); tl.by = Object.fromEntries(tl.agents.map(a => [a.id, a]));
  tl.first = d.first; tl.live = d.live; tl.edge = d.edge;
}
function mergeSegs(d, dropFrom) {
  for (const a of d.agents) {
    const m = tl.segs[a.id] ||= new Map();
    if (dropFrom != null) for (const [k, s] of m) if (s[1] > dropFrom) m.delete(k);
    for (const s of a.segs) m.set(s[0], s);
  }
  for (const a of tl.agents) a.segs = [...(tl.segs[a.id] || new Map()).values()].sort((x, y) => x[0] - y[0]);
}
const convSrcs = () => [...new Set(["lead", tl.src])].filter(s => s && !tl.msg);
async function loadTimeline(force) {
  if (tl.busy || tl.early) { tl.again = true; return; }
  const wait = force ? 0 : Math.max(0, 2000 - (Date.now() - tl.lastFetch));  // live updates come in bursts
  tl.busy = true;
  if (wait) await new Promise(r => setTimeout(r, wait));
  try {
    tl.lastFetch = Date.now();
    if (tl.lo === null) {  // first load: the last hour (or ?win=), whole segments
      const got = tl.day === FIRST.day && tl.win === (tl.day ? tl.win : FIRST.win), d = await (got ? first("timeline", sid) : undefined) ?? await api("timeline", `window=${tl.day ? Math.ceil(Date.now() / 1000 - dayStart() + 60) : tl.win}`);
      if (d.error) { $("#tledge").textContent = d.error; throw 0; }
      takeAgents(d); tl.lo = d.start; tl.end = d.end; tl.prev = d.prev; tl.msgs = new Map(d.messages.map(m => [m.id, m])); mergeSegs(d, null);
      const srcs = convSrcs(), cs = await Promise.all(srcs.map(async s => (got && s === "lead" ? await first("conversation", sid) : undefined) ?? convQ(s, tl.lo)));  // the list once: tl.src may change while waiting
      srcs.forEach((s, i) => tl.conv[s] = cs[i].items || []);
    } else {  // live: the tail again, from a little before the last end
      const cut = Math.max(tl.lo, tl.end - 300), d = await api("timeline", `window=${Math.ceil(Date.now() / 1000 - cut + 5)}`);
      if (d.error) throw 0;
      takeAgents(d); tl.end = d.end; const from = Math.max(tl.lo, d.start);
      for (const [k, m] of tl.msgs) if (m.t >= from) tl.msgs.delete(k);
      d.messages.forEach(m => m.t >= tl.lo && tl.msgs.set(m.id, m)); mergeSegs(d, from);
      const srcs = convSrcs(), had = srcs.map(s => !!tl.conv[s]), cs = await Promise.all(srcs.map((s, i) => convQ(s, had[i] ? from : tl.lo)));
      srcs.forEach((s, i) => { const old = had[i] && tl.conv[s];  // asked for whole: it replaces what tlShow fetched meanwhile, else every row stands twice
        tl.conv[s] = old ? old.filter(it => it.t < from).concat(cs[i].items || []) : (cs[i].items || []); });
    }
    const strips = loadRes(tl.resT ? tl.resT + 0.01 : tl.lo - 120);
    if (await Promise.race([strips, new Promise(r => setTimeout(r, 40, "late"))]) === "late") { layout(); await strips; }  // the columns and the chat don't wait for the strips
    layout(); if (tl.day && tl.lo > dayStart() + 0.5) setTimeout(ensureDay);
  } catch (e) { if (e !== 0) { console.error(e); window.tlError = String(e?.stack || e); $("#tldetail").innerHTML = `<div class="muted">${e instanceof TypeError && /fetch/i.test(e.message) ? "Can't reach the org chart server." : "The timeline could not be drawn: " + esc(String(e.message || e))}</div>`; } }
  tl.busy = false;
  if (tl.again) { tl.again = false; loadTimeline(); }
}
async function fetchBefore(win) {  // one more window before what is loaded, merged in
  const lo = tl.lo, d = await api("timeline", `before=${lo}&window=${win}`), srcs = convSrcs();
  const cs = await Promise.all(srcs.map(s => convQ(s, d.start, lo)));
  for (const m of d.messages) if (m.t < lo) tl.msgs.set(m.id, m);
  takeAgents(d); mergeSegs(d, null); tl.lo = d.start; tl.prev = d.prev;
  srcs.forEach((s, i) => tl.conv[s] = (cs[i].items || []).concat(tl.conv[s] || []));
  await loadRes(d.start - 120, lo - 120);
}
async function loadEarlier() {
  if (tl.day || tl.early || tl.lo === null || tl.lo <= tl.first + 0.5) return;
  if (tl.busy) { setTimeout(loadEarlier, 200); return; }  // a live update is being merged: right after it
  tl.early = true; $("#tledge").textContent = "Loading earlier…";
  try {
    // An hour back, or further when nothing happened in that hour (to just before the last thing that did).
    const tRef = tAt(refY());
    await fetchBefore(Math.ceil(Math.max(CHUNK, tl.prev ? tl.lo - tl.prev + 600 : 0)));
    layout(); if (!tl.hold) scrollToY(Y(tRef));  // the scroll position stays on the same moment
  } catch {}
  tl.early = false; edgeText();
  if (tl.again) { tl.again = false; loadTimeline(); }
  if (!tl.day && $("#tlcols").getBoundingClientRect().top > -900) setTimeout(loadEarlier, 50);  // an empty hour adds no height: keep going
}

// ---- The time scale: linear, with folded empty stretches ----
function buildScale() {
  const busy = [];
  for (const a of tl.agents) for (const s of a.segs || []) if (s[2] !== "idle") busy.push([s[0], s[1]]);
  for (const m of tl.msgs.values()) busy.push([m.t, m.t]);
  for (const s of Object.keys(tl.conv)) for (const it of tl.conv[s]) if (it.t) busy.push([it.t, it.t]);
  busy.push([tl.end, tl.end]);
  busy.sort((x, y) => x[0] - y[0]);
  // Quiet stretches fold: over 10 min in Normal, over 45 min in Overview (where nights would take half the screen).
  const from = tl.day ? (tl.d0 = dayStart()) : tl.lo, quiet = tl.day ? DQUIET : QUIET, folds = []; let reach = from;
  for (const [a, b] of busy) { if (b < from) continue; if (a - reach > quiet) folds.push([reach + 30, a - 30]); reach = Math.max(reach, b); }
  tl.folds = folds.filter(([a, b]) => b > a && a >= from);
  if (tl.day) tl.folds = tl.folds.reduce((m, f) => { const l = m[m.length - 1]; if (l && f[0] - l[1] < 900) l[1] = f[1]; else m.push([...f]); return m; }, []);  // two folds a short burst apart: one band
  if (tl.day) {  // one screen: the day's start at the top, now at the bottom
    const pageTop = $("#tlcols").getBoundingClientRect().top + scrollY, folded = tl.folds.reduce((n, [a, b]) => n + b - a, 0);
    tl.dayTop = pageTop;
    const room = Math.max(120, innerHeight - ($("#tldetail").offsetHeight || 50) - pageTop - DTOP - BOT - 2);
    tl.top = DTOP; tl.S = Math.max(1e-4, room - tl.folds.length * DFOLD) / Math.max(60, tl.end - from - folded);
    const bp = [[from, DTOP]];
    for (const [a, b] of tl.folds) { const l = bp[bp.length - 1], ya = l[1] + (a - l[0]) * tl.S; bp.push([a, ya], [b, ya + DFOLD]); }
    const l = bp[bp.length - 1]; bp.push([tl.end, l[1] + (tl.end - l[0]) * tl.S]); tl.bp = bp;
    dayModel(from);
    return;
  }
  const S = tl.S = tl.ppm / 60;
  // At the session's start, room above it so the bottom line (and the chat) can reach the very start.
  tl.top = tl.lo <= tl.first + 0.5 ? Math.max(TOP, innerHeight - ($("#tldetail").offsetHeight || 50) - ($("#tlcols").getBoundingClientRect().top + scrollY)) : TOP;
  const bp = [[tl.lo, tl.top]];
  for (const [a, b] of tl.folds) { const ya = bp[bp.length - 1][1] + (a - bp[bp.length - 1][0]) * S; bp.push([a, ya], [b, ya + FOLD]); }
  const l = bp[bp.length - 1]; bp.push([tl.end, l[1] + (tl.end - l[0]) * S]);
  tl.bp = bp;
}
function Y(t) {
  const bp = tl.bp; if (!bp.length) return tl.top;
  if (tl.day) t = Math.max(t, bp[0][0]);  // before the day: on its top edge
  if (t <= bp[0][0]) return bp[0][1] - (bp[0][0] - t) * tl.S;
  let lo = 0, hi = bp.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bp[m][0] <= t) lo = m; else hi = m; }
  const [t0, y0] = bp[lo], [t1, y1] = bp[hi];
  return t >= t1 ? y1 + (t - t1) * tl.S : y0 + (t - t0) / Math.max(1e-9, t1 - t0) * (y1 - y0);
}
function tAt(y) {
  const bp = tl.bp; if (!bp.length) return 0;
  if (y <= bp[0][1]) return bp[0][0] - (bp[0][1] - y) / (tl.S);
  let lo = 0, hi = bp.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bp[m][1] <= y) lo = m; else hi = m; }
  const [t0, y0] = bp[lo], [t1, y1] = bp[hi];
  return y >= y1 ? t1 + (y - y1) / (tl.S) : t0 + (y - y0) / Math.max(1e-9, y1 - y0) * (t1 - t0);
}

// ---- Lanes: the lead first, then a block of lanes per role, in a fixed order; a lane is reused once its helper has ended, by the same role only ----
const ROLE_ORDER = ["builder", "breaker", "critic", "challenger", "teacher", "reference", "speed", "flow-watcher"];  // other types after these, as they first appeared
function buildLanes() {
  const hs = tl.agents.filter(a => a.id !== "lead" && a.first != null && !(tl.day && endOf(a) < tl.d0)).sort((x, y) => x.first - y.first || (x.id < y.id ? -1 : 1));
  const blocks = new Map(ROLE_ORDER.map(r => [r, []]));  // role: its lanes, each a list of helpers
  for (const a of tl.agents.filter(a => a.id !== "lead" && a.first != null).sort((x, y) => x.first - y.first)) if (!blocks.has(short(a.type || "?"))) blocks.set(short(a.type || "?"), []);
  const of = a => blocks.get(short(a.type || "?"));
  if (tl.day) for (const a of hs) of(a).push([a]);  // Overview: every agent of the day its own lane
  else {
    // Over the whole session and in time, not only what is loaded: loading earlier hours moves no column.
    // Between two helpers in a lane there is room for the second one's header card. A helper keeps the
    // lane it was shown in; only one that ended and works again, its lane taken since, gets another.
    const room = (HDR + 10) / tl.S, was = tl.laneWas || new Map(), now = tl.laneWas = new Map();
    const free = (l, a) => !l || l.every(b => endOf(b) + room <= a.first || endOf(a) + room <= b.first);
    const put = (a, i) => { const ls = of(a); while (ls.length <= i) ls.push([]); ls[i].push(a); now.set(a.id, { i, end: a.done ? endOf(a) : Infinity }); };
    const kept = a => was.has(a.id) && endOf(a) <= was.get(a.id).end + 1;
    for (const a of hs) if (kept(a)) put(a, was.get(a.id).i);
    for (const a of hs) if (!kept(a)) { const ls = of(a), w = was.get(a.id)?.i; let i = w != null && free(ls[w], a) ? w : 0; while (!free(ls[i], a)) i++; put(a, i); }
  }
  const lanes = { lead: 0 }; tl.keys = [""]; tl.roles = ["lead"];
  for (const [r, ls] of blocks) ls.forEach((l, i) => { for (const a of l) lanes[a.id] = tl.keys.length; tl.keys.push(r + ":" + i); tl.roles.push(r); });
  tl.lanes = lanes; tl.nl = tl.keys.length;
  if (tl.day) return;
  // The most lanes ever in view at once: it sets how wide a lane is, the same all session.
  const ev = [], see = innerHeight / tl.S;
  for (const a of hs) ev.push([a.first, 1, lanes[a.id]], [endOf(a) + see, -1, lanes[a.id]]);
  const on = new Map(); for (const [, d, k] of ev.sort((x, y) => x[0] - y[0])) { const n = (on.get(k) || 0) + d; n ? on.set(k, n) : on.delete(k); tl.peak = Math.max(tl.peak, on.size + 1); }
}
// ---- Resources on the right: a strip per type (CPU, memory, GPU, then what a service limits at
// once), in it a heat column per machine: how much of its cap is in use, on one fixed scale. Only what
// goes up and down is here (measure "load"): that is where a bottleneck shows. What fills up until a
// reset or a clean-up (a budget: Claude usage, disk space) is not. History kept by the server, also over restarts. ----
async function loadRes(after, before) {
  try {
    const h = await (tl.resT || before ? undefined : first("strips", sid)) ?? (await (await fetch(`/api/resources?hist=1&after=${Math.max(0, after)}${before ? "&before=" + before : ""}`)).json()).hist ?? {};
    tl.res ||= {};
    for (const [n, v] of Object.entries(h)) {
      const m = tl.res[n] ||= { label: v.label, kind: v.kind, points: [] }; m.label = v.label; Object.assign(m.measure ||= {}, v.measure);
      const have = new Set(m.points.map(p => p[0])); m.points = m.points.concat(v.points.filter(p => !have.has(p[0]))).sort((a, b) => a[0] - b[0]);
      tl.resT = Math.max(tl.resT || 0, m.points[m.points.length - 1]?.[0] || 0);
    }
  } catch {}
  await loadUseHist(after, before);
  resLines();
}
// Series, name, name above the strip. Not disk space ("Disk" in the history): it only fills up.
const RES_TYPES = [["CPU", "CPU", "CPU"], ["Mem", "Memory", "Mem"], ["GPU", "GPU", "GPU"], ["DiskIO", "Disk activity", "Disk"], ["Net", "Network", "Net"]];
const resOf = { DiskIO: "% of the time busy", Net: "% of its maximum" };  // the others: % of the machine
// The network: Mbit/s in and out are kept, and held here against the maximum known now: the internet
// speed (measured or typed in under Settings; for another machine in its entry), else the card's link.
const netOf = n => res?.sources?.find(s => s.name === n)?.net || {};
const netKey = () => JSON.stringify((res?.sources || []).map(s => s.net || 0));
const netCap = (net, p, way) => net[way === "in" ? "down_mbps" : "up_mbps"] || p["Net link"] || null;
function netPct(net, p) {
  const v = ["in", "out"].map(w => { const c = netCap(net, p, w); return c && p["Net " + w] != null ? Math.min(100, p["Net " + w] / c * 100) : null; }).filter(x => x != null);
  return v.length ? Math.max(...v) : null;
}
// The speed test's own traffic: seconds from..to, and until the check after it, whose value it is in.
const netTest = (n, t0, t1) => (netOf(n).tests || []).some(([a, b]) => a <= t1 && b + 30 >= t0);
function resLines() {
  const src = Object.entries(tl.res || {}).map(([n, m]) => ({ n, label: m.label, machine: m.kind === "machine", measure: m.measure || {}, gap: resGap(n), pts: m.points.filter(p => p[0] >= tl.lo - 120).map(p => p[1]["Net in"] == null ? p : [p[0], { ...p[1], Net: netPct(netOf(n), p[1]) }]) }));
  tl.netKey = netKey();
  localLoad(src);  // usage.js: this machine's CPU from the samples its agents' shares come from
  const has = (s, k) => s.pts.some(p => p[1][k] != null), ms = src.filter(s => s.machine);
  // A letter per machine under the type's name; numbers when two names start alike.
  const ab = ms.map(m => (m.label.match(/[\p{L}\p{N}]/u) || ["?"])[0].toUpperCase()), clash = new Set(ab).size < ab.length;
  ms.forEach((m, i) => m.ab = clash ? String(i + 1) : ab[i]);
  const out = RES_TYPES.map(([k, label, short]) => ({ n: "type:" + k, label, k, short, cols: ms.filter(m => has(m, k) && m.measure[k] !== "budget").map(m => ({ n: m.n, k, name: m.label, ab: ms.length > 1 ? m.ab : "", pts: k === "CPU" && m.cpu || (k === "DiskIO" || k === "Net" ? m.pts.filter(p => p[1][k] != null) : m.pts), gap: m.gap })) }));
  for (const s of src) if (!s.machine) out.push({ n: s.n, label: s.label, cols: Object.keys(s.measure).filter(k => s.measure[k] === "load" && has(s, k)).map(k => ({ n: s.n, k, name: k, ab: "", pts: s.pts, gap: s.gap })) });
  // (Disk and network: a server's first check has nothing to compare with yet; that point is skipped, not a hole.)
  tl.resg = out.filter(g => g.cols.length); tl.resm = ms.length > 1 ? ms : [];
}
// Seconds without a point before a source counts as not watched: well over its own check interval
// (a machine is checked every 30 s), and never under 3 minutes.
function resGap(n) {
  const every = res?.sources?.find(s => s.name === n)?.every || { machine: 30, claude: 300 }[tl.res?.[n]?.kind] || 60;
  return Math.max(180, 2.5 * every);
}
// A column's value over the moments t0..t1 (one row of pixels), for the drawing and the popup alike:
// the average of its checks in there, else between the two around it; the last one holds until the
// next check is due. Null: no data (nobody watched, or it did not answer), never the same as 0.
function resVal(c, t0, t1) {
  const pts = c.pts, now = Math.min(tl.end, Date.now() / 1000), at = i => pts[i]?.[1][c.k];
  let lo = 0, hi = pts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m][0] < t0) lo = m + 1; else hi = m; }
  let n = 0, sum = 0, i = lo; for (; i < pts.length && pts[i][0] < t1; i++) if (at(i) != null) { n++; sum += at(i); }
  if (n) return sum / n;
  const p = lo - 1, t = (t0 + t1) / 2, a = at(p), b = at(i);
  if (a != null && b != null && pts[i][0] - pts[p][0] <= c.gap) return a + (b - a) * (t - pts[p][0]) / (pts[i][0] - pts[p][0]);
  if (a != null && i >= pts.length && t <= now + 1 && t - pts[p][0] <= c.gap) return a;
  return null;
}
const RES_FULL = 90;  // % of the cap from which it counts as full: its own colour and a dark edge
const resInk = v => { const [a, b] = ["--heat0", "--heat1"].map(n => cssVar(n).match(/[\d.]+/g).map(Number)), f = Math.max(0, Math.min(1, v / RES_FULL)); return v >= RES_FULL ? cssVar("--full") : `rgb(${[0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * f)).join()})`; };
function noData(g) {  // thin slanted lines: not a colour of the scale
  const c = document.createElement("canvas"), d = devicePixelRatio || 1; c.width = c.height = 6 * d;
  const h = c.getContext("2d"); h.scale(d, d); h.strokeStyle = cssVar("--faint"); h.lineWidth = 1; h.beginPath();
  for (const x of [-6, 0, 6]) { h.moveTo(x, 6); h.lineTo(x + 6, 0); } h.stroke();
  const p = g.createPattern(c, "repeat"); p.setTransform(new DOMMatrix().scale(1 / d)); return p;
}
function paintRes(g, G, off, Hv) {
  const y0 = Math.max(Math.floor(off), Math.ceil(Y(tl.day ? tl.d0 : tl.lo))), y1 = Math.min(Math.ceil(off + Hv), Math.floor(Y(tl.end))), ink = cssVar("--ink"), none = noData(g);
  const at = []; for (let y = y0; y <= y1; y++) at.push(tAt(y));
  const pal = Array.from({ length: 46 }, (_, i) => resInk(i * 2));  // steps of 2 %, 45: full
  for (const st of G.strips) for (const c of st.cols) {
    const x = G.rx + c.x, run = (q, a, b) => {
      g.fillStyle = q < 0 ? none : pal[q]; g.fillRect(x, y0 + a, c.w, b - a + (q < 0 ? 0 : 0.6));  // a little over the next one: no pale seams between pixels
      if (q === 45) { g.fillStyle = ink; g.fillRect(x, y0 + a, Math.min(2, c.w / 4), b - a); }
    };
    let q = null, from = 0;
    for (let i = 0; i + 1 < at.length; i++) {
      const v = resVal(c.c, at[i], at[i + 1]), n = v == null ? -1 : v >= RES_FULL ? 45 : Math.min(44, Math.round(Math.max(0, v) / 2));
      if (n !== q) { if (q !== null) run(q, from, i); q = n; from = i; }
    }
    if (q !== null) run(q, from, at.length - 1);
    if (c.c.k === "Net") for (const [a, b] of netOf(c.c.n).tests || []) {  // a frame: the speed test itself
      const ya = Math.floor(Y(a)), h = Math.max(4, Math.ceil(Y(b + 30)) - ya); if (ya > y1 || ya + h < y0) continue;
      g.strokeStyle = ink; g.lineWidth = 1; g.strokeRect(x + 0.5, ya + 0.5, c.w - 1, h);
    }
  }
}
// Windows wider than 1270 px: strips and lanes grow with the window, up to full size at 2560 px
// (the chat column does the same in orgchart.css, --chatw).
const wideTo = (a, b) => Math.round(a + (b - a) * Math.max(0, Math.min(1, (innerWidth - 1270) / 1290)));
// The strips' x (from the resources column's left), widths and columns: a machine's column is narrower
// the more there are, and never so wide that the helpers lose room to it: 30 % of the width and, at
// 1270 px, 210 px at most. Columns give way first, then the room between strips and their names.
const RES_GAP = 8, RES_LAB = 26;  // RES_LAB: room for a type's name
function resGeo(W) {
  const gs = tl.resg || []; if (!gs.length) return { RW: 0, strips: [] };
  const most = Math.max(...gs.map(g => g.cols.length)), room = Math.min(W * 0.3, wideTo(210, 360)); let min = W < 520 ? 25 : RES_LAB, gap = W < 520 ? 5 : RES_GAP; const lab = g => g.k ? min : min + 12, size = w => gs.reduce((n, g) => n + Math.max(lab(g), g.cols.length * w) + gap, 0);  // a service's name is longer
  let w = most < 2 ? wideTo(26, 36) : most < 3 ? wideTo(14, 20) : most < 4 ? wideTo(11, 16) : wideTo(9, 13);
  while (w > 4 && size(w) > room) w--;
  while (gap > 3 && size(w) > room) gap--;
  while (min > 20 && size(w) > room) min--;
  let x = 0; const strips = gs.map(g => {
    const n = g.cols.length, sw = Math.max(lab(g), n * w), cw = sw / n, st = { g, x, w: sw, cols: g.cols.map((c, i) => ({ c, x: Math.round(x + i * cw), w: Math.round(x + (i + 1) * cw) - Math.round(x + i * cw) - (n > 1 ? 1 : 0) })) };
    x += sw + gap; return st;
  });
  return { RW: x, strips };
}
// Lanes keep a readable width, the same all session (from the most that were ever in view at once).
// In Normal only a lane with a helper in view takes room: tl.wt holds the open ones (key: 0..1, between
// the two while they move), tl.need the ones that should be open (viewLanes). When the open ones do
// not fit, they scroll sideways (scrollbar under the lane headers, arrows, or Shift + wheel) while the
// lead's column stays on the left. In Normal the arrows stand over the time gutter and the scrollbar
// hangs under the header, so neither moves a column; Overview shows all lanes at once and has its
// arrows at the sides (lo..hi between them).
const ARW = 20, SLIM = 6;
function laneGeo() {
  const W = $("#tlcols").clientWidth || 800, RG = resGeo(W), RW = RG.RW, lanesR = W - GUT - RW, x0 = CG, avail = lanesR - x0, maxLw = wideTo(MAXLW, MAXLW2);
  const lwAt = n => Math.min(maxLw, avail / Math.min(n, Math.max(2, Math.floor(avail / MINLW))));  // Normal: whole lanes fill the width
  let lw = tl.day ? Math.max(DMINLW, Math.min(maxLw, avail / tl.nl)) : lwAt(tl.pk);
  const pad = tl.day && tl.nl * lw - avail > 0.5 ? ARW : 0;
  if (pad) { const n = Math.max(1, Math.floor((avail - 2 * ARW) / lw) - 1); lw = Math.floor((avail - 2 * ARW) / (n + 1)); }  // whole lanes fit between the arrows
  const split = x0 + lw, lo = split + pad, hi = lanesR - pad, bw = tl.day ? Math.max(3, Math.min(30, Math.round(lw * 0.62))) : Math.max(14, Math.min(46, lw - 22));
  // Per lane: its left edge, width, and its bar's middle and width. A lane in view that has to wait for
  // its room (the person scrolls or hovers) shows its bar as a slim line between the columns.
  const at = [{ x: 0, w: lw, c: lw / 2, b: bw }]; let x = 0, slim = [];
  for (let k = 1; k < tl.nl; k++) {
    const f = tl.day ? 1 : tl.wt?.get(tl.keys[k]) ?? 0, L = { x, w: f * lw, c: x + f * lw / 2, b: SLIM + (bw - SLIM) * f };
    if (f) slim = []; else if (tl.need.has(tl.keys[k])) {   // side by side in the gap, each in a place of its own (left of the first column the gap is half as wide)
      slim.push(L); const n = slim.length, half = (lw - bw) / 2, l = x ? x - half : 0, step = Math.min(SLIM + 2, (x + half - l) / n), c0 = Math.max(l + step / 2, x - (n - 1) / 2 * step);
      slim.forEach((s, i) => { s.c = c0 + i * step; s.b = Math.max(1, Math.min(SLIM, step - 2)); });
    }
    at.push(L); x += f * lw;
  }
  const range = Math.max(0, Math.ceil(x - (hi - lo) - 0.5)), sx = tl.sx = Math.max(0, Math.min(tl.sx, range)), left = k => k ? lo - sx : x0;
  return { W, x0, lw, lwAt, split, lo, hi, range, sx, lanesR, arrows: pad ? [split, hi] : [lanesR + 2, lanesR + 24], rx: lanesR + GUT, RW, strips: RG.strips, bw,
    lx: k => Math.round(left(k) + at[k].x), lwk: k => at[k].w, bx: k => Math.round(left(k) + at[k].c - at[k].b / 2), bwk: k => Math.round(at[k].b) };
}
// The lanes with a bar or header card in view (or just outside it) are open. A change that moves no
// column shown (a lane at the right end, or one for another) comes at once. One that does waits until
// the person neither scrolls nor hovers, and is then one short movement.
let laneT = 0, laneMove = false;
function viewLanes() {
  if (tl.day) { tl.wt = null; return; }
  const y0 = $("#tlcanvas").getBoundingClientRect().top - $("#tlcols").getBoundingClientRect().top - 60, y1 = refY() + 60, need = tl.need = new Set();
  for (const a of tl.agents) if (tl.lanes[a.id] && Y(endOf(a)) >= y0 && Y(a.first) - HDR <= y1) need.add(tl.keys[tl.lanes[a.id]]);
  tl.peak = Math.max(tl.peak, need.size + 1);
  if (!tl.wt) return laneSet();  // the first drawing, or back from the Overview
  if (laneMove || (tl.pk === tl.peak && tl.wt.size === need.size && [...need].every(k => tl.wt.has(k)))) return;
  const G = laneGeo(), open = tl.keys.filter(k => tl.wt.has(k)), next = tl.keys.filter(k => need.has(k));
  if (Math.abs(G.lwAt(tl.peak) - G.lw) < 0.01 && open.every((k, i) => !need.has(k) || next[i] === k) && G.sx <= Math.max(0, next.length * G.lw - (G.hi - G.lo))) return laneSet();
  laneT ||= setTimeout(laneGlide, 100);
}
function laneSet() { tl.wt = new Map([...tl.need].map(k => [k, 1])); tl.pk = tl.peak; placeLanes(laneGeo()); }
for (const el of [$("#tlcols"), $("#tllanes")]) el.addEventListener("mousemove", () => tl.moused = performance.now(), { passive: true });
function laneHeld() {  // a mouse left lying on a bar holds the columns for 10 s, not for ever
  const now = performance.now(), still = now - (tl.moused ?? -1e9);
  return (!tl.pinned && now - (tl.scrolled ?? -1e9) < 250) || now - (tl.sideways ?? -1e9) < 250 || still < 400 || (still < 10000 && !!((tl.hover && !tl.hover.chat) || $("#tllanes .lh:hover")));
}
function laneGlide() {
  laneT = 0; if (tl.day || !tl.wt) return;
  if (laneHeld()) return void (laneT = setTimeout(laneGlide, 100));
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { laneSet(); return paint(); }
  const from = new Map(tl.wt), to = new Set(tl.need), pk0 = tl.pk, pk1 = tl.peak, t0 = performance.now(); laneMove = true;
  const step = now => {
    if (tl.day || !tl.wt) return void (laneMove = false);
    const p = Math.max(0, Math.min(1, (now - t0) / 260)), f = p * p * (3 - 2 * p);
    tl.wt = new Map(); for (const k of new Set([...from.keys(), ...to])) { const a = from.get(k) || 0, v = a + ((to.has(k) ? 1 : 0) - a) * f; if (v) tl.wt.set(k, v); }
    tl.pk = pk0 + (pk1 - pk0) * f; laneMove = p < 1;
    placeLanes(laneGeo()); paint(); if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function placeLanes(G) {  // the header cards and the sideways scrollbar, after a layout or a sideways scroll
  for (const el of document.querySelectorAll("#tllabels .sh")) {
    const k = +el.dataset.k, left = G.lx(k) + 1, w = Math.max(0, G.lwk(k) - 6), cut = k ? Math.max(0, G.lo - left) : 0, rcut = k ? Math.max(0, left + w - G.hi) : 0;
    el.style.left = left + "px"; el.style.width = w + "px";
    el.style.clipPath = cut || rcut ? `inset(0 ${rcut}px 0 ${cut}px)` : ""; el.style.visibility = cut + rcut >= w - 24 ? "hidden" : "";  // a sliver of a card says nothing
  }
  const hs = $("#tlhs"); hs.hidden = !G.range;
  if (G.range) { hs.style.marginLeft = G.lo + "px"; hs.style.width = (G.hi - G.lo) + "px"; hs.firstElementChild.style.width = (G.hi - G.lo + G.range) + "px"; if (Math.abs(hs.scrollLeft - G.sx) > 1) hs.scrollLeft = G.sx; }
}
let snapT = 0;
$("#tlhs").addEventListener("scroll", () => {  // settles on whole lanes once the sideways scrolling stops
  clearTimeout(snapT); snapT = setTimeout(() => { const G = laneGeo(), x = Math.min(G.range, Math.round(G.sx / G.lw) * G.lw); if (Math.abs(x - G.sx) > 1) $("#tlhs").scrollLeft = x; }, 180);
});
$("#tlhs").addEventListener("scroll", () => { if (Math.abs(tl.sx - $("#tlhs").scrollLeft) < 1) return; tl.sx = $("#tlhs").scrollLeft; tl.sideways = performance.now(); tl.headKey = ""; placeLanes(laneGeo()); paint(); });
for (const el of [$("#tlcols"), $("#tllanes")]) el.addEventListener("wheel", e => {
  const dx = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
  if (!dx || $("#tlhs").hidden) return;
  e.preventDefault(); $("#tlhs").scrollLeft += dx;
}, { passive: false });

// ---- Layout: heights, headers, chat ----
const refY = () => innerHeight - $("#tldetail").offsetHeight - $("#tlcols").getBoundingClientRect().top;  // the bottom line, in column coordinates
function scrollToY(y) { scrollTo(0, scrollY + $("#tlcols").getBoundingClientRect().top + y - (innerHeight - $("#tldetail").offsetHeight)); }
function edgeText() {
  $("#tledge").textContent = tl.lo === null ? "" : tl.lo <= tl.first + 0.5 ? `Session started ${new Date(tl.first * 1000).toLocaleString()}` : "Scroll up for earlier";
}
function layout() {
  if (tl.lo === null) return;
  const wasPinned = tl.pinned;
  document.body.classList.toggle("tlday", tl.day);  // first: the Overview's taller lane headers count in the height buildScale fits the day into
  buildScale(); buildLanes();
  const H = Y(tl.end) + BOT, G = laneGeo();
  $("#tlcols").style.height = H + "px";
  document.querySelectorAll("#tlzoom button").forEach(b => b.setAttribute("aria-pressed", String((b.dataset.zoom === "day") === tl.day)));
  const n = tl.agents.length, ms = tl.msgs.size;
  $("#tlkick").textContent = `${tl.live ? "live" : "ended " + clock(tl.end)} · ${n} agent${n === 1 ? "" : "s"} · ${ms} message${ms === 1 ? "" : "s"} loaded · from ${new Date(tl.lo * 1000).toLocaleString()}`;
  edgeText(); if (tl.day) $("#tledge").textContent = "";
  // A header card at the top of each agent's stretch (one per agent, also when its start is not loaded).
  $("#tllabels").innerHTML = tl.agents.map(a => {
    const k = tl.lanes[a.id], sub = a.id === "lead" ? (lastData?.title || "main conversation") : a.description;
    const top = a.first == null ? -1 : Y(a.first) - HDR + 3, hide = tl.day || k == null || top < 0;
    return `<div class="sh" data-agent="${esc(a.id)}" title="${esc(nameOf(a) + (sub ? " · " + sub : "") + " · " + a.status)}" data-k="${k || 0}" style="${hide ? "display:none;" : ""}top:${top}px;height:${HDR - 7}px">
      ${agentBadge(a)}
      <span class="txt"><span class="nm">${esc(nameOf(a))}</span><span class="ds">${esc(sub || a.status)}</span></span></div>`; }).join("");
  placeLanes(G); $("#tledge").style.top = Math.max(8, tl.top - HDR - 28) + "px";
  drawChat();
  tl.headKey = "";
  if (!applyHold() && (wasPinned || tl.pinned)) scrollTo(0, document.documentElement.scrollHeight);
  sync(); paint();
}

// The chat column: the lead, the call, a helper, or one message that was clicked.
// Messages between agents stand in it as rows of their own, by time: all of them in the lead's chat and
// the call, in a helper's chat only its own. The rows that carried the same message go: the call that
// sent it, the note or brief that delivered it, and "Agent … finished" when its report is there.
const squash = s => String(s || "").replace(/<[/\\]*[A-Za-z][^<>]*>/g, "")  // tags only: a lone "<" stays, as TAG in orgchart.py
  .replace(/\s+/g, " ").trim();
function chatItems() {
  if (tl.msg) return [];
  const src = tl.src, all = src === "lead" || src === "call", me = all ? "lead" : src;
  const msgs = [...tl.msgs.values()].filter(m => all || m.from === src || m.to === src);
  const heads = msgs.filter(m => m.to === me).map(m => m.head ??= squash(m.text).slice(0, 120)).filter(Boolean);
  const reports = msgs.filter(m => m.kind === "report"), told = new Map(), rows = [];
  const carried = it => { it.flat ??= squash(it.detail || it.text); return heads.some(h => it.flat.includes(h)); };
  for (const it of tl.conv[src] || []) {
    if (it.kind === "tools") {
      const calls = it.calls.filter(c => !tl.msgs.has(c.id));
      if (calls.length === it.calls.length) rows.push(it);
      else if (calls.length) rows.push({ ...it, calls, failed: calls.filter(c => c.error).length, running: calls.filter(c => c.result === null).length, helpers: calls.filter(c => c.helper).length });
      continue;
    }
    if (it.kind === "note") {
      const fin = /^Agent "(.*)" (finished|completed)$/.exec(it.text), since = fin ? told.get(fin[1]) ?? -Infinity : 0;
      if (fin) told.set(fin[1], it.t);
      // Its report since the last time it finished: an agent woken again may finish without a new one.
      if (fin ? reports.some(m => m.t > since && m.t <= it.t + 1 && tl.by[m.from]?.description === fin[1]) : it.text === "Report from a helper" && carried(it)) continue;
    } else if (it.kind === "user" && !all && carried(it)) continue;
    rows.push(it);
  }
  return msgs.map(m => ({ kind: "agentmsg", t: m.t, m })).concat(rows).sort((a, b) => a.t - b.t);
}
function drawChat() {
  const src = tl.src, h = tl.by[src], box = $("#tlchatin"), chat = $("#tlchat");
  saySync();  // the text box under it: shown with the lead's chat only (say.js); first, it takes some of the chat's height
  $("#tlctitle").textContent = tl.msg ? `${nameOf(tl.by[tl.msg.from] || { id: tl.msg.from, type: "?" })} → ${nameOf(tl.by[tl.msg.to] || { id: tl.msg.to, type: "?" })}` : src === "lead" ? "Lead" : src === "call" ? "Voice call" : (h?.description || src);
  $("#tlcsub").textContent = tl.msg ? `${tl.msg.kind === "start" ? "started the helper" : tl.msg.kind === "report" ? "final report" : "message"} · ${new Date(tl.msg.t * 1000).toLocaleString()}`
    : src === "lead" ? "main conversation" : src === "call" ? (lastData?.call?.open ? "open now · what was said aloud" : "what was said aloud") : `${short(h?.type || "")} · ${h?.status || ""}`;
  const ins = $("#tlprompt"), role = tl.msg || src === "call" ? "" : src === "lead" ? "lead" : h?.type || "";
  ins.hidden = !role; ins.dataset.prompt = role; ins.title = role ? `Instructions: what the ${short(role)} role is told` : "";
  if (!tl.msg && src === (lastData?.call?.open ? "call" : "lead")) auto = true;  // already where Back leads: follow again, no button
  const back = $("#tlback"); back.hidden = auto && !tl.msg; back.textContent = lastData?.call?.open ? "Back to the call" : "Back to the lead";
  if (tl.msg) { box.style.paddingTop = "0"; box.innerHTML = `<div class="msg md" style="padding-top:8px">${md(tl.msg.text)}</div>`; tl.cmap = []; tl.cels = []; return; }
  if (tl.day) return dayStory(box);
  box.style.height = "";
  const items = tl.items = chatItems();  // kept: the rows are measured against what was drawn
  box.style.paddingTop = Math.max(0, chat.clientHeight - 40) + "px";  // so the first message can stand at the bottom line
  // The keyboard focus stays on what it was on: the same place in the same row.
  const fel = box.contains(document.activeElement) ? document.activeElement : null, frow = fel?.closest(".ci"), can = "a, button, summary";
  const fkey = frow && tl.cels?.find(c => c.el === frow)?.key, fn = frow ? [...frow.querySelectorAll(can)].indexOf(fel) : -1;
  box.innerHTML = (items.length ? "" : `<p class="muted">Nothing said here in the loaded time.</p>`) + chatHtml(items, src, (h, i) => `<div class="ci" data-i="${i}">${h}</div>`);
  const held = tl.cels?.[tl.chatHover];  // the row under the mouse stays the hovered one through a live redraw
  measureChat(items);
  if (fkey && fn >= 0) tl.cels.find(c => c.key === fkey)?.el.querySelectorAll(can)[fn]?.focus({ preventScroll: true });
  const i = held ? tl.cels.findIndex(c => c.t === held.t && c.kind === held.kind && c.msg === held.msg) : -1; tl.chatHover = i < 0 ? null : i;
}
// Where each chat row stands, and the map from bar positions to chat positions. Again after any
// change of the rows' heights (a <details> opened, an image or font loaded): see chatReflowed().
function measureChat(items = tl.items || []) {
  const box = $("#tlchatin");
  // Messages under 2 px apart on the bars (voice lines a second apart) count as one stop: the chat
  // shows them together instead of jumping a whole message for a pixel of bar movement.
  const S = sides(tl.src);
  let P = -Infinity, prev = -Infinity; tl.cmap = []; tl.cels = [];
  tl.cur = -1;  // the highlight is placed anew: the same row may stand elsewhere now
  for (const el of box.querySelectorAll(".ci")) {
    const it = items[+el.dataset.i]; if (!it) continue;
    const B = el.offsetTop + el.offsetHeight, last = tl.cmap[tl.cmap.length - 1];
    tl.cels.push({ el, top: el.offsetTop, h: el.offsetHeight, t: it.t, kind: { you: "user", claude: "assistant" }[speaker(it)] || "note", msg: it.kind === "agentmsg" ? it.m.id : null, ink: it.kind === "agentmsg" ? agentInk(it.m.from) : S[speaker(it)]?.ink || "var(--muted)", key: it.m ? "m:" + it.m.id : it.key || `${it.kind}|${it.t}|${(it.text || "").slice(0, 60)}` });
    prev = P; P = Math.max(P, Y(it.t));
    if (last && P - prev < 2) last.B = B; else tl.cmap.push({ P, B });
  }
}
// What the person said: typed, or aloud on a call. Rows Claude Code writes in the person's place
// after a compaction (the summary, its notice about others' content) are not the person's words.
const NOT_SAID = /^\s*(<artifact-content-authored-by-others|<system-reminder|This session is being continued from a previous conversation|Base directory for this skill|\[Request interrupted by user)/;
const personSaid = it => (it.kind === "user" && !NOT_SAID.test(it.text || "")) || (it.kind === "voice" && /^user/i.test(it.who));
// Bar position p (column coordinates of the bottom line) -> chat position C (content y at the chat's bottom).
// Between two messages the chat stands still, and moves 1:1 with the bars only over the last stretch
// that it needs to bring the next message in; where messages come faster than that, it moves faster.
function cAt(p) {
  const m = tl.cmap; if (!m.length) return 0;
  if (p <= m[0].P) return m[0].B - (m[0].P - p);
  for (let i = 0; i < m.length - 1; i++) {
    const a = m[i], b = m[i + 1]; if (p > b.P) continue;
    const need = b.B - a.B, D = b.P - a.P;
    return D >= need ? a.B + Math.max(0, p - (b.P - need)) : a.B + (p - a.P) * need / Math.max(1e-6, D);
  }
  return m[m.length - 1].B;
}
function pAt(C) {
  const m = tl.cmap; if (!m.length) return null;
  if (C <= m[0].B) return m[0].P - (m[0].B - C);
  for (let i = 0; i < m.length - 1; i++) {
    const a = m[i], b = m[i + 1]; if (C > b.B) continue;
    const need = b.B - a.B, D = b.P - a.P;
    return D >= need ? b.P - need + (C - a.B) : a.P + (C - a.B) * D / Math.max(1e-6, need);
  }
  return null;  // past the last message: the bars are free
}
// Opening or closing something in the chat, or scrolling it, holds a row: it stays where it is on
// screen, whatever is redrawn or grows below it, and the bars go to the moment at the chat's bottom.
// It has to be held, not computed back from the bars: where messages come fast, one pixel of bars is
// many of chat. Let go when the bars are scrolled; at the bottom of the chat the page is pinned again.
const chatPad = px => { $("#tlchatin").style.paddingBottom = px > 0 ? px + "px" : ""; };
const chatEnd = () => $("#tlchatin").offsetHeight - (parseFloat($("#tlchatin").style.paddingBottom) || 0);  // where the rows end
function holdRow(c, click) { if (c) { tl.hold = { key: c.key, top: c.top - $("#tlchat").scrollTop, y: scrollY, click }; tl.pinned = false; } }
function dropHold() { tl.hold = null; chatPad(0); }
function applyHold() {
  if (!tl.hold && tl.pinned) keepLine();
  const h = tl.hold; if (!h) return false;
  const c = tl.msg || tl.day ? null : tl.cels.find(c => c.key === h.key), chat = $("#tlchat"); if (!c) { dropHold(); return false; }
  const want = Math.max(0, c.top - h.top), short = want + chat.clientHeight - chatEnd();
  if (Math.abs(short) <= 1 || (h.end && short < 0) || (short > 0 && !h.click)) { dropHold(); tl.pinned = true; return false; }  // at the bottom (again)
  // Closed so much that the rows end above the chat's bottom: just enough room below to hold the clicked
  // row, until new rows have filled it or the person scrolls or clicks elsewhere (roomBelow).
  h.end = short > 0; chatPad(short); chat.scrollTop = want; tl.chatSet = chat.scrollTop;
  barsToChat();
  return true;
}
const roomBelow = () => !tl.day && !tl.msg && !!tl.hold?.end;
function barsToChat() {  // the bars to the moment at the chat's bottom
  const chat = $("#tlchat"), p = pAt(chat.scrollTop + chat.clientHeight);
  p == null ? scrollTo(0, document.documentElement.scrollHeight) : scrollToY(p);
  if (tl.hold) tl.hold.y = scrollY; tl.pinned = false;
}
function pinChat() { dropHold(); tl.keep = null; tl.pinned = true; scrollTo(0, document.documentElement.scrollHeight); sync(); paint(); }
// Before the row changes: a click (or Enter) on anything that opens in the chat.
function holdClicked(el) {
  const c = (tl.cels || []).find(c => c.el === el.closest("#tlchat .ci")), k = el.dataset.toggle, d = el.parentElement;
  holdRow(c, true);
  tl.keep = c && !(k ? opened.has(k) : d.open) ? { key: c.key, sel: k ? `[data-toggle="${CSS.escape(k)}"]` : `details[data-open="${CSS.escape(d.dataset.open || "")}"] > summary`, fresh: d.dataset.open } : null;
}
// What was opened last (tl.keep), as it stands now: its clicked line's top and its own bottom edge,
// from the top of what the chat shows. Looked up each time, as a redraw makes new elements.
function openedAt() {
  const k = tl.keep, el = k && tl.cels.find(c => c.key === k.key)?.el.querySelector(k.sel); if (!el) return null;
  const y = $("#tlchat").getBoundingClientRect().top;
  return { line: el.getBoundingClientRect().top - y, bottom: el.parentElement.getBoundingClientRect().bottom - y };
}
// Opened past the chat's bottom edge: the chat moves down until its end shows, with 12 px of room,
// but no further than the clicked line at the top or the end of the chat. What moves is the place where
// the row is held, and the way left is measured in every frame, so a live redraw in between can't make it jump.
function revealOpened() {
  const h = tl.hold, user = tl.chatUser, chat = $("#tlchat"), t0 = performance.now(), ms = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 150;
  let done = 0;
  const step = () => {
    if (!h || tl.hold !== h || tl.chatUser !== user) return;  // let go, or the person scrolls or clicks
    const o = openedAt(); if (!o) return;
    const left = Math.min(o.bottom + 12 - chat.clientHeight, o.line, chatEnd() - chat.scrollTop - chat.clientHeight);
    if (left < 0.5) return;
    const x = ms ? Math.min(1, (performance.now() - t0) / ms) : 1, e = 1 - (1 - x) ** 3;
    h.top -= x === 1 ? left : left * (e - done) / (1 - done); done = e;
    if (!applyHold()) scrollTo(0, document.documentElement.scrollHeight);  // at the end of the chat: it follows again
    sync(); paint();
    if (x < 1) requestAnimationFrame(step);
  };
  step();
}
// Following new messages stops where it would push the line opened last out at the top; it is held there.
function keepLine() {
  const o = !tl.msg && !tl.day && openedAt(), chat = $("#tlchat"); if (!o) return;
  const over = chatEnd() - chat.clientHeight - chat.scrollTop - o.line;  // how far above the top it would go
  if (over > 1) { holdRow(tl.cels.find(c => c.key === tl.keep.key)); tl.hold.top -= o.line; }
}
document.addEventListener("click", e => { const s = e.target.closest("#tlchat summary"); if (s) holdClicked(s); }, true);
// Down, with the bars already at the end but the chat held above its own: to the bottom of both.
const atPageEnd = () => innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
// Room below a closed row goes with the first scroll of the chat, any way it is scrolled: there is
// often nothing left to scroll down, so no scroll event would come.
const innerScroll = (el, dy) => { for (; el && el.id !== "tlchat"; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY) && (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0)) return true; return false; };
addEventListener("wheel", e => {
  if (!tl.hold || !e.deltaY || e.shiftKey || e.ctrlKey) return;
  if (e.target.closest?.("#tlchat")) { if (roomBelow() && !innerScroll(e.target, e.deltaY)) pinChat(); }
  else if (e.deltaY > 0 && !e.target.closest?.(".open") && atPageEnd()) pinChat();
}, { passive: true });
addEventListener("keydown", e => {
  if (!tl.hold || e.altKey || e.metaKey) return;
  const inChat = !!e.target.closest?.("#tlchat"), down = ["End", "PageDown", "ArrowDown"].includes(e.key) || (e.key === " " && !e.shiftKey && !e.target.closest?.("button, summary, a"));
  if (inChat ? e.key === "End" || (roomBelow() && (down || ["Home", "PageUp", "ArrowUp"].includes(e.key))) : e.target === document.body && down && (e.key === "End" || atPageEnd())) pinChat();
});
// (The click on a tool row has redrawn the chat by now: its target is no longer in the page, its path still is.)
document.addEventListener("click", e => { if (roomBelow() && !(e.composedPath().includes($("#tlchat")) && e.target.closest("summary, [data-toggle]"))) pinChat(); }, true);
// New messages below what the chat shows, while it does not follow: a button that goes to the newest.
// Counted are words (the person's and the lead's; in a helper's chat the helper's own), not the lines
// for messages between agents, which come in all the time. Per chat, tl.seen has the rows that were
// there at first or have been above the chat's bottom edge.
function newBelow() {
  const b = $("#tlnew button"); let n = 0;
  if (!tl.day && !tl.msg && tl.cels?.length) {
    const chat = $("#tlchat"), end = chat.scrollTop + chat.clientHeight, first = !tl.seen[tl.src], seen = tl.seen[tl.src] ||= new Set(), helper = tl.src !== "lead" && tl.src !== "call";
    for (const c of tl.cels) {
      if (first || tl.pinned || c.top + Math.min(c.h, 40) <= end + 2) seen.add(c.key);
      else if (!seen.has(c.key) && (c.kind === "assistant" || (c.kind === "user" && !helper))) n++;
    }
  }
  if (b.hidden !== !n) b.hidden = !n;
  const text = `${n} new message${n === 1 ? "" : "s"} ↓`; if (n && b.textContent !== text) b.textContent = text;
}
$("#tlnew button").onclick = () => pinChat();
// The chat's rows changed height without a redraw: measure them again, keep a held row in place (else
// a pinned page pinned, else the bars their moment and the chat follows) and repaint the links.
// Called from the ResizeObserver (after layout, before the frame is drawn) and from a details toggle.
function chatReflowed() {
  if (tl.lo === null || tl.msg || tl.day) return;
  measureChat();
  if (!applyHold() && tl.pinned) scrollTo(0, document.documentElement.scrollHeight);
  sync(); paint();
}
new ResizeObserver(chatReflowed).observe($("#tlchatin"));
function sync() {
  if (tl.msg || !tl.cmap.length || tl.hold) return;
  const chat = $("#tlchat"), want = Math.max(0, cAt(refY()) - chat.clientHeight);
  if (Math.abs(chat.scrollTop - want) >= 0.5) chat.scrollTop = want;
  tl.chatSet = chat.scrollTop;
}
$("#tlchat").addEventListener("scroll", () => {  // the person scrolls the chat: the bars follow
  const chat = $("#tlchat");
  // Only the person's own scrolling of the chat moves the bars, not a chat that reflowed (resize, new rows).
  if (tl.msg || Math.abs(chat.scrollTop - tl.chatSet) < 1.5) return;
  if (performance.now() - (tl.chatUser || 0) > 1200) return sync();
  const short = chat.scrollTop + chat.clientHeight - chatEnd();
  if (short >= -1.5) return pinChat();  // at the end of the rows, or in the room left below a closed one
  chatPad(0); tl.keep = null; tl.chatSet = chat.scrollTop;
  holdRow(tl.cels.find(c => c.top + c.h > chat.scrollTop));
  barsToChat();
});
for (const ev of ["wheel", "pointerdown", "touchmove", "keydown"]) $("#tlchat").addEventListener(ev, () => tl.chatUser = performance.now(), { passive: true });
let raf = 0;
addEventListener("scroll", () => {
  tl.scrolled = performance.now();
  if (tl.hold && Math.abs(scrollY - tl.hold.y) >= 1.5) dropHold();  // the bars were scrolled: the chat follows them again
  tl.pinned = !tl.hold && innerHeight + scrollY >= document.documentElement.scrollHeight - 40;
  if (!tl.pinned && !tl.hold) tl.keep = null;
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(); paint(); if ($("#tlcols").getBoundingClientRect().top > -900) loadEarlier(); });
}, { passive: true });
// A resize keeps the time at the bottom line (paint remembers it while the window size is unchanged).
addEventListener("resize", () => {
  if (tl.lo === null) return;
  const t = tl.tRef, pinned = tl.pinned; tl.ih = -1;
  layout(); if (!pinned && !tl.hold && t != null) scrollToY(Y(t));
  tl.ih = innerHeight; tl.iw = innerWidth; paint();
});

// ---- Painting: only what is in view, on a canvas that stays put while the page scrolls ----
function paint() {
  if (tl.lo === null) return;
  if (tl.resg && tl.netKey !== netKey()) resLines();  // a new maximum: the past is held against it too
  viewLanes();
  const cols = $("#tlcols"), cv = $("#tlcanvas"), G = laneGeo(), dpr = Math.min(devicePixelRatio || 1, 2);
  const top = parseFloat(getComputedStyle(cv.parentElement).top) || 0, Hv = Math.max(50, innerHeight - top - $("#tldetail").offsetHeight);
  const CW = G.W + GAP;  // reaches across the gap to the chat, for the lines from the messages
  if (cv.width !== Math.round(CW * dpr) || cv.height !== Math.round(Hv * dpr)) { cv.width = Math.round(CW * dpr); cv.height = Math.round(Hv * dpr); cv.style.width = CW + "px"; cv.style.height = Hv + "px"; }
  const off = cv.getBoundingClientRect().top - cols.getBoundingClientRect().top;  // column y at the canvas top
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, GAP * dpr, -off * dpr); g.clearRect(-GAP, off, CW, Hv);
  const vis = (a, b) => b >= off - 2 && a <= off + Hv + 2;
  const col = {}; KINDS.forEach(([k]) => col[k] = cssVar("--k-" + k));
  const track = cssVar("--track"), line = cssVar("--line"), muted = cssVar("--muted"), ink = cssVar("--ink"), you = cssVar("--you"), bg = getComputedStyle(document.body).backgroundColor;
  const tTop = tAt(off), tBot = tAt(off + Hv);
  if (tl.day) paintHeat(g, G, vis);
  // Clock in the gutter: about one label per 70 px.
  const S = tl.S, step = 60 * (tl.day ? [5, 10, 15, 30, 60, 120, 180, 360].find(m => m * 60 * S >= 22) || 720 : [1, 2, 5, 10, 15, 30, 60, 120].find(m => m * 60 * S >= 70) || 240);
  g.font = "11px ui-monospace, Menlo, monospace"; g.textAlign = "left"; g.textBaseline = "middle";
  const tz = new Date().getTimezoneOffset() * 60;  // ticks on the local clock (whole hours)
  for (let t = Math.ceil((Math.max(tTop, tl.day ? tl.d0 : tl.lo) - tz) / step) * step + tz; t <= tBot; t += step) {
    if (tl.folds.some(([a, b]) => t > a - 8 / S && t < b + 8 / S)) continue;  // not inside a fold, nor cut by its edge
    const y = Math.round(Y(t)) + 0.5;
    g.fillStyle = muted; g.fillText(clock(t), G.lanesR + (tl.day ? 13 : 6), y);
    g.strokeStyle = line; g.globalAlpha = 0.5; g.lineWidth = 1; g.beginPath(); g.moveTo(G.x0, y); g.lineTo(G.lanesR + 2, y); g.stroke(); g.globalAlpha = 1;
  }
  // Folded empty stretches.
  g.textAlign = "center";
  for (const [a, b] of tl.folds) {
    const y0 = Y(a), y1 = Y(b); if (!vis(y0, y1)) continue;
    g.fillStyle = bg; g.fillRect(-GAP, y0, G.W + GAP, y1 - y0);
    g.strokeStyle = line; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(-GAP, y0 + 0.5); g.lineTo(G.W, y0 + 0.5); g.moveTo(-GAP, y1 - 0.5); g.lineTo(G.W, y1 - 0.5); g.stroke(); g.setLineDash([]);
    g.fillStyle = muted; g.font = tl.day ? "10.5px system-ui, sans-serif" : "11.5px system-ui, sans-serif"; g.fillText(`· ${durWords(b - a + 60)} ${tl.day ? "quiet" : "nothing happening"} ·`, G.x0 + (G.lanesR - G.x0) / 2, (y0 + y1) / 2);
  }
  g.font = "11px ui-monospace, Menlo, monospace"; g.textAlign = "left";
  paintRes(g, G, off, Hv);
  // What the person said: a line across all columns at that moment.
  // Typed: solid. Said aloud on a call: fainter and dotted, since a call has many short lines.
  g.strokeStyle = you; g.lineWidth = 1;
  // Overview: a tick in the gap left of the lead and a faint line, so dense hours do not hide the
  // bars; the line of the marker under the mouse is drawn full.
  const said = tl.day ? (tl.dayEvents || []).filter(e => e.kind === "you" || e.kind === "call").map(e => ({ t: e.t, kind: e.kind === "you" ? "user" : "voice", who: "user" })) : tl.conv.lead || [];
  for (const it of said) {
    if (!personSaid(it)) continue; const typed = it.kind === "user", dh = tl.day && tl.dayHoverT === it.t ? it : null;
    const y = Math.round(Y(it.t)) + 0.5; if (!vis(y, y)) continue;
    if (tl.day) {
      g.globalAlpha = typed ? 0.9 : 0.5; g.setLineDash([]); g.beginPath(); g.moveTo(-GAP + 2, y); g.lineTo(G.x0 - 1, y); g.stroke();
      g.globalAlpha = it === dh ? 0.9 : typed ? 0.14 : 0.07; g.lineWidth = it === dh ? 1.5 : 1;
    } else { g.globalAlpha = typed ? 0.75 : 0.35; g.setLineDash(typed ? [] : [2, 3]); }
    g.beginPath(); g.moveTo(G.x0, y); g.lineTo(G.lanesR, y); g.stroke(); g.lineWidth = 1;
  }
  g.globalAlpha = 1; g.setLineDash([]);
  // Messages between agents: arrows from the sender's bar to the receiver's, behind the bars.
  const hm = tl.hover?.type === "msg" ? tl.hover.id : null, bx = G.bx, bw = G.bwk;
  tl.geo = [];
  for (const m of tl.msgs.values()) {
    const a = tl.lanes[m.from], b = tl.lanes[m.to]; if (a == null || b == null || a === b) continue;
    if (tl.day && !((m.kind === "start" || m.kind === "report") && (m.from === "lead" || m.to === "lead"))) continue;  // Overview: briefs and reports only
    const y = Math.round(Y(m.t)) + 0.5, right = b > a; if (!vis(y, y)) continue;
    const cx = (k, x) => k ? Math.max(G.lo, Math.min(G.hi - 2, x)) : x;  // a lane scrolled out of view: to the edge
    const x1 = cx(a, bx(a) + (right ? bw(a) : 0)), x2 = cx(b, bx(b) + (right ? 0 : bw(b))); if (Math.abs(x2 - x1) < 12) continue;
    tl.geo.push({ m, y, x1, x2, right, color: agentPx(m.from) });
  }
  // Overview: arrows faint, thin and headless; those of the hovered lane or arrow at full strength.
  const ha = tl.day ? (tl.hover?.agent || tl.storyAgent || null) : null, hot = t => t.m.id === hm || (ha && (t.m.from === ha || t.m.to === ha));
  const alpha = t => tl.day ? (hot(t) ? 1 : hm || ha ? 0.12 : 0.35) : hm && t.m.id !== hm ? 0.15 : 1, AH = tl.day ? 5 : 8;
  for (const t of tl.geo) { g.globalAlpha = alpha(t); g.strokeStyle = t.color; g.lineWidth = t.m.id === hm ? 3 : tl.day ? (hot(t) ? 1.5 : 1) : 2; g.beginPath(); g.moveTo(t.x1, t.y); g.lineTo(t.x2 + (tl.day && !hot(t) ? 0 : t.right ? -AH : AH), t.y); g.stroke(); }
  g.globalAlpha = 1;
  // The bars (what each stretch was shows on hover, in the bar below).
  if (tl.day) paintStretches(g, G, off, Hv, vis, col, bx);
  for (const a of tl.day ? [] : tl.agents) {
    const k = tl.lanes[a.id]; if (k == null) continue;
    const y0 = Y(Math.max(a.first, tl.lo)), y1 = Y(endOf(a)); if (!vis(y0, y1)) continue;
    const x = bx(k), BW = bw(k);
    if (k && (x + G.lw < G.lo || x > G.hi)) continue;
    g.save(); if (k) { g.beginPath(); g.rect(G.lo, off, G.hi - G.lo, Hv); g.clip(); }
    if (tl.day) {  // Overview: the lifetime as a hairline, idle as nothing; only the work shows
      g.fillStyle = line; g.fillRect(x + Math.floor(BW / 2), y0, 1, Math.max(1, y1 - y0)); g.save(); g.beginPath(); g.rect(x, y0 - 1, BW, y1 - y0 + 2); g.clip();
    } else { g.save(); g.beginPath(); g.roundRect(x, y0, BW, Math.max(2, y1 - y0), 4); g.fillStyle = track; g.fill(); g.clip(); }
    for (const s of a.segs || []) { if (tl.day && s[2] === "idle") continue; const s0 = Y(s[0]), s1 = Y(s[1]); if (!vis(s0, s1)) continue; const h = s1 - s0; g.fillStyle = col[s[2]] || col.run; g.fillRect(x, s0, BW, h > 3 ? h - 1 : Math.max(h, 0.6)); }
    g.restore();
    g.restore();
  }
  if (tl.hover?.type === "seg") {
    const a = tl.by[tl.hover.agent], s = a?.segs[tl.hover.index], k = tl.lanes[tl.hover.agent];
    if (s) { g.strokeStyle = ink; g.lineWidth = 2; const s0 = Y(s[0]); g.strokeRect(bx(k) + 1, s0 + 1, bw(k) - 2, Math.max(2, Y(s[1]) - s0 - 2)); }
  }
  // Arrow ends: a dot at the sender, a small arrowhead at the receiver.
  for (const t of tl.geo) {
    if (tl.day && !hot(t)) continue;
    g.globalAlpha = alpha(t); g.fillStyle = t.color;
    g.beginPath(); g.arc(t.x1, t.y, tl.day ? 2 : 4, 0, Math.PI * 2); g.lineWidth = tl.day ? 0.5 : 1.5; g.strokeStyle = bg; g.stroke(); g.fill();
    const d = t.right ? 1 : -1, w = AH * 0.45; g.beginPath(); g.moveTo(t.x2, t.y); g.lineTo(t.x2 - d * (AH + 2), t.y - w); g.lineTo(t.x2 - d * (AH + 2), t.y + w); g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  // An agent's row under the pointer in a resource strip's popup: its column stays, the others dim.
  const hb = tl.hover?.type === "res" && tl.lanes[tl.hover.agent] != null ? tl.by[tl.hover.agent] : null;
  if (hb) {
    const k = tl.lanes[hb.id], xa = k ? Math.max(G.lo, Math.min(G.lx(k), bx(k) - 2)) : G.x0, xb = k ? Math.min(G.hi, Math.max(G.lx(k) + G.lwk(k), bx(k) + bw(k) + 2)) : G.split, ya = Y(Math.max(hb.first, tl.lo)) - 4, yb = Y(endOf(hb)) + 4;
    g.globalAlpha = 0.45; g.fillStyle = bg; g.beginPath(); g.rect(G.x0, off, G.lanesR - G.x0, Hv); if (xb > xa) g.rect(xa, ya, xb - xa, yb - ya); g.fill("evenodd"); g.globalAlpha = 1;
  }
  chatLinks(g, G, off, bx(0));
  laneHeads(G, off, Hv);
  for (const el of document.querySelectorAll("#tllabels .sh, #tllanes .lh")) el.classList.toggle("dim", !!hb && el.dataset.agent !== hb.id);
  for (const el of document.querySelectorAll("#tllanes .lh")) { const on = !tl.msg && !tl.day && el.dataset.agent === tl.src; el.classList.toggle("sel", on); el.setAttribute("aria-pressed", on); }  // whose chat is shown
  if (tl.ih === innerHeight && tl.iw === innerWidth) tl.tRef = tAt(refY()); else if (tl.ih === undefined) { tl.ih = innerHeight; tl.iw = innerWidth; tl.tRef = tAt(refY()); }
  newBelow(); detail();
}
// Which chat message belongs where: a short line from each message in view to its moment on the
// lead's column. What the person said points into the lead; what the lead (or Claude on a call) said
// comes out of it; tool runs and notes have a plain line. The message at the bottom line (or the
// hovered one) is highlighted and its line drawn strong; the others faint. Off screen, nothing.
function chatLinks(g, G, off, leadL) {
  const chat = $("#tlchat"), cels = tl.cels || [];
  if (tl.msg || !cels.length) return;
  const cr = chat.getBoundingClientRect(), ct = $("#tlcols").getBoundingClientRect().top, st = chat.scrollTop, vh = chat.clientHeight;
  let lo = 0, hi = cels.length;  // first one whose bottom is below the chat's top
  while (lo < hi) { const m = (lo + hi) >> 1; if (cels[m].top + cels[m].h <= st) lo = m + 1; else hi = m; }
  const vis = []; for (let i = lo; i < cels.length && cels[i].top < st + vh; i++) vis.push(i);
  let cur = tl.chatHover != null && vis.includes(tl.chatHover) ? tl.chatHover : -1;
  if (cur < 0) for (const i of vis) if (cels[i].top + cels[i].h <= st + vh + 2) cur = i;
  if (cur !== tl.cur) {
    let hl = $("#tlcur"); if (!hl) { hl = document.createElement("div"); hl.id = "tlcur"; $("#tlchatin").prepend(hl); }
    const c = cels[cur]; hl.style.display = c ? "block" : "none";
    if (c) { hl.style.transform = `translateY(${c.top}px)`; hl.style.height = c.h + "px"; hl.style.setProperty("--hk", c.ink); }
    tl.cur = cur;
  }
  const xl = -GAP, mid = (xl + leadL) / 2;
  const head = (x, y, d, sz) => { g.beginPath(); g.moveTo(x, y); g.lineTo(x - d * sz, y - sz * 0.45); g.lineTo(x - d * sz, y + sz * 0.45); g.closePath(); g.fill(); };
  for (const i of vis) {
    const c = cels[i], on = i === cur; if (c.msg && !on) continue;  // between agents: its arrow is on the bars; a line only when hovered or at the bottom
    const yc = Math.max(cr.top + 2, Math.min(cr.bottom - 4, cr.top + c.top - st + Math.min(14, c.h / 2))) - ct, yb = Math.round(Y(c.t)) + 0.5;
    if (!on && (yb < off || yb > off + (cr.bottom - cr.top))) continue;
    const dir = c.kind === "user" ? 1 : c.kind === "assistant" ? -1 : 0;
    g.strokeStyle = g.fillStyle = inkPx(c.ink);
    g.globalAlpha = on ? 0.95 : 0.3; g.lineWidth = on ? 2 : 1;
    g.beginPath(); g.moveTo(xl, yc); g.bezierCurveTo(mid, yc, mid, yb, leadL - (dir > 0 ? 6 : 0), yb); g.stroke();
    const sz = on ? 9 : 6;
    if (dir > 0) head(leadL, yb, 1, sz);  // into the lead
    else if (dir < 0) { head(xl, yc, -1, sz); g.beginPath(); g.arc(leadL, yb, on ? 3.5 : 2.5, 0, Math.PI * 2); g.fill(); }  // out of the lead
  }
  g.globalAlpha = 1;
}
// A row under the mouse: its line drawn strong; a message between agents also lights its arrow.
function chatHover(i) {
  const id = tl.cels?.[i]?.msg || null, was = tl.hover?.chat ? tl.hover.id : null;
  if (i === tl.chatHover && id === was) return;
  tl.chatHover = i; if (id !== was) tl.hover = id ? { type: "msg", id, chat: true } : null; paint();
}
// The gap between two cards belongs to none: the last card stays until another is entered or the mouse leaves.
$("#tlchat").addEventListener("mouseover", e => { const el = e.target.closest(".ci"); if (!el) return; const i = (tl.cels || []).findIndex(c => c.el === el); chatHover(i < 0 ? null : i); });
$("#tlchat").addEventListener("mouseleave", () => chatHover(null));
// Sticky lane headers: who holds each lane at the bottom line (else the latest one above it in view).
const TEXTW = new Map();
function textFits(s, px, w) {  // s at px pixels, with 2 px of air on each side
  const key = px + "|" + s;
  if (!TEXTW.has(key)) { const c = document.createElement("canvas").getContext("2d"); c.font = `${px}px ${getComputedStyle(document.body).fontFamily}`; TEXTW.set(key, c.measureText(s).width); }
  return TEXTW.get(key) + 4 <= w;
}
// Over a role's block of columns: its name, how many work now if more than one, and a thin line. The
// name stays in the part of the block that is in view, and only where all of it fits.
function blockHeads(G) {
  let out = "";
  for (let k = 0, e; k < tl.nl; k = e) {
    for (e = k + 1; e < tl.nl && tl.roles[e] === tl.roles[k];) e++;
    const l = k ? Math.max(G.lo, G.lx(k)) : G.x0, r = k ? Math.min(G.hi, G.lx(e - 1) + G.lwk(e - 1)) : G.split, w = r - l - 4; if (w < 8) continue;
    const role = tl.roles[k], n = tl.agents.filter(a => a.status === "working" && a.id !== "lead" && short(a.type || "?") === role).length;
    const name = role.replace(/-/g, " ").replace(/^./, c => c.toUpperCase()), num = n > 1 ? ` <b>${n}</b>` : "", text = textFits(name + (n > 1 ? "  " + n : ""), 10, w + 4) ? esc(name) + num : textFits(name, 10, w + 4) ? esc(name) : "";
    out += `<div class="lb" style="left:${l + 2}px;width:${w}px" title="${esc(name + (k ? ` · ${n} working now` : ""))}">${text}</div>`;
  }
  return out;
}
function laneHeads(G, off, Hv) {
  const tRef = tAt(off + Hv), tTop = tAt(off), who = [];
  for (const a of tl.agents) {
    const k = tl.lanes[a.id]; if (k == null) continue;
    const s = a.first, e = endOf(a), cur = who[k];
    const score = s <= tRef && e >= tRef ? 2 : e >= tTop && s <= tRef ? 1 : 0;
    if (score && (!cur || score > cur.score || (score === cur.score && s > cur.a.first))) who[k] = { a, score };
  }
  const key = tl.keys.map((_, k) => G.lx(k)).join() + tl.agents.filter(a => a.status === "working").map(a => a.type).join() + "|" + G.lw + "|" + G.sx + "|" + G.range + "|" + G.W + "|" + G.strips.map(st => st.g.label + st.w + st.cols.map(c => c.c.name + c.c.ab)).join() + "|" + who.map(w => w ? w.a.id + w.score + w.a.status : "-").join(",");
  if (key === tl.headKey) return; tl.headKey = key;
  $("#tllanes").innerHTML = `<span class="gut" style="left:${G.lanesR + 6}px">time</span>` +
    G.strips.map(st => `<div class="rh" style="left:${G.rx + st.x}px;width:${st.w}px" title="${esc(`${st.g.label}: ${resOf[st.g.k] || `how much of the ${st.g.k ? "machine" : "limit"} is in use`}. ${st.g.cols.map(c => (c.ab ? c.ab + " = " : "") + c.name).join(", ")}. Hover the strip for the values.`)}"><b>${esc(st.g.short || st.g.label)}</b><span class="ab">${st.cols.map(c => `<span style="width:${c.w}px">${esc(c.c.ab)}</span>`).join("")}</span></div>`).join("") + blockHeads(G) + Array.from({ length: tl.nl }, (_, k) => {
    const x = G.lx(k), lw = G.lwk(k), cut = k ? Math.max(0, G.lo - x) : 0, rcut = k ? Math.max(0, x + lw - G.hi) : 0; if (cut + rcut >= Math.min(24, G.lw - 4) || lw < G.lw / 2) return "";
    const clip = cut || rcut ? `;clip-path:inset(0 ${rcut}px 0 ${cut}px)` : "";
    const w = who[k]; if (!w) return "";  // nobody in this lane here
    const a = w.a, ink = agentInk(a.id), sub = a.id === "lead" ? (lastData?.title || "main conversation") : a.description;
    const T = tl.day ? dayTotals(a, G.lw - cut - rcut) : { html: "", tip: "" };
    return `<div class="lh ${a.status}${G.lw < 30 ? " sm" : ""}${a.id === "lead" ? " lead" : ""}" data-agent="${esc(a.id)}" role="button" tabindex="0" title="${esc(nameOf(a) + (sub ? " · " + sub : "") + " · " + a.status + (T.tip ? "\n" + T.tip : "") + (useOf(a.id) ? "\n" + useTip(a.id) : "") + "\nClick to read its conversation.")}" style="left:${x}px;width:${lw}px;--agent:${ink}${clip}">
      ${agentBadge(a)}${tl.day ? `<span class="cap"></span>${T.html}` : ""}</div>`; }).join("") + (() => {
    if (!G.range) return "";  // lanes out of view: the arrows, clear of the headers
    const left = Math.ceil(G.sx / G.lw - 0.05), right = Math.ceil((G.range - G.sx) / G.lw - 0.05);
    return `<button type="button" class="lmore" data-lanes="-1" style="left:${G.arrows[0]}px" ${G.sx > 1 ? `title="${left} more lane${left === 1 ? "" : "s"} to the left"` : "disabled"}>‹</button>` +
      `<button type="button" class="lmore" data-lanes="1" style="left:${G.arrows[1]}px" ${G.range - G.sx > 1 ? `title="${right} more lane${right === 1 ? "" : "s"} to the right (or Shift + wheel over the columns)"` : "disabled"}>›</button>`;
  })();
}
$("#tllanes").addEventListener("click", e => { const b = e.target.closest("[data-lanes]"); if (!b) return; const G = laneGeo(); $("#tlhs").scrollLeft = Math.round(G.sx / G.lw) * G.lw + b.dataset.lanes * Math.max(1, Math.round((G.hi - G.lo) / G.lw) - 1) * G.lw; });

function hitTest(ev) {
  if (tl.lo === null) return null;
  const r = $("#tlcols").getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top, G = laneGeo();
  let best = null, bd = 7;
  for (const t of tl.geo || []) {
    const lo = Math.min(t.x1, t.x2) - 4, hi = Math.max(t.x1, t.x2) + 4, dy = Math.abs(y - t.y);
    if (x >= lo && x <= hi && dy < bd) { best = t; bd = dy; }
  }
  if (best) return { type: "msg", id: best.m.id, m: best.m };
  if (tl.day && x > G.lanesR && x < G.rx - 4) return heatHit(y);
  const st = G.strips.find(st => x >= G.rx + st.x - 4 && x <= G.rx + st.x + st.w + 4);
  if (st) return { type: "res", id: st.g.n, t0: tAt(Math.floor(y)), t: tAt(Math.floor(y) + 1), g: st.g, col: (st.cols.find(c => x < G.rx + c.x + c.w + 1) || st.cols[st.cols.length - 1]).c, left: r.left + G.rx };
  if (x < G.x0 || x > G.W || (x >= G.split && (x < G.lo || x > G.hi))) return null;
  const ks = tl.keys.map((_, k) => k), on = (k, l, w) => x >= l && x < l + w;
  const k = x < G.split ? 0 : ks.filter(k => k && tl.need.has(tl.keys[k]) && G.lwk(k) < 1 && on(k, G.bx(k) - 1, G.bwk(k) + 2)).sort((a, b) => Math.abs(G.bx(a) + G.bwk(a) / 2 - x) - Math.abs(G.bx(b) + G.bwk(b) / 2 - x))[0] ?? ks.find(k => k && on(k, G.lx(k), G.lwk(k))); if (k == null) return null;
  const t = tAt(y), slack = 2 / (tl.S);
  const a = tl.agents.find(a => tl.lanes[a.id] === k && a.first - slack <= t && endOf(a) + slack >= t); if (!a) return null;
  if (tl.day) return strHit(a, t, slack);
  const segs = a.segs || []; let lo = 0, hi = segs.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (segs[m][0] <= t) { i = m; lo = m + 1; } else hi = m - 1; }
  if (i >= 0 && segs[i][1] >= t - slack) return { type: "seg", agent: a.id, index: i };
  if (i + 1 < segs.length && segs[i + 1][0] <= t + slack) return { type: "seg", agent: a.id, index: i + 1 };
  return null;
}
// The strips' one scale, and what each machine's letter stands for.
const resLegend = () => !tl.resg?.length ? "" : `<span class="hl">in use: 0<i class="ramp"></i>${RES_FULL} %<i class="hc full"></i>nearly full<i class="hc none"></i>no data</span>` + (tl.resm.length ? `<span>${tl.resm.map(m => `<b>${esc(m.ab)}</b> ${esc(m.label)}`).join(" · ")}</span>` : "");
function detail() {
  const h = tl.hover, box = $("#tldetail");
  const a = h?.type === "seg" ? tl.by[h.agent] : null, s = a?.segs[h.index];
  const key = s ? h.agent + ":" + s[0] + s[1] + s[2] : "legend" + resLegend();
  if (box.dataset.key === key) return; box.dataset.key = key;
  if (!s) {
    box.innerHTML = fill("t-legend", { kinds: KINDS.map(([k, l]) => `<span><i style="background:var(--k-${k})"></i>${l}</span>`).join(""), load: resLegend() }); return;
  }
  box.innerHTML = `<div class="row1"><span class="sw" style="background:var(--k-${s[2]})"></span><b>${esc(nameOf(a))}${a.description ? ` <span class="muted" style="font-weight:400">· ${esc(a.description)}</span>` : ""} · ${esc(KLABEL[s[2]] || s[2])}</b>
    <span class="muted">${clock(s[0], true)}–${clock(s[1], true)} · ${dur(s[1] - s[0])}</span></div>
    ${tokHour(a.id, s[0]) ? `<div class="muted" style="font-size:12px">${tokHour(a.id, s[0])}</div>` : ""}<div class="line">${esc(s[3] || (s[2] === "thinking" ? "(no tool call: the model was thinking and writing)" : s[2] === "idle" ? "(waiting: the turn had ended)" : ""))}</div>`;
}
// Under a machine's %: its disk's MB/s, or its network's Mbit/s and what they are held against.
function rateRow(c, h) {
  const at = k => resVal({ ...c, k }, h.t0, h.t), n = v => v < 9.95 ? v.toFixed(1) : String(Math.round(v)), row = s => `<div class="muted" style="font-size:12px;margin:-2px 0 4px 18px">${s}</div>`;
  if (c.k === "DiskIO") { const r = at("DiskIO R"), w = at("DiskIO W"); return r == null || w == null ? "" : row(`its busiest disk: reads ${n(r)} MB/s, writes ${n(w)} MB/s`); }
  if (c.k !== "Net" || at("Net in") == null) return "";
  const net = netOf(c.n), link = at("Net link"), day = net.at ? " " + new Date(net.at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
  const line = (w, name) => { const own = net[w === "in" ? "down_mbps" : "up_mbps"], cap = own || link;
    return `${name} ${n(at("Net " + w))}${cap ? ` of ${own ? "" : "the link's "}${n(cap)}` : ""} Mbit/s${own ? `, ${net.source === "test" ? "measured" : "set by hand"}${day}` : ""}`; };
  const none = !net.down_mbps && !net.up_mbps, mine = res?.sources?.some(s => s.name === c.n && !s.ssh);
  return row(line("in", "down")) + row(line("out", "up")) + (netTest(c.n, h.t0, h.t) ? row("<b>a speed test ran here: partly its own traffic</b>") : "") +
    (none && mine ? row("Compared with the network card's speed; measure your real maximum in Settings, under Network.") : "");
}
// A strip on hover: every machine's value at that moment, then who uses it on this one. The popup
// stands against the strips' left edge, so the mouse can go into it: an agent's row there lets its
// column stand out.
function resPop(ev, h) {
  const pop = $("#tlpop"), grp = h.g, val = v => v == null ? "no data" : `${v > 0 && v < 9.95 ? v.toFixed(1) : Math.round(v)} %`;
  // Why there is no GPU figure, for the moments since the last check only.
  const why = c => c.k === "GPU" && h.t > Date.now() / 1000 - 300 && res?.sources?.find(s => s.name === c.n)?.data?.gpuError;
  const rows = grp.cols.map(c => { const v = resVal(c, h.t0, h.t); return fill("t-respop-row", { cls: c === h.col && grp.cols.length > 1 ? "rrow hot" : "rrow", badge: `<span class="hc${v == null ? " none" : v >= RES_FULL ? " full" : ""}" style="${v == null ? "" : `background:${resInk(v)}`}"></span>`, name: (c.ab ? c.ab + " · " : "") + c.name, value: v == null && why(c) || val(v) }) + rateRow(c, h); });
  pop.innerHTML = `<div class="ph">${esc(grp.label)} <span class="t">· ${clock(h.t, true)} · ${resOf[grp.k] || `% of the ${grp.k ? "machine" : "limit"}`}</span></div>${rows.join("")}${localRows(grp, h.t)}`;
  pop.classList.remove("seg"); pop.classList.add("show", "res");
  const room = h.left - 8, over = room < 220; pop.style.width = over ? "" : Math.min(340, room) + "px"; pop.classList.toggle("over", over);
  const ph = pop.offsetHeight;
  pop.style.left = (over ? Math.max(8, ev.clientX - pop.offsetWidth - 16) : h.left - 4 - pop.offsetWidth) + "px";
  pop.style.top = Math.max(8, Math.min(innerHeight - ph - 8, ev.clientY - 24)) + "px";
}
const popShut = () => { const pop = $("#tlpop"); clearTimeout(tl.aim); if (pop.classList.contains("res")) { pop.classList.remove("res", "over"); pop.style.width = ""; } };
$("#tlpop").addEventListener("mousemove", ev => {
  if (tl.hover?.type !== "res") return; clearTimeout(tl.aim);
  const row = ev.target.closest("[data-use]"), id = row?.dataset.use;
  if (id === tl.hover.agent) return;
  for (const el of document.querySelectorAll("#tlpop [data-use] .rrow")) el.classList.toggle("hot", el.parentNode === row);
  tl.hover = { ...tl.hover, agent: id }; paint();
});
$("#tlpop").addEventListener("mouseleave", ev => { if (tl.hover?.type !== "res" || ev.relatedTarget?.closest?.("#tlcols")) return; popShut(); $("#tlpop").classList.remove("show"); tl.hover = null; paint(); });
function showPop(ev, m) {
  const A = tl.by[m.from] || { id: m.from, type: "?" }, B = tl.by[m.to] || { id: m.to, type: "?" }, pop = $("#tlpop");
  const kind = m.kind === "start" ? '<span class="pill">started it</span>' : m.kind === "report" ? '<span class="pill">report</span>' : "";
  pop.innerHTML = fill("t-msgpop", { fromBadge: agentBadge(A, "sm"), from: esc(nameOf(A)), toBadge: agentBadge(B, "sm"), to: esc(nameOf(B)),
    when: `· ${clock(m.t, true)}`, kind, summary: m.summary && m.kind !== "report" ? m.summary : "", body: md(m.text) });
  pop.classList.add("show");
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = ev.clientX + 16, y = ev.clientY + 14;
  if (x + pw > innerWidth - 8) x = ev.clientX - pw - 16;
  if (y + ph > innerHeight - 8) y = Math.max(8, innerHeight - ph - 8);
  pop.style.left = Math.max(8, x) + "px"; pop.style.top = y + "px";
}
// A bar's popup: what the agent was doing, and (loaded after a short hover, kept per call) what the
// call returned, or for a thinking stretch the words it wrote. Text only. Clicking the bar pins it.
const segOut = new Map();
function segKey(a, s) { return s[4] ? `${a.id}|${s[4]}` : s[2] === "thinking" ? `${a.id}|${s[0]}-${s[1]}` : ""; }
function segFetch(a, s) {
  const key = segKey(a, s); if (!key || segOut.has(key)) return;
  segOut.set(key, null);  // loading
  const q = s[4] ? api("toolresult", `agent=${encodeURIComponent(a.id)}&use=${encodeURIComponent(s[4])}`) : api("written", `agent=${encodeURIComponent(a.id)}&t0=${s[0]}&t1=${s[1]}`);
  q.then(r => segOut.set(key, r), () => segOut.set(key, { error: "could not load" })).then(() => { if (tl.segPop === key) segPopDraw(); });
}
function segPop(ev, h, pin) {
  const a = tl.by[h.agent], s = a?.segs[h.index]; if (!s) return;
  const key = segKey(a, s) || `${a.id}|${s[0]}`, pop = $("#tlpop");
  if (tl.segPop !== key || pin) { tl.segPop = key; tl.segAt = { a, s, x: ev.clientX, y: ev.clientY }; clearTimeout(tl.segT); if (segKey(a, s)) tl.segT = setTimeout(() => segFetch(a, s), pin ? 0 : 150); }
  pop.classList.toggle("pinned", !!pin); segPopDraw();
}
// What a stretch without a call out was, in words: thinking or writing (whichever took more tokens),
// each with its time and tokens where the log has them, and the call it ended in.
function didWhat(r) {
  const d = r?.did, n = d?.calls.length || 0, tok = k => `${k.toLocaleString("en-US")} tokens`, secs = s => s < 0.5 ? "under 1s" : dur(s);
  if (!d) return { what: "", line: r?.more ? "Went on with the reply of the stretch before (its tokens are counted there)" : "" };
  const then = n ? `then started ${d.calls[0].replace(/^mcp__.*__/, "")}${n > 1 ? ` and ${n - 1} more call${n > 2 ? "s" : ""}` : ""}` : "";
  if (d.thinkTokens == null) return { what: "", line: then && then[0].toUpperCase() + then.slice(1) };
  const wrote = `${secs(d.writeSecs)} · ${tok(d.writeTokens)}`, thought = `${secs(d.thinkSecs)} · ${tok(d.thinkTokens)}`;
  if (d.thinkTokens > d.writeTokens) return { what: "Thinking", line: [`Thought for ${thought}`, `wrote for ${wrote}`, then].filter(Boolean).join(" · ") };
  return { what: "Writing", line: [`Wrote for ${wrote}`, d.thinkTokens && `thought before it for ${thought}`, then].filter(Boolean).join(" · ") };
}
function segPopDraw() {
  const { a, s, x: cx, y: cy } = tl.segAt || {}; if (!a) return;
  const r = segOut.get(segKey(a, s)), pop = $("#tlpop"), think = s[2] === "thinking", did = think ? didWhat(r) : {};
  const out = !segKey(a, s) ? "" : r === undefined || r === null ? "loading…" : r.error ? r.error : r.pending ? "(still running: no output yet)" : (r.text || (think ? "" : "(no output)"));
  pop.innerHTML = fill("t-segpop", { badge: agentBadge(a, "sm"), name: esc(nameOf(a)), what: `· ${did.what || KLABEL[s[2]] || s[2]}`,
    when: `${clock(s[0], true)}–${clock(s[1], true)} · ${dur(s[1] - s[0])}${r?.secs != null && !think ? ` · the call took ${dur(r.secs)}` : ""}`,
    use: useText(a.id, a.status !== "done"), cmd: s[3] || did.line || (s[2] === "idle" ? "(waiting: the turn had ended)" : ""),
    notehead: r?.notes ? "From its thinking: a summary or progress note, not the full thinking" : "", note: r?.notes || "", outhead: out && segKey(a, s) ? (think ? "What it wrote at the end" : r?.isError ? "Output (failed)" : "Output") + (r?.chars > 4096 ? ` · ${r.chars.toLocaleString()} characters, start and end shown` : "") : "",
    out, outcls: `out${r?.isError ? " err" : ""}`, hint: pop.classList.contains("pinned") ? "Pinned: select or scroll the text; Esc or a click elsewhere closes it." : "Click the bar to pin this." });
  pop.classList.add("show", "seg");
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = cx + 16, y = cy + 14;
  if (x + pw > innerWidth - 8) x = cx - pw - 16;
  if (y + ph > innerHeight - 8) y = Math.max(8, innerHeight - ph - 8);
  pop.style.left = Math.max(8, x) + "px"; pop.style.top = y + "px";
}
function segUnpin() { const pop = $("#tlpop"); if (!pop.classList.contains("pinned")) return false; pop.classList.remove("pinned", "show", "seg"); tl.segPop = null; return true; }
document.addEventListener("keydown", e => { if (e.key === "Escape") segUnpin(); });
document.addEventListener("click", e => { if (!e.target.closest("#tlpop") && !e.target.closest("#tlcols")) segUnpin(); });
// Choose what the chat column shows (timeline view): an agent's chat, the call, or one message.
async function tlShow(src, msg) {
  const tRef = tAt(refY());
  dropHold(); tl.keep = null; tl.msg = msg || null; if (src) tl.src = src;
  if (!tl.msg && tl.lo !== null && !tl.conv[tl.src]) { try { tl.conv[tl.src] = (await convQ(tl.src, tl.lo)).items || []; } catch { tl.conv[tl.src] = []; } }
  if (tl.lo === null) { drawChat(); return; }
  const pinned = tl.pinned; layout(); if (!pinned) scrollToY(Y(tRef));
}
const cols = $("#tlcols");
cols.addEventListener("mousemove", ev => {
  // From a strip to the popup on its left, over other strips: the popup waits while the mouse keeps going.
  clearTimeout(tl.aim);
  if (tl.hover?.type === "res" && $("#tlpop").classList.contains("res") && ev.movementX < 0 && -ev.movementX > Math.abs(ev.movementY)) tl.aim = setTimeout(() => colsHover(ev), 90); else colsHover(ev);
});
function colsHover(ev) {
  let h = hitTest(ev);
  if (ev.target.closest(".sh") && h?.type !== "msg") h = null;  // over a header card only an arrow wins
  const key = h ? h.type + (h.id || h.agent + ":" + h.index) : "", old = tl.hover ? tl.hover.type + (tl.hover.id || tl.hover.agent + ":" + tl.hover.index) : "";
  cols.style.cursor = h ? "pointer" : "default";
  if ($("#tlpop").classList.contains("pinned")) { /* a pinned popup stays until Esc or a click elsewhere */ }
  else if (h?.type === "res") resPop(ev, h);
  else if (popShut(), h?.type === "msg") { $("#tlpop").classList.remove("seg"); showPop(ev, h.m); }
  else if (h?.type === "heat") heatPop(ev, h.b);
  else if (h?.type === "str") strPop(ev, h);
  else if (h?.type === "seg") segPop(ev, h, false);
  else { $("#tlpop").classList.remove("show", "seg"); tl.segPop = null; clearTimeout(tl.segT); }
  if (key !== old || (h?.type === "res" && tl.hover.agent)) { tl.hover = h; paint(); } else if (h) tl.hover = h;
}
cols.addEventListener("mouseleave", ev => { clearTimeout(tl.aim); if ($("#tlpop").classList.contains("res") && ev.relatedTarget?.closest?.("#tlpop")) return; popShut(); if (!$("#tlpop").classList.contains("pinned")) { $("#tlpop").classList.remove("show", "seg"); tl.segPop = null; clearTimeout(tl.segT); } if (tl.hover) { tl.hover = null; paint(); } });
cols.addEventListener("click", ev => {
  if (tl.day && tl.lo !== null) { ev.stopPropagation(); setDay(false, tAt(ev.clientY - $("#tlcols").getBoundingClientRect().top)); return; }
  const h = hitTest(ev); if (!h) segUnpin();
  if (!h || h.type === "res" || (ev.target.closest(".sh") && h.type !== "msg")) return;
  ev.stopPropagation();
  auto = false;
  if (h.type === "seg") { segPop(ev, h, true); tlShow(h.agent); return; }  // pins the bar's popup, and shows the agent's chat beside
  segUnpin(); $("#tlpop").classList.remove("show");
  tlShow(null, h.m);
});
$("#tlback").onclick = () => { auto = true; tl.msg = null; tlShow(lastData?.call?.open ? "call" : "lead"); };
// The chat starts under both headers, whichever changes height (the resources row arrives or wraps); the Overview, one screen high, is fitted again.
{ const o = new ResizeObserver(() => {
    document.documentElement.style.setProperty("--tlt", (($("header").offsetHeight || 0) + $("#tlhead").offsetHeight) + "px");
    if (tl.day && tl.lo !== null && Math.abs($("#tlcols").getBoundingClientRect().top + scrollY - tl.dayTop) >= 1) layout();
  }); o.observe($("header")); o.observe($("#tlhead")); }
addEventListener("themechange", () => { CSSV.clear(); paint(); });
