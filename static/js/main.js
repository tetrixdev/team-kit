// Start-up: runs last, once every other script is loaded.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// If the server restarted while this page loaded, a script may be missing: reload once per 10 s.
const NEED = ["$", "loadSessions", "loadIcons", "startTimeline", "refresh", "connect", "loadResources", "loadUsage", "openSetup", "loadTweaks", "paneLive"];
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
  startTimeline(); refresh(); connect(); loadResources(); loadUsage();
  // The setup panel opens by itself when asked for (/team-kit:setup), or on a first visit while
  // there is no personal tweak folder yet.
  if (params.get("panel") === "setup") { const p = new URLSearchParams(location.search); p.delete("panel"); history.replaceState(null, "", "?" + p); return openSetup(); }
  let seen = false; try { seen = !!localStorage.getItem("teamKitSetupSeen"); } catch {}
  if (!seen) { try { if (!(await loadTweaks()).scopes.personal.exists) openSetup(); } catch {} }
});
setInterval(refresh, 30000);  // safety net only
setInterval(loadSessions, 30000);
