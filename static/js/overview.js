// Timeline Overview (zoom=day): the day's story on one screen. Each agent's work is summed up into
// stretches (one block per stretch of work, coloured by what it mostly did), the team's busyness
// is a heat strip in the time column, and the left column lists what happened: what the person
// said, helpers starting and finishing, failed calls and long waits.
// Classic scripts that share one global scope, loaded in order by orgchart.html (after timeline.js).
const GAPJOIN = 180, HEAT = 900, LONGWAIT = 60, ROWH = 16;
const KORDER = ["thinking", "read", "edit", "run", "talk", "ask"];
const kFmt = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n);
const tzOff = () => new Date().getTimezoneOffset() * 60;

// Everything the Overview draws, from the loaded segments: once per layout.
function dayModel(from) {
  const str = {}, tot = {}, heat = new Map(), tz = tzOff();
  for (const a of tl.agents) {
    const list = [], t = { active: 0, tools: 0, idle: 0 }; let cur = null;
    for (const s of a.segs || []) {
      if (s[1] < from) continue;
      const s0 = Math.max(s[0], from), d = s[1] - s0;
      if (s[2] === "idle") { t.idle += d; continue; }
      s[2] === "thinking" ? t.active += d : t.tools += d;
      for (let b = Math.floor((s0 - tz) / HEAT) * HEAT + tz; b < s[1]; b += HEAT) heat.set(b, (heat.get(b) || 0) + Math.min(s[1], b + HEAT) - Math.max(s0, b));
      if (!cur || s0 - cur.t1 > GAPJOIN) list.push(cur = { t0: s0, t1: s[1], mix: {}, calls: 0, fails: 0, longest: null });
      cur.t1 = Math.max(cur.t1, s[1]); cur.mix[s[2]] = (cur.mix[s[2]] || 0) + d;
      if (s[4]) { cur.calls++; if (!cur.longest || d > cur.longest[1] - cur.longest[0]) cur.longest = s; }
    }
    const errs = new Set((a.errs || []).map(e => e[1]));
    for (const e of a.errs || []) { const st = list.find(x => e[0] >= x.t0 - 1 && e[0] <= x.t1 + 1); if (st) st.fails++; }
    for (const st of list) st.dom = KORDER.reduce((b, k) => (st.mix[k] || 0) > (st.mix[b] || 0) ? k : b, "thinking");
    str[a.id] = list; tot[a.id] = t; a.errSet = errs;
  }
  tl.str = str; tl.tot = tot; tl.heat = heat;
  tl.dayEvents = dayEvents(from);
}

// What happened, for the left column: most important first when rows would overlap.
function dayEvents(from) {
  const ev = [], said = [...(tl.conv.lead || []), ...(tl.conv.call || [])].filter(it => it.t >= from && personSaid(it));  // typed to the lead and said on the call
  for (const it of said) ev.push({ t: it.t, kind: it.kind === "voice" ? "call" : "you", pri: 0, text: String(it.text || "").replace(/\s+/g, " ").trim(), full: it.text });
  const reports = new Map([...tl.msgs.values()].filter(m => m.kind === "report").map(m => [m.from, m]));
  for (const a of tl.agents) {
    if (a.id === "lead") continue;
    const nm = short(a.type), task = a.description || "";
    if (a.first >= from) ev.push({ t: a.first, kind: "start", pri: 1, agent: a.id, text: `${nm}: ${task}` });
    const r = reports.get(a.id);
    if (r && r.t >= from) ev.push({ t: r.t, kind: "report", pri: 2, agent: a.id, text: `${nm} reported${r.summary && r.summary !== "report" ? ": " + r.summary : ""}`, full: r.text });
    else if (a.done && a.last >= from) ev.push({ t: a.last, kind: "done", pri: 2, agent: a.id, text: `${nm} finished: ${task}` });
  }
  for (const a of tl.agents) {
    const byId = new Map((a.segs || []).filter(s => s[4]).map(s => [s[4], s]));
    for (const [t, id] of a.errs || []) if (t >= from) { const s = byId.get(id); ev.push({ t, kind: "fail", pri: 3, agent: a.id, text: `${nameOf(a)}: ${s?.[3] || "a tool call"} failed` }); }
    for (const s of a.segs || []) if (s[4] && s[2] !== "thinking" && s[2] !== "idle" && s[1] - s[0] >= LONGWAIT && s[0] >= from)
      ev.push({ t: s[0], kind: "wait", pri: 4, agent: a.id, text: `${nameOf(a)} waited ${dur(s[1] - s[0])}`, full: s[3] });
  }
  return ev;
}
const EV_ICON = { you: "●", call: "◐", start: "▶", report: "⚑", done: "✓", fail: "✕", wait: "⧗" };
const evIcon = k => `<i class="g">${EV_ICON[k]}</i>`;
const EV_WORD = { you: "You", call: "Said on the call", start: "Started", report: "Report", done: "Finished", fail: "Failed", wait: "Long wait" };

