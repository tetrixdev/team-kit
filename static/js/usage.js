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
  const rows = Object.entries(a).filter(([, p]) => p.cpu || p.rss).sort((x, y) => y[1].cpu - x[1].cpu || y[1].rss - x[1].rss);
  return "\n\nBy agent (an estimate, matched by the command each one ran or its folder):\n" +
    rows.map(([id, p]) => `${cpuText(p.cpu).padStart(6)} CPU · ${MB(p.rss).padStart(7)} · ${useName(id)}${p.gpuProcs ? " · GPU" : ""}`).join("\n");
}
// Who has the graphics card open, from one sample ({id: [CPU %, MB, programs on the card, % of the
// card where the driver tells it]}). Under WSL it only tells who, so then no share is shown.
function gpuHolders(by) {
  return Object.entries(by || {}).filter(([, v]) => v[2]).sort((a, b) => (b[1][3] || 0) - (a[1][3] || 0))
    .map(([id, v]) => useName(id).replace(/^(.{35}).{2,}$/su, "$1…") + (v[3] != null ? ` (${Math.round(v[3])} %)` : ""));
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
async function loadUsage() { try { use = await FIRST.parts.get("usage")?.value ?? await (await fetch(`/api/usage?id=${encodeURIComponent(sid)}`)).json(); useDrawn(); } catch {} }
function useDrawn() { if (res) drawResources(); tl.headKey = ""; if (tl.lo !== null) paint();
  if (typeof tl !== "undefined" && tl.lo !== null && Date.now() - (uh.at || 0) > 20000) {  // the bands and the hover's tokens follow the samples
    uh.at = Date.now(); loadUseHist(tl.lo - 120).then(() => { resLines(); tl.headKey = ""; paint(); });
  }
}

// ---- Usage over time, in the Timeline: CPU and memory of this machine stacked by agent (each in
// its lane's colour, Claude Code itself and other work in greys). Samples every 10 s from the server (kept a day there, and saved over restarts); Overview
// asks for 1-minute averages. Tokens come per quarter of an hour, always for the whole session, for the hover (tokHour). ----
const uh = { pts: [], lastT: 0, tok: {}, cpus: 1, mem: 0, day: null, watts: [] };
const USE_GREY = { claude: "#8d8d93", other: "#c3c3c8", "other:rest": "#c3c3c8" };
// The groups in "other" get muted tones, in order of first sight; kept while the page is open. The
// seventh to twelfth have the first six tones striped. A group without load (it only has the
// graphics card open; its load is in the rest) needs none.
const OTHER_N = 6;  // --ot0..5 in orgchart.css
function greyOthers(by) {
  for (const [id, v] of Object.entries(by)) if (isOther(id) && !USE_GREY[id] && (v[0] || v[1])) {
    const n = Object.keys(USE_GREY).length - 3, tone = `var(--ot${n % OTHER_N})`;
    USE_GREY[id] = Math.floor(n / OTHER_N) % 2 ? `repeating-linear-gradient(45deg, ${tone} 0 3px, var(--card) 3px 5px)` : tone;
  }
}
async function loadUseHist(after, before) {
  if (uh.day !== tl.day) Object.assign(uh, { pts: [], lastT: 0, day: tl.day });  // Normal and Overview use other steps
  const live = !before, step = tl.day ? 60 : 0;
  const a = live && uh.lastT ? uh.lastT + 0.01 : after;
  try {
    if (live) uh.at = Date.now();
    const d = await (live && !uh.lastT ? first("usage", sid) : undefined) ?? await (await fetch(`/api/usage?id=${encodeURIComponent(sid)}&hist=1&after=${Math.max(0, a)}${before ? "&before=" + before : ""}${step ? "&step=" + step : ""}`)).json();
    if (d.cpus) { uh.cpus = d.cpus; uh.mem = d.memTotal || 0; }
    if (d.procHist?.length) {
      for (const p of d.procHist) greyOthers(p[1]);
      const have = new Set(uh.pts.map(p => p[0]));
      uh.pts = uh.pts.concat(d.procHist.filter(p => !have.has(p[0]) && !(step && p[0] >= d.now - step))).sort((x, y) => x[0] - y[0]);  // an unfinished minute waits
      uh.lastT = Math.max(uh.lastT, ...uh.pts.slice(-1).map(p => p[0]));
    }
    for (const [id, v] of Object.entries(d.agents || {})) uh.tok[id] = v.quarters || [];
  } catch {}
}
// Called from resLines(): this machine's CPU comes from the same 10 s samples as its agents' shares, so
// the strip and the popup agree (a check reads 1 s every 30 s); checks fill in where no sample is. With
// "This machine" hidden from the resources, the samples alone give its CPU and memory.
function localLoad(src) {
  uh.watts = (tl.res?.local?.points || []).filter(p => p[1]["GPU W"] != null).map(p => [p[0], p[1]["GPU W"]]);
  if (!uh.pts.length) return;
  const sum = (p, kind) => Object.values(p[1]).reduce((n, v) => n + bandVal(kind, v), 0), own = uh.pts.map(p => [p[0], { CPU: sum(p, "cpu") }]);
  const local = src.find(s => s.n === "local");
  if (!local) return void src.unshift({ n: "local", label: "This machine", machine: true, measure: {}, gap: 180, pts: uh.pts.map(p => [p[0], { CPU: sum(p, "cpu"), ...(uh.mem ? { Mem: sum(p, "mem") } : {}) }]) });
  let i = 0; const near = t => { while (i < own.length && own[i][0] < t - 60) i++; return i < own.length && own[i][0] <= t + 60; };
  const rest = local.pts.map(p => near(p[0]) ? [p[0], { ...p[1], CPU: undefined }] : p);
  local.cpu = own.concat(rest.filter(p => p[1].CPU != null)).sort((a, b) => a[0] - b[0]);
}
// One colour per agent, everywhere on the page (the icon's shape says the role): --ag0..--ag8 in
// orgchart.css, a light and a dark tone each. Given in start order from the timeline's list, which
// always holds every agent of the session; the lead has its own. An agent gets the colour that has
// been free longest, so agents at work at the same time share one only when all are taken. Kept in localStorage: an agent that is woken up
// again after it ended would otherwise shift the later ones at a reload.
const AG_N = 9;
let agOf = { sid: null, at: null, map: {} };  // map: id -> n; colour n % AG_N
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
function useType(id) { return id === "lead" ? "lead" : tl.by[id]?.type || lastData?.helpers?.find(h => h.id === id)?.type; }
const bandVal = (kind, v) => kind === "cpu" ? v[0] / uh.cpus : uh.mem ? v[1] * 1e6 / uh.mem * 100 : 0;  // % of the machine
const bandSample = t => {  // the sample nearest to t
  let lo = 0, hi = uh.pts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (uh.pts[m][0] < t) lo = m + 1; else hi = m; }
  return [uh.pts[lo - 1], uh.pts[lo]].filter(p => p && Math.abs(p[0] - t) < (tl.day ? 90 : 25)).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
};
// Rows under a strip's values, for this machine: who uses the CPU or memory at that moment, or who has
// the graphics card open. Each agent with its icon as in the column header.
const bandBadge = id => USE_GREY[id] ? `<span class="tile sm" style="background:${USE_GREY[id]}"></span>` : agentBadge({ id, type: useType(id) || "?" }, "sm");
function localRows(grp, t) {
  const kind = { CPU: "cpu", Mem: "mem" }[grp.k], p = bandSample(t); if (!grp.cols.some(c => c.n === "local")) return "";
  if (grp.k === "GPU") return gpuAt(p, t);
  if (!kind) return "";
  if (!p) return '<div class="muted" style="font-size:12px">Who used it: no sample at this time.</div>';
  const rows = Object.entries(p[1]).map(([id, v]) => [id, v, bandVal(kind, v)]).filter(r => r[2] >= 0.1).sort((a, b) => b[2] - a[2]);
  return `<div class="sm" style="margin-top:4px">This machine, by agent (estimate${kind === "cpu" ? `; % of all ${uh.cpus} cores` : ""}):</div>` +
    rows.map(([id, v, pc]) => `<div ${USE_GREY[id] ? "" : `data-use="${esc(id)}"`}>${fill("t-respop-row", { cls: "rrow", badge: bandBadge(id), name: useName(id), value: kind === "cpu" ? `${pc.toFixed(pc < 10 ? 1 : 0)} %` : `${MB(v[1] * 1e6)} · ${pc.toFixed(1)} %` })}</div>`).join("");
}
// "Tokens in that hour": for the hover of a bar or a stretch.
function tokHour(id, t) {
  const m = uh.tok[id]; if (!m) return "";
  const d = new Date(t * 1000); d.setMinutes(0, 0, 0); const h0 = d / 1000;  // the clock hour
  let n = 0; for (const [b, v] of m) if (b >= h0 && b < h0 + 3600) n += v;
  return n ? `${k(n)} tokens in ${clock(h0)}–${clock(h0 + 3600)}` : "";
}
