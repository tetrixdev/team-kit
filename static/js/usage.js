// Usage per agent: Claude tokens (exact, summed from each agent's log) and the processes on this
// machine (an estimate: matched to an agent by the command it ran or its working folder).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
let use = null;  // what /api/usage or the live 'usage' event said last
const useOf = id => use?.agents?.[id] || null;
const procOf = id => use?.procs?.agents?.[id] || null;
const MB = b => b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : Math.round(b / 1e6) + " MB";
const cpuText = c => c >= 10 ? `${Math.round(c)}%` : `${c.toFixed(1)}%`;

function useName(id) {
  if (id === "lead") return "Lead";
  if (id === "claude") return "Claude Code itself";
  if (id === "other") return "other (not this team)";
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
async function loadUsage() { try { use = await (await fetch(`/api/usage?id=${encodeURIComponent(sid)}`)).json(); useDrawn(); } catch {} }
function useDrawn() { if (lastData && mode !== "timeline") render(lastData); if (res) drawResources(); if (typeof tl !== "undefined") tl.headKey = ""; }
