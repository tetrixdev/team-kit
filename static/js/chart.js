// Chart view: sessions list, the org chart cards, refresh and the live connection.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
async function loadSessions() {
  const list = await (await fetch("/api/sessions")).json();
  if (!sid && list.length) sid = list[0].id;
  $("#sessions").innerHTML = list.map(s =>
    `<option value="${esc(s.id)}" ${s.id === sid ? "selected" : ""}>${esc(s.project.replace(/^-/, "/").replace(/-/g, "/"))} · ${esc(s.id.slice(0,8))} · ${ago(s.mtime)}</option>`).join("");
}

function helperCard(h) {
  return fill("t-helper", { cls: `card ${h.status} ${openAgent === h.id ? "selected" : ""}`, id: h.id, badge: badge(h.type, short(h.type).slice(0, 1).toUpperCase(), "sm"),
    name: h.description || short(h.type), step: h.lastStep || "", status: h.status, ago: ago(h.last), steps: `${h.steps} steps`, out: `${k(h.outTokens)} out`,
    use: useText(h.id, h.status !== "done"), usetip: useTip(h.id) });
}

function render(d) {
  if (d.error) { $("#chart").innerHTML = `<div class="err">${esc(d.error)}</div>`; return; }
  const L = d.lead;
  $("#sub").textContent = `session ${d.session.id.slice(0,8)} · ${L.cwd || ""}`;
  const leadStatus = L.last && Date.now()/1000 - L.last < 120 ? "working" : "idle";
  const byType = {};
  d.helpers.forEach(h => (byType[h.type] ||= []).push(h));
  const used = d.roles.filter(r => byType[r.type]?.length), bench = d.roles.filter(r => !byType[r.type]?.length);
  const lead = fill("t-lead", { cls: `card lead ${leadStatus} ${openAgent === "lead" ? "selected" : ""}`, badge: badge("lead", "L", "sm"), title: d.title || "", ask: L.ask,
    step: L.lastStep || "", ago: ago(L.last), steps: `${L.steps} steps`, context: `${k(L.context)} context`, helpers: `${d.helpers.length} helpers`, use: useText("lead"), usetip: useTip("lead") });
  $("#chart").innerHTML = `
    ${lead}
    <div class="vline"></div>
    <div class="roles">${used.length ? "" : `<div class="muted">No helpers started in this session yet.</div>`}${used.map(r => {
      const hs = byType[r.type] || [];
      const active = hs.filter(h => h.status !== "done").length;
      return fill("t-role", { cls: `role ${hs.length ? "" : "empty"}`, type: r.type, name: short(r.name), desc: r.description,
        count: hs.length ? `${active} active · ${hs.length} total` : "none started", cards: hs.map(helperCard).join("") }); }).join("")}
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
  live.addEventListener("usage", e => { try { use = JSON.parse(e.data); useDrawn(); } catch {} });
  live.addEventListener("resources", e => { try { res = JSON.parse(e.data); drawResources(); } catch {} });
  // New server or page code: load the new page (the server restarts itself on a change).
  live.addEventListener("hello", e => { if (window.codeVersion && window.codeVersion !== e.data) location.reload(); window.codeVersion = e.data; });
  // New stylesheet only: swap it in place (scroll, open popups and the drawer stay), then let the
  // canvas views repaint with the new colours. window.cssReady is false until the new one applies.
  live.addEventListener("css", e => {
    if (window.cssVersion && window.cssVersion !== e.data) {
      const old = document.querySelector('link[rel="stylesheet"][href^="/static/orgchart.css"]');
      if (old) {
        const nu = old.cloneNode(); nu.href = `/static/orgchart.css?v=${encodeURIComponent(e.data)}`;
        window.cssReady = false;
        nu.onload = () => { old.remove(); window.cssReady = true; dispatchEvent(new Event("resize")); };
        nu.onerror = () => { nu.remove(); window.cssReady = true; };
        old.after(nu);
      }
    }
    window.cssVersion = e.data;
  });
  live.onopen = () => $("#live").classList.add("on");
  live.onerror = () => $("#live").classList.remove("on");  // EventSource reconnects by itself
}

