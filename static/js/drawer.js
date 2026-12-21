// The side drawer: an agent's conversation, the role instructions.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
const opened = new Set();  // runs and calls the person opened; kept across live updates
// A note's <details> the person opened, by the row's time and text, so a live redraw keeps it open.
const detKey = m => "d:" + (m.t ?? m.time ?? "") + ":" + (m.text || "").slice(0, 60);
const detAttr = m => { const k = detKey(m); return ` data-open="${esc(k)}"${opened.has(k) ? " open" : ""}`; };
const chev = '<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>';

function runLabel(r) {
  const n = r.calls.length, own = n - r.helpers;
  if (r.running) return esc(r.calls.find(c => c.result === null)?.title || r.calls[n - 1].title) + " …";
  const aside = r.failed ? ` <span class="bad">(${r.failed} failed)</span>` : "";
  if (n === 1) return esc(r.calls[0].title) + aside;
  const parts = [own ? `${own} tool call${own === 1 ? "" : "s"}${aside}` : "", r.helpers ? `${r.helpers} helper${r.helpers === 1 ? "" : "s"}` : ""];
  return parts.filter(Boolean).join(" · ");
}

function callRow(c) {
  const key = "c:" + c.id, open = opened.has(key);
  return `<div class="call ${open ? "open" : ""}"><button data-toggle="${esc(key)}">${chev}<span class="label ${c.error ? "bad" : ""}">${esc(c.title)}</span>${c.result === null ? '<span class="tag">running</span>' : ""}</button>
    ${open ? `<div class="pane">
      ${c.helper ? `<button class="link" data-agent="${esc(c.helper)}">Open this helper's conversation →</button>` : ""}
      <pre>${esc(c.input)}</pre>${c.result !== null ? `<pre class="${c.error ? "err" : ""}">${esc(c.result)}</pre>` : ""}</div>` : ""}</div>`;
}

