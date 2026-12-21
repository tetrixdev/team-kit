// Resources cards above the chart (machines and services).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// ---- Resources: machines and services (resources.json; the server checks them and sends them here) ----
let res = null;
const GB = b => b >= 1e12 ? (b / 1e12).toFixed(1) + " TB" : b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + " GB" : Math.round(b / 1e6) + " MB";
const pctOf = (u, l) => l > 0 ? Math.max(0, Math.min(100, u / l * 100)) : null;
const num = v => Math.abs(v) >= 1e6 ? k(v) : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
function meter(label, p, value, tip) {
  const w = p == null ? 0 : p, cls = w >= 90 ? "full" : w >= 75 ? "hi" : "";
  return `<div class="meter" title="${esc(tip || `${label}: ${value}`)}"><span class="ml">${esc(label)}</span><span class="bar"><i class="${cls}" style="width:${w.toFixed(1)}%"></i></span><span class="mv">${esc(value)}</span></div>`;
}
function resCard(s) {
  const d = s.data, err = s.error, stale = !!err && !!d;
  const state = s.unapproved ? "wait" : err ? "bad" : d ? "ok" : "wait";
  const who = [s.origin === "built-in" ? "built in" : `${s.origin} file`, s.addedBy && `added by ${s.addedBy}`, s.addedAt && s.addedAt.slice(0, 10)].filter(Boolean).join(" · ");
  const tip = [s.label, s.ssh, s.note, who, s.file].filter(Boolean).join("\n");
  let body = "", host = s.ssh || (s.kind === "machine" ? d?.host || "" : "");
  if (d && s.kind === "machine") {
    const m = d;
    if (m.cpu != null || m.load) body += meter("CPU", m.cpu, m.cpu != null ? `${Math.round(m.cpu)}%` : "–", `CPU ${m.cpu ?? "?"}% over 1 s · load ${m.load ? m.load.join(" ") : "?"} · ${m.cpus || "?"} cores`);
    if (m.mem) body += meter("Mem", pctOf(m.mem.used, m.mem.total), `${GB(m.mem.used)} / ${GB(m.mem.total)}`);
    (m.gpus || []).forEach((g, i) => {
      const n = m.gpus.length > 1 ? `GPU${i}` : "GPU";
      body += meter(n, g.util, `${Math.round(g.util)}% · ${(g.memUsed / 1024).toFixed(1)}/${(g.memTotal / 1024).toFixed(0)} GB`, `${g.name}: ${g.util}% busy, memory ${Math.round(g.memUsed)} of ${Math.round(g.memTotal)} MiB`);
    });
    if (m.disk) body += meter("Disk", pctOf(m.disk.used, m.disk.total), `${GB(m.disk.free)} free`, `Disk ${m.disk.mount}: ${GB(m.disk.used)} used of ${GB(m.disk.total)}, ${GB(m.disk.free)} free`);
  } else if (d) {
    for (const x of d.meters || []) {
      const p = x.limit ? pctOf(x.used ?? 0, x.limit) : null;
      const v = x.unit === "%" && x.limit === 100 ? `${Math.round(x.used)}%` : x.used == null ? "–" : `${num(x.used)}${x.limit ? " / " + num(x.limit) : ""}${x.unit ? " " + x.unit : ""}`;
      const lab = x.label || s.label;
      const when = [x.note, x.reset && "resets " + x.reset.replace(/\s*\([^)]*\)\s*$/, "")].filter(Boolean).join(" · ");
      body += `<div class="meter" title="${esc([lab, v, x.note, x.reset && "resets " + x.reset].filter(Boolean).join(" · "))}"><span class="ml">${esc(lab)}</span><span class="mv">${esc(v)}</span>${p != null ? `<span class="bar"><i class="${p >= 90 ? "full" : p >= 75 ? "hi" : ""}" style="width:${p.toFixed(1)}%"></i></span>` : ""}${when ? `<span class="rs">${esc(when)}</span>` : ""}</div>`;
    }
  }
  if (d && d.more) body += `<div class="rf">+${d.more} more (only the first ${d.meters.length} are shown)</div>`;
  const foot = s.unapproved ? `<div class="rf" style="white-space:normal" title="${esc(err)}">${esc(err)}</div>`
    : err ? `<div class="rerr" title="${esc(err)}">${esc(err)}</div><div class="rf">${s.answered ? `last answered ${ago(s.answered)}` : "never answered"}</div>`
    : d ? `${d.estimate && d.note ? `<div class="rerr" style="color:var(--idle)" title="${esc(d.note)}">${esc(d.note)}</div>` : ""}<div class="rf">${d.estimate ? "estimate · " : ""}${s.kind === "machine" && d.load ? `load ${d.load[0]} · ${d.cpus || "?"} cores · ` : ""}checked ${ago(s.answered)}</div>`
    : `<div class="rf">${s.running ? "checking…" : "waiting for the first check"}</div>`;
  return `<div class="res ${s.kind === "machine" ? "" : "svc"} ${stale ? "stale" : ""}" ${s.unapproved ? 'style="opacity:.6;border-style:dashed"' : ""} title="${esc(tip)}"><div class="rt"><i class="dot ${state}"></i><b>${esc(s.label)}</b><span class="h">${esc(host)}</span></div>${body}${foot}</div>`;
}
function drawResources() {
  const box = $("#resources"); if (!res) return;
  const n = res.sources.length, bad = res.sources.filter(s => s.error && !s.unapproved).length, wait = res.sources.filter(s => s.unapproved).length;
  box.innerHTML = `<div class="res-head">Resources <span class="muted">${n} source${n === 1 ? "" : "s"}${bad ? ` · ${bad} not answering` : ""}${wait ? ` · ${wait} waiting for approval` : ""}</span></div>
    ${res.errors.length ? `<div class="errbox">${res.errors.map(esc).join("<br>")}</div>` : ""}
    <div class="res-grid">${res.sources.map(resCard).join("")}</div>`;
}
async function loadResources() { try { res = await (await fetch("/api/resources")).json(); drawResources(); } catch {} }
setInterval(() => { if (res) drawResources(); }, 15000);  // keeps "checked 20s ago" current between updates
