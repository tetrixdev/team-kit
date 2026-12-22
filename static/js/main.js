// Start-up: runs last, once every other script is loaded.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// If the server restarted while this page loaded, a script may be missing: reload once per 10 s.
const NEED = ["$", "loadSessions", "loadIcons", "startTimeline", "refresh", "connect", "loadResources", "loadUsage", "openSetup", "loadTweaks", "paneLive", "agentsLive", "sayLive", "guardHeld"];
const missing = NEED.filter(n => typeof window[n] === "undefined" && (() => { try { return typeof eval(n) === "undefined"; } catch { return true; } })());
async function startUp() {
  for (let wait = 300; ; wait = Math.min(wait * 2, 5000)) {
    try { await loadSessions(); await loadIcons(true); return; } catch {}
    await new Promise(r => setTimeout(r, wait));
  }
}
if (missing.length) {
  let last = 0; try { last = +sessionStorage.getItem("teamKitReloadAt") || 0; } catch {}
  if (Date.now() - last > 10000) setTimeout(() => { try { sessionStorage.setItem("teamKitReloadAt", Date.now()); } catch {} location.reload(); }, 1000);
} else startUp().then(async () => {
  const drawn = startTimeline(); agentsLive();  // what this tab had open and was writing, before a link or a click opens anything
  refresh(); loadResources(); loadUsage();
  // The live connection starts with an 'update' that asks for everything again: after the first picture, not
  // while it is being made. A server that is slow to answer (it reads a big session for the first time) does not hold it back.
  Promise.race([drawn, new Promise(r => setTimeout(r, 1500))]).finally(connect);
  // A link with panel=settings opens the Settings panel (panel=setup: the older name), panel=agents the Agents view.
  if (["settings", "setup", "agents"].includes(params.get("panel"))) { const p = new URLSearchParams(location.search); p.delete("panel"); history.replaceState(null, "", "?" + p); params.get("panel") === "agents" ? openAgents() : openSetup(); }
});
setInterval(refresh, 30000);  // safety net only
setInterval(loadSessions, 30000);
