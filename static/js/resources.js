// Resources: a compact strip in the header, a group per machine or service.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// ---- Resources: machines and services (resources.json; the server checks them and sends them here) ----
let res = null;
const GB = b => b >= 1e12 ? (b / 1e12).toFixed(1) + " TB" : b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + " GB" : Math.round(b / 1e6) + " MB";
const pctOf = (u, l) => l > 0 ? Math.max(0, Math.min(100, u / l * 100)) : null;
const num = v => Math.abs(v) >= 1e6 ? k(v) : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
// One small meter: label, a thin bar, the value; its own hover text.
function mm(label, p, value, tip) {
  const w = p == null ? null : Math.max(0, Math.min(100, p)), cls = w >= 90 ? "full" : w >= 75 ? "hi" : "";
  return `<span class="mm ${cls}" title="${esc(tip || `${label}: ${value}`)}"><span class="l">${esc(label)}</span>${w != null ? `<span class="b"><i style="width:${w.toFixed(1)}%"></i></span>` : ""}<span class="v">${esc(value)}</span></span>`;
}
// A source (a machine or a service) as one compact group in the header strip.
function resChip(s) {
  const d = s.data, err = s.error, state = s.unapproved ? "wait" : err ? "bad" : d ? "ok" : "wait";
  const who = [s.origin === "built-in" ? "built in" : `${s.origin} file`, s.addedBy && `added by ${s.addedBy}`, s.addedAt && s.addedAt.slice(0, 10)].filter(Boolean).join(" · ");
  const when = s.unapproved ? err : err ? `${err}\n${s.answered ? `last answered ${ago(s.answered)}` : "never answered"}` : d ? `${d.estimate ? "estimate · " : ""}checked ${ago(s.answered)}` : (s.running ? "checking…" : "waiting for the first check");
  const tip = [s.label, s.ssh, s.note, who, when].filter(Boolean).join("\n") + (s.name === "local" && !s.ssh ? byAgentTip() : "");
  let body = "";
  if (d && s.kind === "machine") {
    const m = d;
    if (m.cpu != null) body += mm("CPU", m.cpu, `${Math.round(m.cpu)}%`, `CPU ${m.cpu}% over 1 s · load ${m.load ? m.load.join(" ") : "?"} · ${m.cpus || "?"} cores`);
    if (m.mem) body += mm("Mem", pctOf(m.mem.used, m.mem.total), `${Math.round(pctOf(m.mem.used, m.mem.total))}%`, `Memory ${GB(m.mem.used)} of ${GB(m.mem.total)}`);
    (m.gpus || []).forEach((g, i) => body += mm(m.gpus.length > 1 ? `GPU${i}` : "GPU", g.util, `${Math.round(g.util)}%${g.watts != null ? ` · ${Math.round(g.watts)} W` : ""}`, `${g.name}: ${g.util}% busy${g.watts != null ? `, drawing ${Math.round(g.watts)} W (the % alone misleads: at a low clock speed a light load reads high)` : ""}, memory ${Math.round(g.memUsed)} of ${Math.round(g.memTotal)} MiB${s.name === "local" && !s.ssh ? gpuHoldersTip() : ""}`));
    if (m.disk) body += mm("Disk", pctOf(m.disk.used, m.disk.total), `${Math.round(pctOf(m.disk.used, m.disk.total))}%`, `Disk ${m.disk.mount}: ${GB(m.disk.used)} used of ${GB(m.disk.total)}, ${GB(m.disk.free)} free`);
  } else if (d) {
    for (const x of d.meters || []) {
      const p = x.limit ? pctOf(x.used ?? 0, x.limit) : null, lab = x.label && x.label !== s.label ? x.label : "";
      const v = x.unit === "%" && x.limit === 100 ? `${Math.round(x.used)}%` : x.used == null ? "–" : `${num(x.used)}${x.limit ? " / " + num(x.limit) : ""}${x.unit ? " " + x.unit : ""}`;
      const reset = x.reset ? x.reset.replace(/\s*\([^)]*\)\s*$/, "") : "";
      body += mm(lab, p, v + (reset ? ` · ${reset}` : ""), [lab || s.label, v, x.note, x.reset && "resets " + x.reset].filter(Boolean).join(" · "));
    }
  }
  if (!body) body = `<span class="mm"><span class="v">${esc(err ? "not answering" : s.unapproved ? "waiting for approval" : "checking…")}</span></span>`;
  return `<span class="rs ${state}" title="${esc(tip)}"><i class="dot ${state}"></i><b>${esc(s.label)}</b>${body}</span>`;
}
function drawResources() {
  const box = $("#hres"); if (!res) return;
  box.innerHTML = res.sources.map(resChip).join("") + (res.errors.length ? `<span class="rs bad" title="${esc(res.errors.join("\n"))}"><i class="dot bad"></i>resources.json has errors</span>` : "");
}
async function loadResources() { try { res = await (await fetch("/api/resources")).json(); drawResources(); } catch {} }
setInterval(() => { if (res) drawResources(); }, 15000);  // keeps "checked 20s ago" current between updates
