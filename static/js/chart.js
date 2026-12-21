// Chart view: sessions list, the org chart cards, refresh and the live connection.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
async function loadSessions() {
  const list = await (await fetch("/api/sessions")).json();
  if (!sid && list.length) sid = list[0].id;
  $("#sessions").innerHTML = list.map(s =>
    `<option value="${esc(s.id)}" ${s.id === sid ? "selected" : ""}>${esc(s.project.replace(/^-/, "/").replace(/-/g, "/"))} · ${esc(s.id.slice(0,8))} · ${ago(s.mtime)}</option>`).join("");
}

function helperCard(h) {
  return `<div class="card ${h.status} ${openAgent === h.id ? "selected" : ""}" data-agent="${esc(h.id)}">
    <div class="top"><i class="dot"></i>${badge(h.type, short(h.type).slice(0, 1).toUpperCase(), "sm")}<span class="name">${esc(h.description || short(h.type))}</span></div>
    <div class="step">${esc(h.lastStep || "")}</div>
    <div class="meta"><span>${esc(h.status)}</span><span>${ago(h.last)}</span><span>${h.steps} steps</span><span>${k(h.outTokens)} out</span></div>
  </div>`;
}

function render(d) {
  if (d.error) { $("#chart").innerHTML = `<div class="err">${esc(d.error)}</div>`; return; }
  const L = d.lead;
  $("#sub").textContent = `session ${d.session.id.slice(0,8)} · ${L.cwd || ""}`;
  const leadStatus = L.last && Date.now()/1000 - L.last < 120 ? "working" : "idle";
  const byType = {};
  d.helpers.forEach(h => (byType[h.type] ||= []).push(h));
  const used = d.roles.filter(r => byType[r.type]?.length), bench = d.roles.filter(r => !byType[r.type]?.length);
  $("#chart").innerHTML = `
    <div class="card lead ${leadStatus} ${openAgent === "lead" ? "selected" : ""}" data-agent="lead">
      <div class="top"><i class="dot"></i>${badge("lead", "L", "sm")}<span class="name">Lead</span><span class="muted" style="margin-left:auto;font-size:12px">${esc(d.title || "")}</span></div>
      <div class="desc">${esc(L.ask)}</div>
      <div class="step">${esc(L.lastStep || "")}</div>
      <div class="meta"><span>${ago(L.last)}</span><span>${L.steps} steps</span><span>${k(L.context)} context</span><span>${d.helpers.length} helpers</span><button class="link" type="button" data-prompt="lead" style="margin-left:auto">Lead instructions</button></div>
    </div>
    <div class="vline"></div>
    <div class="roles">${used.length ? "" : `<div class="muted">No helpers started in this session yet.</div>`}${used.map(r => {
      const hs = byType[r.type] || [];
      const active = hs.filter(h => h.status !== "done").length;
      return `<div class="role ${hs.length ? "" : "empty"}">
        <div class="role-head" data-prompt="${esc(r.type)}" role="button" tabindex="0" title="Read this role's instructions">
          <div class="name">${esc(short(r.name))}</div>
          <div class="desc">${esc(r.description)}</div>
          <div class="count">${hs.length ? `${active} active · ${hs.length} total` : "none started"}</div>
        </div>
        ${hs.length ? `<div class="instances">${hs.map(helperCard).join("")}</div>` : ""}
      </div>`; }).join("")}
    </div>
    ${bench.length ? `<div class="bench"><span class="muted">Not started:</span>${bench.map(r => `<span class="chip" title="${esc(r.description)}">${esc(short(r.name))}</span>`).join("")}</div>` : ""}`;
}

let busy = false, again = false, auto = true;  // auto: the side follows the call until someone picks
async function refresh() {
  if (busy) { again = true; return; }  // one at a time; catch up once after
  busy = true;
  try {
    const d = await (await fetch(`/api/session?id=${encodeURIComponent(sid)}`)).json();
    lastData = d;
    const v = d.view;  // Claude can choose what the page shows
    const call = d.call || {};
    $("#call").classList.toggle("open", !!call.open);
    if (call.open && call.since) $("#calltext").textContent = `On a call · ${Math.max(1, Math.round((Date.now() - Date.parse(call.since)) / 60000))} min`;
    // Until someone picks a view, the side shows the voice call while one is open, else the lead's chat.
    const want = call.open ? "call" : "lead", asked = v && viewSeq !== null && v.seq !== viewSeq;
    if (mode === "timeline") {  // the chat column of the timeline, not the drawer
      if (asked && v.agent === "setup") openSetup();
      else if (asked && v.agent) { auto = false; tlShow(v.agent); }
      else if (auto && !tl.msg && tl.src !== want) tlShow(want);
    } else if (auto && !(v && viewSeq !== null && v.seq !== viewSeq) && openAgent !== want) {
      openAgent = want; $("#drawer").classList.add("open"); await loadConversation(openAgent, true);
    } else if (v && viewSeq !== null && v.seq !== viewSeq && v.agent === "setup") {
      openSetup();
    } else if (v && viewSeq !== null && v.seq !== viewSeq) {
      auto = false;
      openAgent = v.agent;
      $("#drawer").classList.toggle("open", !!openAgent);
      if (openAgent) await loadConversation(openAgent, true);
    } else if (openAgent) loadConversation(openAgent, false);
    if (v) viewSeq = v.seq;
    closeLabel();
    if (snapSeq !== null && d.snap !== snapSeq && document.visibilityState === "visible") takeShot(d.snap);
    snapSeq = d.snap;
    render(d);
    loadTimeline();
  } catch (e) { $("#chart").innerHTML = `<div class="err">Can't reach the org chart server. Run /team-chart in Claude Code to start it again.</div>`; }
  busy = false;
  if (again) { again = false; refresh(); }
}

// Live: the server pushes 'update' the moment a log or the view changes.
let live = null;
function connect() {
  if (live) live.close();
  live = new EventSource(`/api/events?id=${encodeURIComponent(sid)}`);
  live.addEventListener("update", refresh);
  live.addEventListener("resources", e => { try { res = JSON.parse(e.data); drawResources(); } catch {} });
  // New server or page code: load the new page (the server restarts itself on a change).
  live.addEventListener("hello", e => { if (window.codeVersion && window.codeVersion !== e.data) location.reload(); window.codeVersion = e.data; });
  live.onopen = () => $("#live").classList.add("on");
  live.onerror = () => $("#live").classList.remove("on");  // EventSource reconnects by itself
}

