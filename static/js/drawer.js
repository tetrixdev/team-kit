// The side drawer: an agent's conversation, the role instructions.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
const opened = new Set();  // runs and calls the person opened; kept across live updates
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

function itemHtml(m) {
  if (m.kind === "tools") {
    const key = "r:" + m.key, open = opened.has(key) || m.calls.length === 1 && opened.has("c:" + m.calls[0].id);
    if (m.calls.length === 1) {  // one call has no list: the row is the call
      return `<div class="run">${callRow(m.calls[0])}</div>`.replace('class="call', 'class="call solo');
    }
    return `<div class="run ${open ? "open" : ""}"><button data-toggle="${esc(key)}">${chev}<span class="label">${runLabel(m)}</span></button>
      ${open ? `<div class="calls">${m.calls.map(callRow).join("")}</div>` : ""}</div>`;
  }
  if (m.kind === "note") return `<div class="note">${m.detail ? `<details><summary>${esc(m.text)}</summary><pre>${esc(m.detail)}</pre></details>` : esc(m.text)}</div>`;
  if (m.kind === "voice") return `<div class="msg voice"><span class="who">${esc(m.who)}</span>${esc(m.text)}</div>`;
  return `<div class="msg ${m.kind}">${m.kind === "assistant" ? "" : '<span class="who">You</span>'}<div class="md">${md(m.text)}</div></div>`;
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
    (d.items || []).map(itemHtml).join("");
  if (scroll || atBottom) body.scrollTop = body.scrollHeight;
}

document.addEventListener("click", e => {
  const tg = e.target.closest("[data-toggle]");
  if (!tg) return;
  const k = tg.dataset.toggle;
  opened.has(k) ? opened.delete(k) : opened.add(k);
  e.stopPropagation();
  if (mode !== "timeline") return drawConversation(false);
  const t = tAt(refY()), pin = tl.pinned; layout(); if (!pin) scrollToY(Y(t));
}, true);

document.addEventListener("click", e => {
  const c = e.target.closest("[data-agent]");
  if (!c) return;
  if (mode === "timeline") { auto = false; tlShow(c.dataset.agent); return; }
  auto = false; openAgent = c.dataset.agent; $("#drawer").classList.add("open"); closeLabel();
  loadConversation(openAgent); if (lastData) render(lastData);
});
$("#call").onclick = () => { if (mode === "timeline") { auto = false; return tlShow("call"); } auto = false; openAgent = "call"; $("#drawer").classList.add("open"); closeLabel(); loadConversation("call", true); };
// The header's height, so the timeline's sticky rows start under it.
const headH = () => document.documentElement.style.setProperty("--hh", $("header").offsetHeight + "px");
new ResizeObserver(headH).observe($("header"));
// In the timeline the column stays: its button goes back to following the lead or the call.
// (In the timeline the drawer only opens over the page for role instructions; its chat column has its own Back button.)
function closeLabel() { const b = $("#close"); b.textContent = "Close"; b.hidden = false; }
$("#close").onclick = () => {
  if (mode === "timeline") { $("#drawer").classList.remove("open"); return; }
  auto = false; openAgent = null; $("#drawer").classList.remove("open"); if (lastData) render(lastData);
};
$("#sessions").onchange = e => { sid = e.target.value; const p = new URLSearchParams(location.search); p.set("id", sid); history.replaceState(null, "", "?" + p); tlReset(); loadIcons().then(refresh); openAgent = null; $("#drawer").classList.remove("open"); refresh(); connect(); };

// ---- Role instructions in the drawer ----
async function openPrompt(role) {
  auto = false; openAgent = null; $("#drawer").classList.add("open"); closeLabel();
  $("#drawer").classList.toggle("over", $("#setup").classList.contains("open"));
  $("#dtitle").textContent = role === "lead" ? "Lead instructions" : `${short(role)} instructions`; $("#dsub").textContent = "loading…"; $("#dbody").innerHTML = "";
  const d = await (await fetch(`/api/prompt?id=${encodeURIComponent(sid)}&role=${encodeURIComponent(role)}`)).json();
  $("#dsub").textContent = d.error || d.source || "";
  $("#dbody").innerHTML = d.error ? "" : `<div id="addsbox"></div><div class="plugin-head">The plugin's instructions</div><div class="msg md">${md(d.text)}</div>`;
  $("#dbody").scrollTop = 0;
  if (!d.error) drawAdditions(role, $("#addsbox"));
  if (lastData) render(lastData);
}
document.addEventListener("click", e => {
  const p = e.target.closest("[data-prompt]");
  if (!p) return;
  e.stopPropagation(); openPrompt(p.dataset.prompt);
}, true);
document.addEventListener("keydown", e => { const p = e.target.closest?.("[data-prompt]"); if (p && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openPrompt(p.dataset.prompt); } });

