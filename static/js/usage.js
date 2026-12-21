// Usage per agent: Claude tokens (exact, summed from each agent's log) and the processes on this
// machine (an estimate: matched to an agent by the command it ran or its working folder).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
let use = null;  // what /api/usage or the live 'usage' event said last
const useOf = id => use?.agents?.[id] || null;
const procOf = id => use?.procs?.agents?.[id] || null;
const MB = b => b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : Math.round(b / 1e6) + " MB";
const cpuText = c => c >= 10 ? `${Math.round(c)}%` : `${c.toFixed(1)}%`;

const isOther = id => id === "other" || id.startsWith("other:");  // "other:<group>": a service, an ssh machine, ...
function useName(id) {
  if (id === "lead") return "Lead";
  if (id === "claude") return "Claude Code itself";
  if (id === "other") return "other (not this team)";  // samples from before the groups had names
  if (id === "other:rest") return "rest (not this team)";
  if (isOther(id)) return id.slice(6);
  const h = lastData?.helpers?.find(x => x.id === id);
  return h ? `${short(h.type)}${h.description ? ": " + h.description : ""}` : id;
}
// One short line: tokens so far and in the last hour, and while it has processes, their CPU and memory.
function useText(id, live = true) {
  const u = useOf(id), p = procOf(id), parts = [];
  if (u && u.tokens.total) parts.push(`${k(u.tokens.total)} tokens · ${k(u.hour.total)} last h`);
  if (live && p && (p.cpu >= 0.5 || p.rss >= 50e6)) parts.push(`~CPU ${cpuText(p.cpu)} · ${MB(p.rss)}${p.gpuProcs ? " · GPU" : ""}`);
  return parts.join(" · ");
}
function useTip(id) {
  const u = useOf(id), p = procOf(id), out = [];
  if (u) {
    const t = u.tokens, h = u.hour;
    out.push(`Claude tokens (exact, from the log): ${t.total.toLocaleString()} in all, ${h.total.toLocaleString()} in the last hour`,
      `  input ${k(t.in)} · cache write ${k(t.cacheWrite)} · cache read ${k(t.cacheRead)} · output ${k(t.out)}`);
  }
  if (p) out.push(`This machine now (estimate): CPU ${cpuText(p.cpu)} (100% = one core), memory ${MB(p.rss)}, ${p.n} process${p.n === 1 ? "" : "es"}${p.gpuProcs ? `, ${p.gpuProcs} on the GPU` : ""}`,
    ...(p.top || []).slice(0, 3).map(x => `  ${cpuText(x[0])} · ${MB(x[1])} · ${x[2].slice(0, 70)}`));
  return out.join("\n");
}
// The machine's load by agent, for the hover of the "This machine" card.
function byAgentTip() {
  const a = use?.procs?.agents; if (!a) return "";
  const rows = Object.entries(a).sort((x, y) => y[1].cpu - x[1].cpu || y[1].rss - x[1].rss);
  return "\n\nBy agent (an estimate, matched by the command each one ran or its folder):\n" +
    rows.map(([id, p]) => `${cpuText(p.cpu).padStart(6)} CPU · ${MB(p.rss).padStart(7)} · ${useName(id)}${p.gpuProcs ? " · GPU" : ""}`).join("\n");
}
// Who has the graphics card open, from one sample ({id: [CPU %, MB, programs on the card, % of the
// card where the driver tells it]}). Under WSL it only tells who, so then no share is shown.
function gpuHolders(by) {
  return Object.entries(by || {}).filter(([, v]) => v[2]).sort((a, b) => (b[1][3] || 0) - (a[1][3] || 0))
    .map(([id, v]) => useName(id) + (v[3] != null ? ` (${Math.round(v[3])} %)` : ""));
}
const GPU_NOTE = known => known ? "% = its share of the card's time, from the driver" : "who has it open, not how much each uses";
function gpuHoldersTip() {
  const by = Object.fromEntries(Object.entries(use?.procs?.agents || {}).map(([id, a]) => [id, [a.cpu, 0, a.gpuProcs, a.gpuUse]]));
  const who = gpuHolders(by); if (!who.length) return "";
  return `\nHas the graphics card open: ${who.join(", ")}\n(${GPU_NOTE(Object.values(by).some(v => v[3] != null))})`;
}
// The same for the popup of the "This machine" strip, at the moment pointed at: watts and holders.
function gpuAt(p, t) {
  const who = gpuHolders(p?.[1]);
  let w = null; for (const q of uh.watts) if (Math.abs(q[0] - t) < 120 && (!w || Math.abs(q[0] - t) < Math.abs(w[0] - t))) w = q;
  if (!who.length && !w) return "";
  return `<div class="sm" style="margin-top:4px">Graphics card${w ? `: drawing ${Math.round(w[1])} W` : ""}</div>` +
    (who.length ? `<div style="font-size:12.5px">has the graphics card open: <b>${esc(who.join(", "))}</b></div><div class="muted" style="font-size:11.5px">${GPU_NOTE(Object.values(p[1]).some(v => v[3] != null))}</div>` : "");
}
async function loadUsage() { try { use = await (await fetch(`/api/usage?id=${encodeURIComponent(sid)}`)).json(); useDrawn(); } catch {} }
function useDrawn() { if (res) drawResources(); tl.headKey = ""; if (tl.lo !== null) paint();
  if (typeof tl !== "undefined" && tl.lo !== null && Date.now() - (uh.at || 0) > 20000) {  // the bands and token lines follow the samples
    uh.at = Date.now(); loadUseHist(tl.lo - 120).then(() => { resLines(); tl.headKey = ""; paint(); });
  }
}

