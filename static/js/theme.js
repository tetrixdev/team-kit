// Light or dark: the page follows the system's setting; the header's toggle overrides it
// (system -> light -> dark -> system), remembered in localStorage. Loaded in <head>, so the page
// never shows the wrong theme first. Sends "themechange" whenever the shown theme may have changed
// (the canvas reads its colours again).
const THEMES = ["system", "light", "dark"];
function themePref() { try { const v = localStorage.getItem("teamKitTheme"); return THEMES.includes(v) ? v : "system"; } catch { return "system"; } }
function applyTheme(pref, quiet) {
  const r = document.documentElement;
  if (pref === "system") r.removeAttribute("data-theme"); else r.dataset.theme = pref;
  themeLabel(pref);
  if (!quiet) dispatchEvent(new Event("themechange"));
}
function themeLabel(pref) {
  const b = document.getElementById("themebtn");
  if (b) {
    const shown = pref === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : pref;
    b.dataset.pref = pref;
    b.title = `Theme: ${pref === "system" ? `as the system (${shown} now)` : pref}. Click for ${THEMES[(THEMES.indexOf(pref) + 1) % 3] === "system" ? "the system's" : THEMES[(THEMES.indexOf(pref) + 1) % 3]}.`;
    b.setAttribute("aria-label", b.title);
  }
}
applyTheme(themePref(), true);
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => applyTheme(themePref()));
addEventListener("DOMContentLoaded", () => {
  const b = document.getElementById("themebtn"); if (!b) return;
  b.onclick = () => { const next = THEMES[(THEMES.indexOf(themePref()) + 1) % 3]; try { localStorage.setItem("teamKitTheme", next); } catch {} applyTheme(next); };
  themeLabel(themePref());
});
