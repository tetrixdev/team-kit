// The keyboard belongs to the text field the person writes in: a page in the side window can't take it.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// For about 5 s after the person clicked in it, a shown page may call focus() at any time, and the browser gives it
// the keyboard, `inert` or not. So while a text field here has the focus:
// - That right is used up (guardCalm), for every frame at once. With that a page can't take anything, and nobody sees a thing.
// - A clear layer (#paneshield) lies over the shown page. A press there is seen here, and hands the keyboard over; the
//   press and the wheel are passed on to Claude's own HTML (panereader.js), so both work as without the layer.
// - Should the focus still go to the shown page without such a press or Tab (a browser without that call: Firefox, Chrome on Linux), the page is hidden, running and with all that
//   is in it, until the person shows it again; removed when it does that hidden, too. The field gets the focus back.
// Another tab or window, a dialog of the browser and dictation leave the field the active one: nothing happens then.
// A screen reader that moves into the shown page can't be told from a page that takes the focus: it finds the button.
const guard = { el: null, press: 0, timer: 0, calm: false };
const guardText = el => !!el?.matches?.("textarea, [contenteditable]:not([contenteditable=false]), input:not([type=button],[type=checkbox],[type=radio],[type=range],[type=color],[type=submit],[type=reset],[type=file],[type=image])");
const guardShield = $("#paneshield"), guardBody = $("#panebody");
// To share nothing is always refused, so no window opens. But like every ask to share it uses up the click it needs, in all
// frames of the tab. It works only right after a press or key of the person here.
function guardCalm() {
  if (!navigator.share || !navigator.userActivation?.isActive || !guardBody.querySelector("iframe")) return;
  navigator.share().catch(() => {});
  guard.calm = !navigator.userActivation.isActive;
}
function guardOff() { guard.el = null; clearInterval(guard.timer); guardShield.hidden = true; }
function guardHeld(on) { guardBody.classList.toggle("held", on); $("#paneheld").hidden = !on; }
const paneHeld = () => guardBody.classList.contains("held");
function guardCheck(e) {
  const el = guard.el, now = document.activeElement; if (!el || now === el) return;
  if (e && now === document.body) return;  // on the way: the window's own blur comes next and tells where to
  if (now?.localName !== "iframe" || !guardBody.contains(now) || performance.now() - guard.press < 50) return guardOff();
  if (paneHeld()) {  // hidden already, where nobody can go: a script, and it goes on
    guardHeld(false); paneStop("It kept taking the keyboard while you were writing in a text field here. Reload starts it again.");
  } else guardHeld(true);
  guardOff();
  // Not at once: the browser would show the field as focused, and the keys would go nowhere until it has taken in that the frame is gone.
  let once = false, late = 0;
  const back = () => {
    if (once) return; once = true; clearTimeout(late);
    const at = document.activeElement;
    if (!guard.el && el.isConnected && (!at || at === document.body || at === pane.frame)) el.focus({ preventScroll: true });
  };
  requestAnimationFrame(() => requestAnimationFrame(back)); late = setTimeout(back, 100);  // a tab in the background draws no frames
}
document.addEventListener("focusin", e => {
  if (!guardText(e.target)) return;
  clearInterval(guard.timer);
  guard.el = e.target; guard.press = 0; guardShield.hidden = false; guard.calm = false; guardCalm();
  guard.timer = setInterval(() => guardCheck(), 50);  // for what comes without a blur here: taken while another window was in front, or the field was redrawn
});
for (const n of ["blur", "focusout"]) addEventListener(n, e => guardCheck(e), true);
document.addEventListener("visibilitychange", () => guardCheck());
document.addEventListener("pointerdown", e => { if (guardText(e.target)) guardCalm(); if (guard.el && !guard.el.contains(e.target)) guard.press = performance.now(); }, true);
document.addEventListener("keydown", e => { if (guard.el && !guard.calm) guardCalm(); if (e.key === "Tab") guard.press = performance.now(); }, true);

const guardPass = (what, e) => {
  if (pane.cur?.kind !== "html" || !pane.frame) return;  // a web page has no reader
  const r = pane.frame.getBoundingClientRect(), u = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? r.height : 1;
  pane.frame.contentWindow?.postMessage({ teamKit: what, x: e.clientX - r.left, y: e.clientY - r.top, dx: (e.deltaX || 0) * u, dy: (e.deltaY || 0) * u }, "*");
};
guardShield.addEventListener("wheel", e => { if (e.ctrlKey) return; e.preventDefault(); guardPass("wheel", e); }, { passive: false });
guardShield.addEventListener("pointerdown", e => {
  if (e.button) return;
  e.preventDefault(); guardShield.setPointerCapture(e.pointerId);
  const el = guard.el; guard.el = null; clearInterval(guard.timer); el?.blur();  // the layer stays until the press ends
  const end = up => {
    guardShield.removeEventListener("pointerup", end); guardShield.removeEventListener("pointercancel", end);
    if (guard.el) return;  // back in a text field meanwhile
    guardShield.hidden = true; pane.frame?.focus();
    if (up.type === "pointerup" && Math.hypot(up.clientX - e.clientX, up.clientY - e.clientY) < 6) guardPass("press", up);
  };
  guardShield.addEventListener("pointerup", end); guardShield.addEventListener("pointercancel", end);
});
$("#paneheldgo").onclick = () => { guardOff(); guardHeld(false); pane.frame?.focus(); };