// ---- Usage over time, in the Timeline: CPU and memory of this machine stacked by agent (each in
// its lane's colour, Claude Code itself and other work in greys) and a thin token line in each
// lane. Samples every 10 s from the server (kept a day there, and saved over restarts); Overview
// asks for 1-minute averages. Tokens come per minute; Overview sums them per 15 minutes. ----
const uh = { pts: [], lastT: 0, tok: {}, tokT: 0, cpus: 1, mem: 0, day: null, watts: [] };
const USE_GREY = { claude: "#8d8d93", other: "#c3c3c8", "other:rest": "#c3c3c8" };
// The groups in "other" get muted tones, in order of first sight; kept while the page is open.
const OTHER_N = 6;  // --ot0..5 in orgchart.css
function greyOthers(ids) {
  for (const id of ids) if (isOther(id) && !USE_GREY[id]) USE_GREY[id] = `var(--ot${(Object.keys(USE_GREY).length - 3) % OTHER_N})`;
}
async function loadUseHist(after, before) {
  if (uh.day !== tl.day) Object.assign(uh, { pts: [], lastT: 0, tok: {}, tokT: 0, day: tl.day });  // Normal and Overview use other steps
  const live = !before, step = tl.day ? 60 : 0;
  const a = live ? Math.min(uh.lastT ? uh.lastT + 0.01 : after, uh.tokT ? uh.tokT - 60 : after) : after;  // the last minute again: it grew
  try {
    const d = await (await fetch(`/api/usage?id=${encodeURIComponent(sid)}&hist=1&after=${Math.max(0, a)}${before ? "&before=" + before : ""}${step ? "&step=" + step : ""}`)).json();
    if (d.cpus) { uh.cpus = d.cpus; uh.mem = d.memTotal || 0; }
    if (d.procHist?.length) {
      for (const p of d.procHist) greyOthers(Object.keys(p[1]));
      const have = new Set(uh.pts.map(p => p[0]));
      uh.pts = uh.pts.concat(d.procHist.filter(p => !have.has(p[0]) && !(step && p[0] >= d.now - step))).sort((x, y) => x[0] - y[0]);  // an unfinished minute waits
      uh.lastT = Math.max(uh.lastT, ...uh.pts.slice(-1).map(p => p[0]));
    }
    for (const [id, v] of Object.entries(d.agents || {})) {
      const m = uh.tok[id] ||= new Map();
      for (const b of v.buckets || []) { m.set(b[0], b[1]); uh.tokT = Math.max(uh.tokT, b[0]); }
    }
  } catch {}
}
// Called from resLines(): the "This machine" strip gets the CPU band under its lines, and a second
// strip shows memory by agent.
function useBands(out) {
  uh.watts = (tl.res?.local?.points || []).filter(p => p[1]["GPU W"] != null).map(p => [p[0], p[1]["GPU W"]]);
  for (const g of out) g.lines = g.lines.filter(l => l.k !== "GPU W");  // watts are no percentage: only in the popup
  if (!uh.pts.length) return;
  const local = out.find(g => g.n === "local");
  if (local) {  // its CPU line from the same 10 s samples as the band, so the two agree (the check reads 1 s every 30 s)
    local.band = "cpu";
    const cpu = local.lines.find(l => l.k === "CPU");
    if (cpu) cpu.pts = uh.pts.map(p => [p[0], { CPU: Object.values(p[1]).reduce((n, v) => n + v[0], 0) / uh.cpus }]);
  }
  out.splice(local ? out.indexOf(local) + 1 : 0, 0, { n: "use-mem", label: "Memory", band: "mem", lines: [] });
  if (!local) out.unshift({ n: "use-cpu", label: "CPU", band: "cpu", lines: [] });
}
function bandOrder() {  // lead, helpers in lane order, others, then Claude Code itself and other at the outside
  const ids = new Set(uh.pts.flatMap(p => Object.keys(p[1])));
  const lane = id => id === "claude" ? 1e6 : id === "other:rest" || id === "other" ? 1e6 + 2 : isOther(id) ? 1e6 + 1 : tl.lanes?.[id] ?? 1e5;
  return [...ids].sort((x, y) => lane(x) - lane(y) || (x < y ? -1 : x > y ? 1 : 0));
}
// One colour per agent, everywhere on the page (the icon's shape says the role): --ag0..--ag8 in
// orgchart.css, a light and a dark tone each. Given in start order from the timeline's list, which
// always holds every agent of the session; the lead has its own. An agent gets the colour that has
// been free longest, so agents at work at the same time share one only when all are taken; every
// second user of a colour is hatched in the bands. Kept in localStorage: an agent that is woken up
// again after it ended would otherwise shift the later ones at a reload.
const AG_N = 9;
let agOf = { sid: null, at: null, map: {} };  // map: id -> n; colour n % AG_N, hatched when floor(n / AG_N) is odd
function agIdx(id) {
  if (agOf.sid !== sid) { let all = {}; try { all = JSON.parse(localStorage.getItem("teamKitAgentInk")) || {}; } catch {} agOf = { sid, at: null, map: all[sid] || {} }; }
  if (agOf.at !== tl.agents) {
    agOf.at = tl.agents; const m = agOf.map; let added = false;
    const list = tl.agents.filter(a => a.id !== "lead" && a.first != null).sort((x, y) => x.first - y.first || (x.id < y.id ? -1 : 1));
    for (const a of list) {
      if (m[a.id] != null) continue;
      const free = Array(AG_N).fill(-Infinity), top = Array(AG_N).fill(-1);  // when each colour's last user ended, its highest n
      for (const b of list) { const n = m[b.id]; if (n == null) continue; const c = n % AG_N; free[c] = Math.max(free[c], b.done ? b.last ?? b.first : Infinity); top[c] = Math.max(top[c], n); }
      let c = 0; for (let i = 1; i < AG_N; i++) if (free[i] < free[c] || (free[i] === free[c] && top[i] < top[c])) c = i;
      m[a.id] = top[c] < 0 ? c : top[c] + AG_N; added = true;
    }
    if (added) try {
      const all = JSON.parse(localStorage.getItem("teamKitAgentInk")) || {}; delete all[sid]; all[sid] = m;
      localStorage.setItem("teamKitAgentInk", JSON.stringify(Object.fromEntries(Object.entries(all).slice(-20))));  // the last 20 sessions
    } catch {}
  }
  return agOf.map[id];
}
// For HTML (follows the theme by itself); agentPx is the same colour as the canvas needs it.
const agentInk = id => id === "lead" ? inkOf("lead") : USE_GREY[id] || (agIdx(id) == null ? "var(--muted)" : `var(--ag${agIdx(id) % AG_N})`);
const inkPx = v => { const m = /^var\((.+)\)$/.exec(v); return m ? cssVar(m[1]) : v; };
const agentPx = id => inkPx(agentInk(id));
const agentBadge = (a, cls = "") => badge(a.type, nameOf(a).slice(0, 1).toUpperCase(), cls, agentInk(a.id));
const bandHatched = id => id !== "lead" && !USE_GREY[id] && Math.floor((agIdx(id) || 0) / AG_N) % 2 === 1;
const hatchCache = new Map();
function bandFill(g, id) {
  const ink = agentPx(id); if (!bandHatched(id)) return ink;
  let c = hatchCache.get(ink);
  if (!c) { c = document.createElement("canvas"); c.width = c.height = 6; const h = c.getContext("2d");
    h.strokeStyle = ink; h.lineWidth = 2; h.beginPath(); h.moveTo(-1, 7); h.lineTo(7, -1); h.moveTo(5, 7); h.lineTo(7, 5); h.moveTo(-1, 1); h.lineTo(1, -1); h.stroke(); hatchCache.set(ink, c); }
  return g.createPattern(c, "repeat");
}
function useType(id) { return id === "lead" ? "lead" : tl.by[id]?.type || lastData?.helpers?.find(h => h.id === id)?.type; }
const bandVal = (kind, v) => kind === "cpu" ? v[0] / uh.cpus : uh.mem ? v[1] * 1e6 / uh.mem * 100 : 0;  // % of the machine
function paintBand(g, st, X, t0, t1) {
  const kind = st.g.band, order = bandOrder(), gap = (tl.day ? 60 : 10) * 3.5;
  let i = 0, hi = uh.pts.length; while (i < hi) { const m = (i + hi) >> 1; if (uh.pts[m][0] < t0) i = m + 1; else hi = m; }
  const runs = []; let run = [];
  for (i = Math.max(0, i - 1); i < uh.pts.length; i++) {
    const p = uh.pts[i]; if (run.length && p[0] - run[run.length - 1].t > gap) { runs.push(run); run = []; }
    let c = 0; const cum = [0]; for (const id of order) { c += p[1][id] ? bandVal(kind, p[1][id]) : 0; cum.push(Math.min(100, c)); }
    run.push({ t: p[0], y: Y(p[0]), cum });
    if (p[0] > t1) break;
  }
  runs.push(run);
  g.save(); g.globalAlpha = 0.6;
  order.forEach((id, k) => {
    g.fillStyle = bandFill(g, id);
    for (const r of runs) {
      if (r.length < 2) continue;
      g.beginPath(); r.forEach((q, j) => j ? g.lineTo(X(q.cum[k + 1]), q.y) : g.moveTo(X(q.cum[k + 1]), q.y));
      for (let j = r.length - 1; j >= 0; j--) g.lineTo(X(r[j].cum[k]), r[j].y);
      g.closePath(); g.fill();
    }
  });
  g.restore();
}
const bandSample = t => {  // the sample nearest to t
  let lo = 0, hi = uh.pts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (uh.pts[m][0] < t) lo = m + 1; else hi = m; }
  return [uh.pts[lo - 1], uh.pts[lo]].filter(p => p && Math.abs(p[0] - t) < (tl.day ? 90 : 25)).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
};
// Whose band is under the pointer, v % across the strip (slack: 3 px in %)? Many bands are thinner
// than a pixel, so a helper's band within the slack wins over the wide greys. Null: nobody's.
function bandAt(kind, t, v, slack) {
  const p = bandSample(t); if (!p) return null;
  let c = 0, best = null, bd = slack;
  for (const id of bandOrder()) {
    if (!p[1][id]) continue; const a = c; c += bandVal(kind, p[1][id]); if (USE_GREY[id]) continue;
    const d = v < a ? a - v : v > c ? v - c : -1; if (d < bd) { bd = d; best = id; }
  }
  return best;
}
// Hover rows for a band strip: each agent's share at that moment, with its icon as in the column header.
const bandBadge = id => USE_GREY[id] ? `<span class="tile sm" style="background:${USE_GREY[id]}"></span>` : agentBadge({ id, type: useType(id) || "?" }, "sm");
function bandRows(kind, t, hot) {
  const p = bandSample(t);
  if (!p) return '<div class="muted" style="font-size:12px">No process sample at this time.</div>';
  const rows = Object.entries(p[1]).map(([id, v]) => [id, v, bandVal(kind, v)]).filter(r => r[2] >= 0.1 || r[1][2] || r[0] === hot).sort((a, b) => b[2] - a[2]);
  const head = `<div class="sm" style="margin-top:4px">${kind === "cpu" ? `CPU by agent (estimate; % of all ${uh.cpus} cores)` : "Memory by agent (estimate)"}:</div>`;
  return head + rows.map(([id, v, pc]) => fill("t-respop-row", { cls: id === hot ? "rrow hot" : "rrow", badge: bandBadge(id), name: useName(id) + (bandHatched(id) ? " (hatched)" : ""),
    value: kind === "cpu" ? `${pc.toFixed(pc < 10 ? 1 : 0)} % · ${cpuText(v[0])} of a core` : `${MB(v[1] * 1e6)} · ${pc.toFixed(1)} %` })).join("") + (kind === "cpu" ? gpuAt(p, t) : "");
}
// A thin token line in each lane, behind the bars: tokens per minute (Overview: per 15 minutes),
// on one scale for the whole day across all lanes, so lanes compare.
function tokBins() {
  const bin = tl.day ? 900 : 60, out = {};
  for (const [id, m] of Object.entries(uh.tok)) { const b = out[id] = new Map(); for (const [t, v] of m) { const k = Math.floor(t / bin) * bin; b.set(k, (b.get(k) || 0) + v); } }
  return { bin, out };
}
function paintTokens(g, G, off, Hv) {
  if (!Object.keys(uh.tok).length) return;
  const { bin, out } = tokBins(), dayMax = {}, dk = t => new Date(t * 1000).toDateString();
  for (const b of Object.values(out)) for (const [t, v] of b) { const d = dk(t); dayMax[d] = Math.max(dayMax[d] || 0, v); }
  const t0 = tAt(off - 40), t1 = tAt(off + Hv + 40);
  g.save(); g.lineWidth = 1.2;
  for (const a of tl.agents) {
    const k = tl.lanes[a.id], b = out[a.id]; if (k == null || !b?.size) continue;
    const x0 = G.lx(k) + 3, w = G.lw - 6; if (k && (x0 + w < G.lo || x0 > G.hi)) continue;
    g.save(); if (k) { g.beginPath(); g.rect(G.lo, off, G.hi - G.lo, Hv); g.clip(); }
    const from = Math.floor(Math.max(a.first, tl.lo, t0) / bin) * bin, to = Math.min(endOf(a), t1);
    const pts = [];
    for (let t = from; t <= to; t += bin) pts.push([x0 + w * (b.get(t) || 0) / (dayMax[dk(t)] || 1), Y(t + bin / 2)]);
    if (pts.length > 1) {
      g.strokeStyle = g.fillStyle = agentPx(a.id); g.beginPath(); pts.forEach(([x, y], j) => j ? g.lineTo(x, y) : g.moveTo(x, y));
      g.globalAlpha = 0.5; g.stroke();
      g.lineTo(x0, pts[pts.length - 1][1]); g.lineTo(x0, pts[0][1]); g.closePath(); g.globalAlpha = 0.1; g.fill();  // a faint area from the lane's left edge
    }
    g.restore();
  }
  g.restore();
}
// "Tokens in that hour": for the hover of a bar or a stretch.
function tokHour(id, t) {
  const m = uh.tok[id]; if (!m) return "";
  const d = new Date(t * 1000); d.setMinutes(0, 0, 0); const h0 = d / 1000;  // the clock hour
  let n = 0; for (const [b, v] of m) if (b >= h0 && b < h0 + 3600) n += v;
  return n ? `${k(n)} tokens in ${clock(h0)}–${clock(h0 + 3600)}` : "";
}
