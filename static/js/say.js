// The text box under the lead's chat: what the person writes goes to this session's Claude (docs/typing.md).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// A draft and a message the server has not confirmed are this tab's own (sessionStorage: a reload keeps them, two tabs
// never mix). From then on the server has the message, and every tab shows it until the conversation does.
const say = { sid: null, now: null, mine: [], drawn: "", asking: new Set(), off: false, offT: 0 };
const sayKey = what => `teamKitSay:${what}:${say.sid}`;
const sayStore = (what, v) => { try { v ? sessionStorage.setItem(sayKey(what), v) : sessionStorage.removeItem(sayKey(what)); } catch {} };
const sayStored = what => { try { return sessionStorage.getItem(sayKey(what)) || ""; } catch { return ""; } };
const sayBox = $("#saytext");

function sayLive(es) {  // called with every new live connection; the server sends the state at once
  // No word from the server for 3 s: nothing the page shows about a message is sure any more.
  const off = () => { clearTimeout(say.offT); say.offT = setTimeout(() => { if (live.readyState !== 1) { say.off = true; sayDraw(); } }, 3000); };
  es.addEventListener("error", off); es.addEventListener("open", () => { clearTimeout(say.offT); if (say.off) { say.off = false; sayDraw(); } }); off();
  es.addEventListener("say", e => { if (es === live) { try { sayTake(JSON.parse(e.data)); } catch {} } });
}
function sayTake(d) {
  if (!d || d.id !== sid) return;
  say.now = d;
  const known = new Set((d.items || []).map(m => m.id));
  sayMine(say.mine.filter(m => !known.has(m.id)));
  sayDraw();
}
function sayMine(list) { say.mine = list; sayStore("out", list.length ? JSON.stringify(list) : ""); }

// Another session picked, or the page just loaded: that session's draft and unconfirmed messages.
function sayTurn() {
  say.sid = sid; if (say.now?.id !== sid) say.now = null;  // the live connection may have been first
  sayBox.value = sayStored("draft");
  try { say.mine = JSON.parse(sayStored("out") || "[]"); } catch { say.mine = []; }
  for (const m of say.mine) if (m.state === "sending") {  // the page went away before the answer: the same id is never delivered twice
    if (Date.now() - m.at < 60000) sayPost(m); else Object.assign(m, { state: "failed", why: "The page closed before the server answered. Trying again never sends it twice." });
  }
}
function saySync() {
  const turn = say.sid !== sid, was = $("#say").hidden;
  if (turn) sayTurn();
  $("#say").hidden = tl.src !== "lead" || !!tl.msg || tl.day;
  if (turn || was) sayGrow();  // measured once it is shown: hidden, its text has no height
  const at = !$("#say").hidden && +sayStored("focus");  // it was being written in when the page reloaded itself
  if (at) { sayStore("focus", ""); if (document.activeElement === document.body) { sayBox.focus({ preventScroll: true }); sayBox.setSelectionRange(at - 1, at - 1); } }
  sayDraw();
}
function sayRoom() { document.documentElement.style.setProperty("--sayh", ($("#say").hidden ? 0 : $("#say").offsetHeight) + "px"); }
new ResizeObserver(() => { sayRoom(); if (typeof tl !== "undefined" && tl.lo !== null && !tl.day) chatReflowed(); }).observe($("#say"));

function sayGrow() {
  if (!$("#say").hidden) { sayBox.style.height = "auto"; sayBox.style.height = sayBox.scrollHeight + "px"; }
  $("#saygo").disabled = !sayBox.value.trim() || say.now?.own === false;
}

function sayState(m) {
  const c = say.now?.claude;
  if (m.state === "sending") return "Sending…";
  if (say.off && ["queued", "taken"].includes(m.state)) return "How far it is can't be seen without the server. It is kept.";
  if (m.state === "queued") return say.now?.on ? "Sending…" : "Waiting for Claude Code to connect…";
  if (m.state === "in") return "Arrived";
  if (m.state === "taken") return c?.status === "waiting" ? "Claude Code has it. Claude reads it once you have answered in the terminal." : "Claude Code has it. Claude is busy and reads it at the next step.";
  return m.why || "Not sent.";
}
function sayDraw() {
  if ($("#say").hidden) return sayRoom();
  const d = say.now, rows = new Set((tl.conv.lead || []).map(r => r.say).filter(Boolean));  // the conversation shows these
  const list = [...(d?.items || []), ...say.mine].filter(m => !rows.has(m.id));
  const html = list.map(m => `<div class="sayi ${esc(m.state)}" data-id="${esc(m.id)}"><div class="tx">${esc(m.text)}</div><div class="st"><span>${esc(sayState(m))}</span>${
    ["failed", "unsure"].includes(m.state) ? `<button type="button" data-say="retry">${m.state === "unsure" ? "Send again" : "Try again"}</button><button type="button" data-say="edit">Edit</button><button type="button" data-say="drop">Remove</button>` : ""}</div></div>`).join("");
  if (html !== say.drawn) {
    const out = $("#sayout"), more = html.length > say.drawn.length;
    out.innerHTML = say.drawn = html;
    if (more) out.scrollTop = out.scrollHeight;
  }
  const c = d?.claude, note = say.off ? "No connection to the org chart server. Run /team-chart in the terminal; what you write here stays." : !d ? "" : d.own === false ? "This is another session than the one this page belongs to, so you can't write to it here."
    : !d.on ? "Not connected to Claude Code. If the session is open, run /team-chart in its terminal."
    : c?.status === "waiting" ? `Claude waits for your answer in the terminal${c.for ? ` (${c.for})` : ""}. Writing here does not answer it.` : "";
  if ($("#saynote").textContent !== note) $("#saynote").textContent = note;
  $("#saynote").hidden = !note;
  sayBox.disabled = d?.own === false; $("#saygo").disabled = sayBox.disabled || !sayBox.value.trim();
  sayRoom();
}