// The left column: one row per event where there is room; the rest join the nearest row as "+N".
function dayStory(box) {
  tl.cmap = []; tl.cels = []; box.style.paddingTop = "0";
  $("#tlctitle").textContent = "Today"; $("#tlcsub").textContent = `what happened since ${clock(tl.d0)}: what you said, helpers, failures, long waits`; $("#tlback").hidden = $("#tlprompt").hidden = true;
  box.style.height = $("#tlcols").offsetHeight + "px";  // starts level with the bars, so Y() holds here too (measuring it went wrong while the page was scrolled)
  $("#tlchat").scrollTop = 0;
  const ev = tl.dayEvents || [], rows = [];
  for (const e of [...ev].sort((a, b) => a.pri - b.pri || a.t - b.t)) {
    const y = Y(e.t);  // never above DTOP: the first row has its room
    let near = null, nd = Infinity;
    for (const r of rows) { const d = Math.abs(r.y - y); if (d < nd) { nd = d; near = r; } }
    if (near && nd < ROWH) near.more.push(e); else rows.push({ y, e, more: [] });
  }
  rows.sort((a, b) => a.y - b.y);
  tl.dayRows = rows;
  box.innerHTML = (rows.length ? "" : `<p class="muted">Nothing happened today yet.</p>`) + rows.map((r, i) => {
    const e = r.e, a = tl.by[e.agent];
    const icon = e.kind === "start" && a ? agentBadge(a, "sm") : evIcon(e.kind);
    return `<div class="dm ${e.kind}" data-r="${i}" style="top:${Math.round(r.y - ROWH / 2)}px">${icon}<span>${esc(e.text.slice(0, 140))}</span>${r.more.length ? `<b>+${r.more.length}</b>` : ""}</div>`;
  }).join("");
}
function storyPop(ev, r) {
  const pop = $("#tlpop"), all = [r.e, ...r.more].sort((a, b) => a.t - b.t);
  pop.classList.remove("seg", "pinned");
  pop.innerHTML = all.slice(0, 14).map(e => `<div class="evrow ${e.kind}"><span class="t">${clock(e.t)}</span> ${evIcon(e.kind)} <b>${EV_WORD[e.kind]}</b>` +
    (e.kind === "you" || e.kind === "call" || e.kind === "report" ? `<div class="md">${md(String(e.full || e.text).slice(0, 1500))}</div>` : ` · ${esc(e.text)}${e.full ? `<div class="cmd">${esc(e.full)}</div>` : ""}`) + `</div>`).join("") +
    (all.length > 14 ? `<div class="muted">and ${all.length - 14} more</div>` : "") + `<div class="hint">Click to see this moment in Normal.</div>`;
  pop.classList.add("show");
  const pw = pop.offsetWidth, ph = pop.offsetHeight; let x = ev.clientX + 16, y = ev.clientY + 14;
  if (x + pw > innerWidth - 8) x = ev.clientX - pw - 16; if (y + ph > innerHeight - 8) y = Math.max(8, innerHeight - ph - 8);
  pop.style.left = Math.max(8, x) + "px"; pop.style.top = y + "px";
}

