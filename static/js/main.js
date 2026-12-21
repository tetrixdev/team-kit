// Start-up: runs last, once every other script is loaded.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
loadSessions().then(async () => {
  await loadIcons();
  startTimeline(); refresh(); connect(); loadResources(); loadUsage();
  // The setup panel opens by itself when asked for (/team-kit:setup), or on a first visit while
  // there is no personal tweak folder yet.
  if (params.get("panel") === "setup") { const p = new URLSearchParams(location.search); p.delete("panel"); history.replaceState(null, "", "?" + p); return openSetup(); }
  let seen = false; try { seen = !!localStorage.getItem("teamKitSetupSeen"); } catch {}
  if (!seen) { try { if (!(await loadTweaks()).scopes.personal.exists) openSetup(); } catch {} }
});
setInterval(refresh, 30000);  // safety net only
setInterval(loadSessions, 30000);
