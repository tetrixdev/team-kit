// The session list, refresh (what the server says now, and what Claude asked the page to show) and the live connection.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
async function loadSessions() {
  const list = await first("sessions") ?? await (await fetch("/api/sessions")).json();
  if (!sid && list.length) sid = list[0].id;
  $("#sessions").innerHTML = list.map(s =>
    `<option value="${esc(s.id)}" ${s.id === sid ? "selected" : ""}>${esc(s.project.replace(/^-/, "/").replace(/-/g, "/"))} · ${esc(s.id.slice(0,8))} · ${ago(s.mtime)}</option>`).join("");
}

let busy = false, again = false, auto = true;  // auto: the side follows the call until someone picks
async function refresh() {
  if (busy) { again = true; return; }  // one at a time; catch up once after
  busy = true;
  try {
    const d = await first("session", sid) ?? await (await fetch(`/api/session?id=${encodeURIComponent(sid)}`)).json();
    lastData = d;
    const v = d.view;  // Claude can choose what the page shows
    const call = d.call || {};
    $("#call").classList.toggle("open", !!call.open);
    if (call.open && call.since) $("#calltext").textContent = `On a call · ${Math.max(1, Math.round((Date.now() - Date.parse(call.since)) / 60000))} min`;
    // Until someone picks a view, the side shows the voice call while one is open, else the lead's chat.
    const want = call.open ? "call" : "lead", asked = v && viewSeq !== null && v.seq !== viewSeq;
    // show_in_chart: an agent's conversation in the drawer beside the timeline; 'close' closes it.
    if (asked && (v.agent === null || v.agent === undefined && v.view)) closeAgents();  // the timeline is asked for
    if (asked && v.agent === "settings") openSetup();
    else if (asked && v.agent === "agents") openAgents();
    else if (asked && v.agent !== undefined) { openAgent = v.agent; $("#drawer").classList.toggle("open", !!openAgent); closeLabel(); if (openAgent) await loadConversation(openAgent, true); }
    else if (openAgent && $("#drawer").classList.contains("open")) loadConversation(openAgent, false);
    if (auto && !tl.msg && tl.src !== want) tlShow(want);  // the chat column follows the call, else the lead
    if (asked && v.view && (v.view === "overview") !== tl.day) { if (tl.lo === null) tl.day = !tl.day; else setDay(!tl.day); }
    if (v) viewSeq = v.seq;
    closeLabel();
    if (snapSeq !== null && d.snap !== snapSeq && document.visibilityState === "visible") takeShot(d.snap, d.session.id);
    snapSeq = d.snap;
    $("#sub").textContent = d.error ? d.error : `session ${d.session.id.slice(0, 8)} · ${d.lead.cwd || ""}`;
    loadTimeline();
  } catch (e) { $("#sub").textContent = "Can't reach the org chart server. Run /team-chart in Claude Code to start it again."; }
  busy = false;
  if (again) { again = false; refresh(); }
}

// Live: the server pushes 'update' the moment a log or the view changes.
// The page says which code and stylesheet it was made from, so the first word of the live connection already shows a
// change made while the page was loading. (A server from before this leaves the {{…}} as they are.)
let live = null;
{ const made = document.querySelector('meta[name="team-kit-version"]')?.content.split(" ") || [];
  if (/^-?\d+$/.test(made[0])) window.codeVersion = made[0];
  if (/^\d+$/.test(made[1])) window.cssVersion = made[1]; }
function connect() {
  if (live) live.close();
  live = new EventSource(`/api/events?id=${encodeURIComponent(sid)}`);
  live.addEventListener("update", refresh);
  paneLive(live);  // the window beside the timeline (pane.js)
  agentsLive();
  sayLive(live);  // the text box under the chat (say.js)
  live.addEventListener("usage", e => { try { use = JSON.parse(e.data); useDrawn(); } catch {} });
  live.addEventListener("resources", e => { try { res = JSON.parse(e.data); drawResources(); } catch {} });
  // New server or page code: load the new page (the server restarts itself on a change).
  live.addEventListener("hello", e => { if (window.codeVersion && window.codeVersion !== e.data) location.reload(); window.codeVersion = e.data; });
  // New stylesheet only: swap it in place (scroll, open popups and the drawer stay), then let the
  // canvas views repaint with the new colours. window.cssReady is false until the new one applies.
  live.addEventListener("css", e => {
    if (window.cssVersion && window.cssVersion !== e.data) {
      const old = document.querySelector('#pagecss, link[rel="stylesheet"][href^="/static/orgchart.css"]');  // the server puts it into the page as <style id="pagecss">
      if (old) {
        const nu = Object.assign(document.createElement("link"), { rel: "stylesheet" }); nu.href = `/static/orgchart.css?v=${encodeURIComponent(e.data)}`;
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