// The blocks: one per stretch, the dominant kind's colour, a thin bar inside with the mix.
function paintStretches(g, G, off, Hv, vis, col, bx) {
  const BW = G.bw, line = cssVar("--line"), red = cssVar("--bad") || "#d33", hs = tl.hover?.type === "str" ? tl.hover : null;
  for (const a of tl.agents) {
    const k = tl.lanes[a.id]; if (k == null) continue;
    const x = bx(k), y0 = Y(Math.max(a.first, tl.d0)), y1 = Y(endOf(a)); if (!vis(y0, y1)) continue;
    if (k && (G.lx(k) + G.lw < G.lo || G.lx(k) > G.hi)) continue;  // scrolled out of view
    g.save(); if (k) { g.beginPath(); g.rect(G.lo, off, G.hi - G.lo, Hv); g.clip(); }
    g.fillStyle = line; g.fillRect(x + Math.floor(BW / 2), y0, 1, Math.max(1, y1 - y0));  // its lifetime
    (tl.str[a.id] || []).forEach((st, i) => {
      const s0 = Y(st.t0), h = Math.max(2, Y(st.t1) - s0); if (!vis(s0, s0 + h)) return;
      g.fillStyle = col[st.dom] || col.run; g.beginPath(); g.roundRect(x, s0, BW, h, Math.min(3, h / 2)); g.fill();
      if (h >= 8 && BW >= 9) {  // the mix, top to bottom in a fixed order, on the block's right edge
        const tot = Object.values(st.mix).reduce((n, v) => n + v, 0); let yy = s0 + 1;
        for (const kk of KORDER) { const v = st.mix[kk]; if (!v) continue; const hh = (h - 2) * v / tot; g.fillStyle = col[kk]; g.fillRect(x + BW - 4, yy, 3, hh); yy += hh; }
        g.fillStyle = "rgba(255,255,255,.55)"; g.fillRect(x + BW - 5, s0 + 1, 1, h - 2);
      }
      if (hs && hs.agent === a.id && hs.i === i) { g.strokeStyle = cssVar("--ink"); g.lineWidth = 1.5; g.strokeRect(x - 1, s0 - 1, BW + 2, h + 2); }
    });
    g.fillStyle = red;  // failed calls: a small red mark at the lane's left edge
    for (const [t] of a.errs || []) { if (t < tl.d0) continue; const y = Y(t); if (vis(y, y)) g.fillRect(x - 3, y - 1.5, 3, 3); }
    g.restore();
  }
}
// The heat strip: per 15 minutes, how many agents were busy on average (busy-seconds / 900), on an
// absolute square-root scale: 1 agent fully busy is about 0.6, 3 or more is full. A faint floor
// keeps quiet quarters visible; empty quarters are left blank.
function paintHeat(g, G, vis) {
  if (!tl.heat) return;
  const c = cssVar("--accent");
  g.fillStyle = c;
  for (const [b, v] of tl.heat) {
    const y0 = Y(b), y1 = Y(b + HEAT); if (!vis(y0, y1) || y1 - y0 < 0.5) continue;
    g.globalAlpha = 0.12 + 0.88 * Math.min(1, Math.sqrt(v / HEAT / 3)); g.fillRect(G.lanesR + 2, y0, 8, Math.max(0.8, y1 - y0 - 0.5));
  }
  g.globalAlpha = 1;
}
function heatHit(y) { const t = tAt(y), tz = tzOff(), b = Math.floor((t - tz) / HEAT) * HEAT + tz; return tl.heat?.has(b) ? { type: "heat", id: "h" + b, b } : null; }
function heatPop(ev, b) {
  const pop = $("#tlpop"), v = tl.heat.get(b) || 0; pop.classList.remove("seg");
  pop.innerHTML = `<div class="ph">${clock(b)}–${clock(b + HEAT)}</div><div>${(v / HEAT).toFixed(1)} agents busy on average (${dur(v)} of work added up).</div>`;
  pop.classList.add("show"); pop.style.left = Math.max(8, ev.clientX - pop.offsetWidth - 16) + "px"; pop.style.top = Math.min(innerHeight - pop.offsetHeight - 8, ev.clientY + 14) + "px";
}
function strHit(a, t, slack) {
  const list = tl.str?.[a.id] || []; const i = list.findIndex(st => st.t0 - slack <= t && st.t1 + slack >= t);
  return i < 0 ? null : { type: "str", agent: a.id, i, id: a.id + ":" + i };
}
function strPop(ev, h) {
  const a = tl.by[h.agent], st = tl.str[h.agent]?.[h.i]; if (!st) return;
  const pop = $("#tlpop"), tot = Object.values(st.mix).reduce((n, v) => n + v, 0);
  pop.classList.remove("seg", "pinned");
  pop.innerHTML = `<div class="ph">${agentBadge(a, "sm")}${esc(nameOf(a))} <span class="t">· ${clock(st.t0)}–${clock(st.t1)} · ${dur(st.t1 - st.t0)}</span></div>` +
    (a.description ? `<div class="sm">${esc(a.description)}</div>` : "") +
    KORDER.filter(k => st.mix[k] >= 1).map(k => `<div class="mixrow"><i style="background:var(--k-${k})"></i><span>${KLABEL[k]}</span><b>${dur(st.mix[k])}</b><em>${Math.round(100 * st.mix[k] / tot)}%</em></div>`).join("") +
    `<div class="sm">${st.calls} tool call${st.calls === 1 ? "" : "s"}${st.fails ? `, <span class="bad">${st.fails} failed</span>` : ""}${st.longest ? ` · longest ${dur(st.longest[1] - st.longest[0])}: ${esc(String(st.longest[3] || "").slice(0, 90))}` : ""}</div>` +
    (tokHour(a.id, st.t0) ? `<div class="sm">${tokHour(a.id, st.t0)}</div>` : "") +  // usage.js
    `<div class="hint">Click to see this stretch in Normal.</div>`;
  pop.classList.add("show");
  const pw = pop.offsetWidth, ph = pop.offsetHeight; let x = ev.clientX + 16, y = ev.clientY + 14;
  if (x + pw > innerWidth - 8) x = ev.clientX - pw - 16; if (y + ph > innerHeight - 8) y = Math.max(8, innerHeight - ph - 8);
  pop.style.left = Math.max(8, x) + "px"; pop.style.top = y + "px";
}
// Totals for a lane header: work split into thinking / tools / idle, and tokens (the count only where
// it fits in w px; the hover always has it).
function dayTotals(a, w) {
  const t = tl.tot?.[a.id]; if (!t) return { html: "", tip: "" };
  const all = Math.max(1, t.active + t.tools + t.idle), u = useOf(a.id)?.tokens;
  const tip = `Today: thinking ${dur(t.active)} · waiting on tools ${dur(t.tools)} · idle ${dur(t.idle)}${u ? ` · ${u.total.toLocaleString()} tokens (whole session)` : ""}`;
  const html = `<span class="tb"><i style="flex:${t.active / all};background:var(--k-thinking)"></i><i style="flex:${t.tools / all};background:var(--k-run)"></i><i style="flex:${t.idle / all};background:var(--track)"></i></span>${u && textFits(kFmt(u.total), 9, w) ? `<span class="tk">${kFmt(u.total)}</span>` : ""}`;
  return { html, tip };
}
$("#tlchat").addEventListener("mousemove", e => {
  if (!tl.day) return;
  const el = e.target.closest(".dm"), r = el ? tl.dayRows?.[+el.dataset.r] : null, ag = r?.e.agent || null;
  if (ag !== tl.storyAgent || (r?.e.kind === "you") !== (tl.dayHoverT != null)) { tl.storyAgent = ag; tl.dayHoverT = r && (r.e.kind === "you" || r.e.kind === "call") ? r.e.t : null; paint(); }
  if (!r) { $("#tlpop").classList.remove("show"); return; }
  storyPop(e, r);
});
$("#tlchat").addEventListener("mouseleave", () => { if (tl.day) { $("#tlpop").classList.remove("show"); tl.storyAgent = null; tl.dayHoverT = null; paint(); } });
$("#tlchat").addEventListener("click", e => { const el = tl.day && e.target.closest(".dm"); if (el) setDay(false, tl.dayRows[+el.dataset.r].e.t); });
