// Resources in the header: a strip with what goes up and down (measure "load": a group per machine or
// service) and, at the top right, a circle per budget (measure "budget": it only fills until a reset).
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
    if (m.gpuError && !(m.gpus || []).length) body += mm("GPU", null, "no data", m.gpuError);
    if (m.disk) body += mm("Disk", pctOf(m.disk.used, m.disk.total), `${Math.round(pctOf(m.disk.used, m.disk.total))}%`, `Disk ${m.disk.mount}: ${GB(m.disk.used)} used of ${GB(m.disk.total)}, ${GB(m.disk.free)} free`);
  } else if (d) {
    for (const x of (d.meters || []).filter(x => x.measure !== "budget")) {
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
  drawBudgets();
  box.innerHTML = res.sources.filter(s => s.measure !== "budget").map(resChip).join("") + (res.errors.length ? `<span class="rs bad" title="${esc(res.errors.join("\n"))}"><i class="dot bad"></i>resources.json has errors</span>` : "");
}
// ---- Budgets: a circle per source, a ring per limit, the widest limit outside ----
const BUD_RINGS = 3;
const budWhen = t => new Date(t * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const budSpan = s => s >= 2 * 86400 ? `${(s / 86400).toFixed(1)} days` : s >= 5400 ? `${Math.round(s / 3600)} hours` : `${Math.max(1, Math.round(s / 60))} min`;
// One limit: its percentage, how much of its period has passed, and what that means.
// ahead: more than 5 points over the time passed; over: nearly full, or so far ahead that it runs
// out before half of the period. Without a known period only the level counts.
function budOf(x, now) {
  const left = x.resetAt ? x.resetAt - now : null, old = left != null && left <= 0;  // old: from before the reset, so it says nothing now
  const p = !old && x.limit > 0 && x.used != null ? Math.max(0, x.used / x.limit * 100) : null;
  const gone = x.period && left != null && left > 0 && left <= x.period ? (1 - left / x.period) * 100 : null;
  const over = gone == null || p == null ? 0 : p - gone, state = p == null ? "none" : p >= 90 || (over > 15 && gone / p < .5) ? "over" : (gone == null ? p >= 75 : over > 5) ? "ahead" : "ok";
  let pace = "";
  if (old) pace = "It has reset; the new number is not in yet.";
  else if (p >= 100) pace = "Used up" + (left ? " until the reset." : ".");
  else if (gone != null && p > 0) {
    const passed = x.period - left, out = now + passed * (100 - p) / p;
    pace = out < x.resetAt ? `At this pace it runs out around ${budWhen(out)}, about ${budSpan(x.resetAt - out)} before the reset.` : `At this pace about ${Math.round(p / gone * 100)}% is used at the reset.`;
  }
  return { x, p, gone, left, old, state, pace };
}
// The rings to draw, outside first: the longest period, then as the source lists them. With more than
// fit, the most pressing ones; the hover lists all.
function budRings(s, now) {
  const all = (s.data?.meters || []).filter(x => x.measure === "budget").map(x => budOf(x, now))
    .sort((a, b) => (b.x.period || 1e12) - (a.x.period || 1e12));
  const rank = { over: 3, ahead: 2, ok: 1, none: 0 };
  const top = new Set([...all].sort((a, b) => rank[b.state] - rank[a.state] || (b.p || 0) - (a.p || 0)).slice(0, BUD_RINGS));
  return { all, drawn: all.filter(b => top.has(b)) };
}
function budSvg(rings, trouble) {
  const w = rings.length < 2 ? 4 : 3, R = 15 - w / 2;
  const ring = (b, i) => {
    const r = R - i * (w + 1.25), c = 2 * Math.PI * r, a = (b.gone ?? 0) / 100 * 2 * Math.PI, at = d => `${(16 + d * Math.sin(a)).toFixed(2)} ${(16 - d * Math.cos(a)).toFixed(2)}`;
    const line = `M${at(r - w / 2 - .4)}L${at(r + w / 2 + .4)}`;
    return `<g class="${b.state}"><circle class="t" cx="16" cy="16" r="${r}" stroke-width="${b.p == null ? 1.5 : w}"/>` +
      (b.p > 0 ? `<circle class="f" cx="16" cy="16" r="${r}" stroke-width="${w}" stroke-dasharray="${(Math.min(100, Math.max(1.5, b.p)) / 100 * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 16 16)"/>` : "") +
      (b.gone != null ? `<path class="h" d="${line}"/><path class="m" d="${line}"/>` : "") + "</g>";
  };
  return `<svg viewBox="0 0 32 32" aria-hidden="true">${(rings.length ? rings : [{ p: null, state: "none" }]).map(ring).join("")}</svg>${trouble ? `<i class="q ${trouble}">${trouble === "bad" ? "!" : "?"}</i>` : ""}`;
}
function budInfo(s) {
  const now = Date.now() / 1000, { all, drawn } = budRings(s, now), place = [[], [""], ["outer ring", "inner ring"], ["outer ring", "middle ring", "inner ring"]][drawn.length];
  const rows = all.map(b => {
    const x = b.x, name = x.label || s.label, i = drawn.indexOf(b), v = b.p == null ? (b.old || x.used == null ? "unknown" : `${num(x.used)}${x.unit ? " " + x.unit : ""}, limit unknown`) : `${Math.round(b.p)}% used`;
    const facts = [i < 0 ? "not drawn" : place[i], !b.old && x.unit !== "%" && x.limit > 0 && x.used != null && `${num(x.used)} of ${num(x.limit)}${x.unit ? " " + x.unit : ""}`, b.gone != null && `${Math.round(b.gone)}% of its time has passed`, x.note].filter(Boolean).join(" · ");
    const reset = b.left > 0 ? `Resets ${budWhen(x.resetAt)}, in ${budSpan(b.left)}.` : x.reset && !x.resetAt ? `Resets ${x.reset}.` : "";
    return { state: b.state, name: name[0].toUpperCase() + name.slice(1), v, facts, more: [reset, b.pace].filter(Boolean).join(" ") };
  });
  const foot = s.error ? `${s.error}${s.unapproved ? "" : s.answered ? ` · last answered ${ago(s.answered)}` : " · never answered"}` : s.data ? `${s.data.estimate ? `${s.data.note} · ` : ""}checked ${ago(s.answered)}` : "Waiting for the first check";
  return { rows, foot, drawn, trouble: s.error && !s.unapproved ? "bad" : s.error || !drawn.some(b => b.p != null) ? "wait" : "" };
}
let budShown = null;
function budPop(el) {
  budShown = el; const pop = $("#budpop"), s = el && res.sources.find(s => s.name === el.dataset.name);
  pop.hidden = !s; if (!s) return;
  const d = budInfo(s);
  pop.innerHTML = `<b>${esc(s.label)}</b>${d.rows.map(r => `<div class="r ${r.state}"><p><span>${esc(r.name)}</span><b>${esc(r.v)}</b></p>${r.facts ? `<p class="muted">${esc(r.facts)}</p>` : ""}${r.more ? `<p>${esc(r.more)}</p>` : ""}</div>`).join("")}<p class="ft${s.error ? " err" : ""}">${esc(d.foot)}</p>`;
  const a = el.getBoundingClientRect();
  pop.style.top = `${a.bottom + 8}px`; pop.style.left = `${Math.max(8, Math.min(a.right - pop.offsetWidth, document.documentElement.clientWidth - pop.offsetWidth - 8))}px`;
}
// Each circle's element stays while its content changes, so focus and hover survive an update.
function drawBudgets() {
  const box = $("#hbud"), list = res.sources.filter(s => s.measure === "budget"), old = new Map([...box.children].map(e => [e.dataset.name, e]));
  list.forEach((s, i) => {
    let el = old.get(s.name); old.delete(s.name);
    if (!el) {
      el = document.createElement("span"); el.className = "bud"; el.dataset.name = s.name; el.tabIndex = 0; el.setAttribute("role", "img");
      el.onpointerenter = el.onfocus = () => budPop(el);
      el.onpointerleave = el.onblur = () => { const f = document.activeElement; budPop(f?.classList.contains("bud") && f.matches(":focus-visible") ? f : null); };
      el.onkeydown = e => { if (e.key === "Escape") budPop(null); };
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
    const d = budInfo(s), svg = budSvg(d.drawn, d.trouble);
    if (el.drawn !== svg) { el.innerHTML = svg; el.drawn = svg; }
    el.classList.toggle("stale", !!s.error);
    el.setAttribute("aria-label", `${s.label}: ${[...d.rows.map(r => [r.name, r.v, r.facts, r.more].filter(Boolean).join(", ")), d.foot].join(". ")}`);
  });
  for (const el of old.values()) el.remove();
  if (budShown) budPop(budShown.isConnected ? budShown : null);
}
async function loadResources() { try { res = await first("resources") ?? await (await fetch("/api/resources")).json(); drawResources(); } catch {} }
setInterval(() => { if (res) drawResources(); }, 15000);  // keeps "checked 20s ago" current between updates