// Who speaks in a chat row: "you" (the person, typed or aloud on a call), "claude" (the agent's own
// words, typed or aloud), "sys" (rows Claude Code writes in the person's place), null (tools, notes).
function speaker(m) {
  if (m.kind === "voice") return /^user/i.test(m.who) ? "you" : "claude";
  if (m.kind === "user") return personSaid(m) ? "you" : "sys";
  return m.kind === "assistant" ? "claude" : null;
}
const fi = (code, cls = "") => `<i class="fi ${cls}" aria-hidden="true">&#x${code};</i>`;  // a Font Awesome solid glyph
// The two sides of a conversation: in the lead's chat (and the call) the person and Claude; in a
// helper's chat the lead (who briefs it) and the helper. ink: the speaker's own colour, for the bubble,
// the line to the bars and the highlight.
function sides(src) {
  const h = src && src !== "lead" && src !== "call" ? lastData?.helpers?.find(x => x.id === src) : null;
  if (!h) return { you: { name: "You", ink: "var(--you)", av: `<span class="av you">${fi("f007")}</span>` }, claude: { name: "Claude", ink: agentInk("lead"), av: badge("lead", "L", "av") } };
  const n = short(h.type || "helper");
  return { you: { name: "Lead", ink: agentInk("lead"), av: badge("lead", "L", "av") }, claude: { name: n, ink: agentInk(h.id), av: badge(h.type, n.slice(0, 1).toUpperCase(), "av", agentInk(h.id)) } };
}
// A message between agents: one quiet line, its full text on a click. The text is only turned into
// HTML once the row is opened (amBody): a day has hundreds of them, up to 30,000 characters each.
const amAgent = id => tl.by[id] || { id, type: "?" };
const amLine = m => (m.kind !== "report" && m.summary.trim()) || (m.text.split("\n").map(l => l.replace(/^[#>\s-]+|\*\*|`/g, "").trim()).find(Boolean) || "(no text)").slice(0, 200);
function amBody(m) {
  const links = [m.from, m.to].filter(id => id !== "lead" && id !== tl.src && tl.by[id]);
  return `<div class="md">${md(m.text)}</div>${links.map(id => `<button type="button" class="link" data-agent="${esc(id)}">Open ${esc(nameOf(tl.by[id]))}'s chat →</button>`).join("")}`;
}
function amHtml(m) {
  const A = amAgent(m.from), B = amAgent(m.to), key = "m:" + m.id, open = opened.has(key);
  const what = { start: "started it", report: "report" }[m.kind] || "message";
  return `<details class="am" data-open="${esc(key)}" data-am="${esc(m.id)}"${open ? " open" : ""}><summary title="${esc(`${nameOf(A)} → ${nameOf(B)} · ${what}${m.failed ? " · not delivered" : ""}`)}">${agentBadge(A)}<span class="ar">→</span>${agentBadge(B)}<span class="sm${m.failed ? " bad" : ""}">${esc(amLine(m))}</span><time>${clock(m.t)}</time></summary><div class="amb">${open ? amBody(m) : ""}</div></details>`;
}
// One row. prev is the speaker of the message before (tools and notes between keep a run together):
// a run of messages from one speaker shows its name, logo and time once.
function itemHtml(m, prev = null, S = sides()) {
  if (m.kind === "tools") {
    const key = "r:" + m.key, open = opened.has(key) || m.calls.length === 1 && opened.has("c:" + m.calls[0].id);
    if (m.calls.length === 1) {  // one call has no list: the row is the call
      return `<div class="run">${callRow(m.calls[0])}</div>`.replace('class="call', 'class="call solo');
    }
    return `<div class="run ${open ? "open" : ""}"><button data-toggle="${esc(key)}">${chev}<span class="label">${runLabel(m)}</span></button>
      ${open ? `<div class="calls">${m.calls.map(callRow).join("")}</div>` : ""}</div>`;
  }
  if (m.kind === "agentmsg") return amHtml(m.m);
  if (m.kind === "note") return `<div class="note">${m.detail ? `<details${detAttr(m)}><summary>${esc(m.text)}</summary><pre>${esc(m.detail)}</pre></details>` : esc(m.text)}</div>`;
  const who = speaker(m), voice = m.kind === "voice", t = m.t ? clock(+m.t) : "";
  if (who === "sys") return `<div class="note sys"><details${detAttr(m)}><summary>${esc((m.text || "").replace(/<[^>]*>/g, " ").trim().slice(0, 80))}</summary><div class="md">${md(m.text)}</div></details></div>`;
  const s = S[who], cont = prev === who + (voice ? "v" : "");
  const hd = `<div class="hd">${s.av}<b>${esc(s.name)}</b>${voice ? `<span class="mic" title="said aloud on the call">${fi("f130")}</span>` : ""}<time>${t}</time></div>`;
  return `<div class="msg ${who} ${voice ? "voice" : ""} ${cont ? "cont" : ""}" style="--who:${s.ink}" title="${esc(t)}">${cont ? "" : hd}<div class="md">${voice ? esc(m.text) : md(m.text)}</div></div>`;
}
// Rows for a list of items, with the grouping above. wrap(html, i) may wrap each row.
function chatHtml(items, src, wrap = h => h) {
  const S = sides(src); let prev = null;
  return items.map((m, i) => {
    const h = wrap(itemHtml(m, prev, S), i), w = speaker(m);
    if (w === "you" || w === "claude") prev = w + (m.kind === "voice" ? "v" : ""); else if (w === "sys") prev = null;
    return h;
  }).join("");
}

let convo = null;
async function loadConversation(agent, scroll = true) {
  const d = await (await fetch(`/api/conversation?id=${encodeURIComponent(sid)}&agent=${encodeURIComponent(agent)}`)).json();
  convo = d;
  const h = lastData?.helpers.find(x => x.id === agent);
  $("#dtitle").textContent = agent === "lead" ? "Lead" : agent === "call" ? "Voice call" : (h?.description || agent);
  $("#dsub").textContent = agent === "lead" ? "main conversation" : agent === "call" ? (lastData?.call?.open ? "open now · what was said aloud" : "ended · what was said aloud") : `${h?.type} · ${h?.status} · ${h?.model || ""}`;
  drawConversation(scroll);
}

function drawConversation(scroll = false) {
  const body = $("#dbody"), d = convo || {items: []};
  const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
  body.innerHTML = (d.total > d.items.length ? `<p class="muted">Showing the last ${d.items.length} of ${d.total} entries.</p>` : "") +
    chatHtml(d.items || [], openAgent);
  if (scroll || atBottom) body.scrollTop = body.scrollHeight;
}

document.addEventListener("click", e => {
  const tg = e.target.closest("[data-toggle]");
  if (!tg) return;
  const k = tg.dataset.toggle;
  holdClicked(tg);
  opened.has(k) ? opened.delete(k) : opened.add(k);
  e.stopPropagation();
  if (e.target.closest("#drawer")) return drawConversation(false);
  layout();  // the clicked row stays where it is (holdRow)
  if (opened.has(k)) revealOpened();
}, true);

// A <details> opened or closed (toggle does not bubble, so caught on the way down): remembered for
// redraws; in the timeline's chat the rows moved, so they are measured again and the bars recoupled.
document.addEventListener("toggle", e => {
  const d = e.target; if (!(d instanceof HTMLDetailsElement) || !d.dataset.open) return;
  if (d.open && d.dataset.am) { const b = d.querySelector(".amb"), m = tl.msgs.get(d.dataset.am); if (m && !b.innerHTML) b.innerHTML = amBody(m); }
  d.open ? opened.add(d.dataset.open) : opened.delete(d.dataset.open);
  if (!d.closest("#tlchat")) return;
  chatReflowed();
  if (tl.keep?.fresh === d.dataset.open) { tl.keep.fresh = null; if (d.open) revealOpened(); }  // clicked, not opened again by a redraw
}, true);

document.addEventListener("click", e => {
  const c = e.target.closest("[data-agent]");
  if (!c) return;
  if (c.closest("#drawer")) { openAgent = c.dataset.agent; closeLabel(); loadConversation(openAgent); return; }  // a helper's link in the drawer: its conversation there
  auto = false;
  if (tl.day && tl.lo !== null) { const a = tl.by[c.dataset.agent]; setDay(false, a?.done ? endOf(a) : null); }  // the Overview's chat column holds the day's story: to the timeline first, at its last work
  tlShow(c.dataset.agent);
});
$("#call").onclick = () => { auto = false; tlShow("call"); };
// The header's height, so the timeline's sticky rows start under it.
const headH = () => document.documentElement.style.setProperty("--hh", $("header").offsetHeight + "px");
new ResizeObserver(headH).observe($("header"));
// In the timeline the column stays: its button goes back to following the lead or the call.
// (In the timeline the drawer only opens over the page for role instructions; its chat column has its own Back button.)
function closeLabel() { const b = $("#close"); b.textContent = "Close"; b.hidden = false; }
$("#close").onclick = () => { openAgent = null; $("#drawer").classList.remove("open"); };
$("#sessions").onchange = e => { sid = e.target.value; const p = new URLSearchParams(location.search); p.set("id", sid); history.replaceState(null, "", "?" + p); tlReset(); loadIcons().then(refresh); openAgent = null; $("#drawer").classList.remove("open"); refresh(); connect(); };

// ---- Role instructions in the drawer ----
async function openPrompt(role) {
  openAgent = null; $("#drawer").classList.add("open"); closeLabel();
  $("#drawer").classList.toggle("over", $("#setup").classList.contains("open"));
  $("#dtitle").textContent = role === "lead" ? "Lead instructions" : `${short(role)} instructions`; $("#dsub").textContent = "loading…"; $("#dbody").innerHTML = "";
  const d = await (await fetch(`/api/prompt?id=${encodeURIComponent(sid)}&role=${encodeURIComponent(role)}`)).json();
  $("#dsub").textContent = d.error || d.source || "";
  $("#dbody").innerHTML = d.error ? "" : `<div id="addsbox"></div><div class="plugin-head">The plugin's instructions</div><div class="msg md">${md(d.text)}</div>`;
  $("#dbody").scrollTop = 0;
  if (!d.error) drawAdditions(role, $("#addsbox"));
}
document.addEventListener("click", e => {
  const p = e.target.closest("[data-prompt]");
  if (!p) return;
  e.stopPropagation(); openPrompt(p.dataset.prompt);
}, true);
document.addEventListener("keydown", e => { const p = e.target.closest?.("[data-prompt]"); if (p && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openPrompt(p.dataset.prompt); } });
// A focused column header: Enter or Space shows its agent's chat, as a click does.
document.addEventListener("keydown", e => { const l = e.target.closest?.(".lh[data-agent]"); if (l && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); l.click(); } });