async function sayAsk(body) {
  const r = await askOwn("/api/say", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: say.sid, ...body }) });
  if (!r.ok) throw new Error(r.status === 403 ? "The server refused it: reload the page." : `The server answered ${r.status}.`);
  return r.json();
}
async function sayPost(m) {
  const at = say.sid, end = (state, why) => { if (say.sid === at) { Object.assign(m, { state, why }); sayMine(say.mine); sayDraw(); } };
  if (say.asking.has(m.id)) return;
  say.asking.add(m.id);
  try {
    const a = await sayAsk({ msg: m.id, text: m.text });
    if (say.sid !== at) return;
    if (!a.ok) return end("failed", a.error || "Not sent.");
    sayMine(say.mine.filter(x => x.id !== m.id));
    sayTake(a.say);
  } catch (e) {
    end("failed", e instanceof TypeError || e.name === "TimeoutError" ? "Can't reach the org chart server. Run /team-chart in the terminal, then try again." : e.message);
  } finally { say.asking.delete(m.id); }
}
function saySend() {
  const text = sayBox.value.trim();
  if (!text || say.now?.own === false) return;
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");  // randomUUID needs https
  const m = { id, text, state: "sending", at: Date.now() };
  sayMine([...say.mine, m]);  // kept before the box is emptied
  sayBox.value = ""; sayStore("draft", ""); sayGrow(); sayDraw();
  sayPost(m);
}
$("#say").onsubmit = e => { e.preventDefault(); saySend(); sayBox.focus({ preventScroll: true }); };
sayBox.addEventListener("input", () => { sayStore("draft", sayBox.value); sayGrow(); });
sayBox.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;  // 229: an input method still has the key
  e.preventDefault(); if (!e.repeat) saySend();
});
addEventListener("pagehide", () => { if (say.sid !== null) sayStore("focus", document.activeElement === sayBox ? String(sayBox.selectionStart + 1) : ""); });
$("#sayout").addEventListener("click", async e => {
  const b = e.target.closest("[data-say]"), id = b?.closest(".sayi").dataset.id; if (!b) return;
  const act = b.dataset.say, own = say.mine.find(m => m.id === id), m = own || say.now?.items?.find(x => x.id === id);
  if (!m || say.asking.has(id)) return;
  if (own && act === "retry") { Object.assign(own, { state: "sending", at: Date.now() }); sayMine(say.mine); sayDraw(); return sayPost(own); }
  const at = say.sid;
  try {  // a message only this tab knows may still have reached the server (the answer got lost): dropped there too
    const a = await sayAsk({ msg: id, act: act === "retry" ? "retry" : "drop" });
    if (say.sid !== at) return;
    if (!a.ok) { sayTake(a.say); return; }
    if (own) sayMine(say.mine.filter(x => x.id !== id));
    if (act === "edit") sayBack(m.text);
    sayTake(a.say);
  } catch (err) {
    if (say.sid !== at) return;
    if (own && act !== "retry" ) { sayMine(say.mine.filter(x => x.id !== id)); if (act === "edit") sayBack(m.text); sayDraw(); }
    else b.closest(".st").querySelector("span").textContent = "Can't reach the org chart server.";
  }
});
function sayBack(text) {  // before what is in the box by now
  sayBox.value = sayBox.value.trim() ? `${text}\n${sayBox.value}` : text;
  sayStore("draft", sayBox.value); sayGrow(); sayBox.focus({ preventScroll: true });
}

// The side window's page may run scripts, and once it was clicked in, a script there can take the keyboard's focus at any
// time: what the person types here would go to it. While they write, its frame is inert: it can't take the focus.
// Moving the mouse over it (or the wheel) after a pause in typing, or a press, hands it over; a key or the mouse coming
// back before anything there was clicked returns to the box. (A press inside the frame can't be seen from here.)
const sayGuard = { hold: false, key: 0, lent: false };
function sayHold(on) { sayGuard.hold = on; for (const f of $("#panebody").querySelectorAll("iframe")) f.inert = on; }
new MutationObserver(() => { if (sayGuard.hold) sayHold(true); }).observe($("#panebody"), { childList: true, subtree: true });
sayBox.addEventListener("focus", () => { sayGuard.lent = false; sayGuard.key = performance.now(); sayHold(true); });
sayBox.addEventListener("blur", () => { if (document.activeElement !== sayBox) sayHold(false); });  // still its own when only the browser went to the back
sayBox.addEventListener("keydown", () => { sayGuard.key = performance.now(); });
for (const n of ["pointermove", "wheel", "pointerdown"]) $("#panebody").addEventListener(n, () => {  // these come here only while the frame is inert
  if (!sayGuard.hold || (n !== "pointerdown" && performance.now() - sayGuard.key < 700)) return;
  sayBox.blur(); sayGuard.lent = true;
}, { passive: true });
const sayReturn = () => { if (sayGuard.lent && document.activeElement === document.body && !$("#say").hidden) sayBox.focus({ preventScroll: true }); sayGuard.lent = false; };
document.addEventListener("pointermove", e => { if (sayGuard.lent && !e.target.closest?.("#panebody")) sayReturn(); }, { passive: true });
document.addEventListener("pointerdown", e => { if (!e.target.closest?.("#panebody")) sayGuard.lent = false; }, true);
document.addEventListener("keydown", e => { if (sayGuard.lent && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) sayReturn(); }, true);
