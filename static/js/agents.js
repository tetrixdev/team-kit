// The Agents view: every type of agent (the lead, the plugin's roles, the person's own) with its instructions,
// the person's changes to them, and new agents. It stands in the timeline's place, as a window at full width
// does (paneLayout in pane.js); the chat stays.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// What the person is typing (drafts), what is open and the last thing removed are kept in this tab's
// sessionStorage, per session, so a reload of the page loses nothing.
const agBox = $("#agents"), agList = $("#aglist"), agDet = $("#agdetail");
const AG0 = () => ({ open: false, sel: null, tab: "now", edit: null, drafts: {}, undo: null });
const ag = { ...AG0(), sid: null, data: null, seen: "", error: "", say: "", ask: false, busy: false, late: 0 };
const agStore = () => "teamKitAgents:" + ag.sid;
function agKeep() {
  if (!ag.sid) return;
  const f = document.activeElement, at = f && agDet.contains(f) && f.dataset.f && f.selectionStart != null ? { f: f.dataset.f, a: f.selectionStart, b: f.selectionEnd, top: f.scrollTop } : null;
  const keep = Object.fromEntries(Object.keys(AG0()).map(k => [k, ag[k]]));
  try { sessionStorage.setItem(agStore(), JSON.stringify({ ...keep, at, scroll: agDet.scrollTop })); } catch {}
}
addEventListener("pagehide", agKeep);
// Called with every new live connection: another session has its own view; the first one after a reload brings it back.
function agentsLive() {
  if (ag.sid === sid) { if (ag.open) agLoad(); return; }
  agKeep();
  let was = {}; try { was = JSON.parse(sessionStorage.getItem("teamKitAgents:" + sid)) || {}; } catch {}
  Object.assign(ag, AG0(), { sid, data: null, seen: "", error: "", say: "", ask: false });
  for (const k of Object.keys(AG0())) if (was[k] !== undefined) ag[k] = was[k];
  agShown();
  if (ag.open) agLoad().then(() => {
    agDet.scrollTop = was.scroll || 0;
    const f = was.at && agDet.querySelector(`[data-f="${was.at.f}"]`); if (!f) return;
    f.focus({ preventScroll: true }); try { f.setSelectionRange(was.at.a, was.at.b); } catch {} f.scrollTop = was.at.top;
  });
}

// ---- What the server knows ----
async function agLoad() {
  const id = sid;
  try {
    const r = await askOwn(`/api/agents?id=${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error(r.status === 403 ? "The page is older than the server: reload it." : `The org chart server answered ${r.status}.`);
    const d = await r.json(); if (id !== sid) return;
    const now = JSON.stringify(d), first = !ag.data, same = now === ag.seen; ag.data = d; ag.seen = now; ag.error = "";
    if (same && !first) return;
    agDrawList(); if (first || !(ag.edit || ag.ask)) agDraw();  // never under the person's hands: a save finds a change by its hash
  } catch (e) { if (id !== sid) return; ag.error = e.name === "TypeError" || e.name === "TimeoutError" ? "The org chart server does not answer. Run /team-chart in Claude Code to start it again." : e.message; if (!ag.data) agDrawAll(); }
}
setInterval(() => { if (ag.open && document.visibilityState === "visible") agLoad(); }, 15000);  // files changed by an editor or a teammate
const agId = a => a.source + "/" + a.type;
const agBy = id => ag.data?.agents.find(a => agId(a) === id) || null;
const agTeam = a => a.source === "lead" || a.source === "plugin";
const agName = a => a.source === "lead" ? "Lead" : short(a.name || a.type);
const agFile = a => a.source === "lead" ? "lead" : short(a.type);
const agWhat = a => a.source === "lead" ? "The main conversation, with you. It agrees the goal, briefs the helpers, checks their claims and reports back." : a.description;
const agFirst = s => (String(s || "").match(/^.*?[.!?](?=\s|$)/s)?.[0] || String(s || "")).trim();
const agBadge = (a, cls = "") => badge(a.type, agName(a).slice(0, 1).toUpperCase(), cls);
const AG_EDIT = false;
const AG_WHERE = { personal: "All my projects", project: "Only this project" };

// ---- The person's changes: one file per scope, beside the original (add) or instead of it (replace) ----
const AG_FM = /^[\s\uFEFF]*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;
const agHead = t => String(t || "").match(AG_FM)?.[0] || "";
const agOwn = T => T?.body ? T : null;  // body: the text the hook takes from it; a file with nothing in it changes nothing
const agKind = T => agOwn(T) ? T.mode : null;
const agText = T => T.text.slice(agHead(T.text).length).replace(/\r\n/g, "\n").trim();  // all of it, also what is over the limit
const agChanges = a => ["personal", "project"].filter(s => agOwn(a.tweaks?.[s]));
const agDrafts = id => Object.values(ag.drafts).filter(d => d.id === id && agDirty(d));

// ---- Open and close ----
function agShown() {
  agBox.hidden = !ag.open; $("#agentsbtn").setAttribute("aria-pressed", ag.open);
  if (ag.open) agDrawAll();
  paneLayout();
}
function openAgents(sel) {
  if (sel !== undefined) agPick(sel);
  if (ag.open) return;
  ag.open = true; agShown(); agKeep(); agLoad(); agBox.focus({ preventScroll: true });
}
function closeAgents() {
  if (!ag.open) return;
  const inside = agBox.contains(document.activeElement);
  ag.open = false; ag.ask = false; agShown(); agKeep(); if (inside) $("#agentsbtn").focus();
}
$("#agentsbtn").onclick = () => ag.open ? closeAgents() : openAgents();
$("#agclose").onclick = closeAgents;
function agPick(id, edit = null) {
  Object.assign(ag, { sel: id, tab: "now", edit, ask: false, say: "" });
  agDrawAll(); agDet.scrollTop = 0; agKeep();
}
const agFocus = s => agBox.querySelector(s)?.focus();
function agBack() {  // one step: from the text being written to reading, to all agents, to the timeline
  if (ag.ask || ag.edit && ag.sel !== "new") { ag.ask = false; ag.edit = null; agDrawAll(); agKeep(); agFocus("#agname"); }
  else if (ag.sel) { const id = ag.sel; agPick(null); agFocus(`[data-ag="${CSS.escape(id)}"]`); }
  else closeAgents();
}
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !ag.open || e.defaultPrevented || e.isComposing || $("#setup").classList.contains("open") || $("#drawer").classList.contains("open")) return;
  e.preventDefault(); agBack();
});

// ---- The overview ----
function agCard(a) {
  const id = agId(a), n = agChanges(a), un = agDrafts(id).length, full = agTeam(a) && n.some(s => agKind(a.tweaks[s]) === "replace");
  const mark = n.length ? `<span class="agmark">${full ? "Your version" : "With your additions"}</span>` : "";
  return `<button type="button" class="agcard" data-ag="${esc(id)}" ${ag.sel === id ? 'aria-current="true"' : ""} title="${esc(agName(a))}">
    ${agBadge(a)}<span class="agtx"><b>${esc(agName(a))}</b><span class="agds">${esc(a.source === "lead" ? agWhat(a) : agFirst(a.description))}</span>${mark}${un ? `<span class="agmark un">Not saved yet</span>` : ""}</span></button>`;
}
function agDrawList() {
  agBox.classList.toggle("one", !!ag.sel); $("#agall").hidden = !ag.sel;
  const u = ag.undo; $("#agundo").hidden = !u;
  if (u) $("#agundo").innerHTML = `<span>${esc(u.what)}</span><button class="btn" type="button" data-do="undo">Undo</button><button class="btn" type="button" data-do="undone" aria-label="Hide this line">OK</button>${u.error ? `<span class="bad">${esc(u.error)}</span>` : ""}`;
  if (!ag.data) { agList.innerHTML = `<div class="${ag.error ? "errbox" : "muted"}">${esc(ag.error || "loading…")}</div>`; return; }
  const f = agList.contains(document.activeElement) ? document.activeElement.dataset.ag : null, all = ag.data.agents, own = all.filter(a => !agTeam(a));
  agList.innerHTML = `<div class="aglead">${all.filter(a => a.source === "lead").map(agCard).join("")}</div>
    <section class="aggroup"><h3>The team <span class="muted">the lead starts these helpers when a job needs them</span></h3><div class="agcards">${all.filter(a => a.source === "plugin").map(agCard).join("")}</div></section>
    <section class="aggroup"><h3>Your own agents <span class="muted">the lead can start these too</span></h3><div class="agcards">${own.map(agCard).join("")}
      ${AG_EDIT ? "" : own.length ? "" : `<span class="muted">none yet</span>`}<button type="button" class="agcard new" ${AG_EDIT ? "" : "hidden"} data-ag="new" ${ag.sel === "new" ? 'aria-current="true"' : ""}><span class="tile">${fi("2b")}</span><span class="agtx"><b>New agent</b><span class="agds">Write a helper of your own.</span>${ag.drafts.new && agDirty(ag.drafts.new) ? `<span class="agmark un">Not saved yet</span>` : ""}</span></button></div></section>`;
  if (f) agFocus(`[data-ag="${CSS.escape(f)}"]`);
}
const agDrawAll = () => { agDrawList(); agDraw(); };

// ---- One agent ----
function agWhen(a) {
  if (a?.source === "lead") return "A change applies to new sessions. This conversation keeps the instructions it started with, also when it is resumed.";
  if (a && agTeam(a)) return `A change applies to the next ${agName(a)} that starts, in this session too. One that is already running keeps what it started with.`;
  return "Claude Code notices a new or changed agent within a few seconds; the next one that starts uses it. One that is already running keeps what it started with. If the lead can't find it, start a new session.";
}
const agModel = m => !m || m === "inherit" ? "the same as the main conversation" : m;
function agTop(a) {
  const src = { lead: "Part of team-kit", plugin: "Part of team-kit", personal: "Your own, in all your projects", project: "This project's own" }[a.source];
  const tools = Array.isArray(a.tools) ? a.tools.join(", ") : a.tools;
  return `<div class="agtop">${agBadge(a, "lg")}<div><h2 id="agname" tabindex="-1">${esc(agName(a))}</h2><div class="muted">${esc(src)}${a.source === "lead" ? "" : ` · model: ${esc(agModel(a.model))}`}${tools ? ` · tools: ${esc(tools)}` : ""}</div></div></div>
    <p class="agwhat">${esc(agWhat(a))}</p>`;
}
const AG_TABS = { now: "In use now", original: "Original", mine: "My changes" };
function agRead(a) {
  const n = agChanges(a), team = agTeam(a), rep = s => agKind(a.tweaks[s]) === "replace";
  let text = team && ag.tab === "original" ? a.original : a.effective ?? a.original, body;
  if (team && ag.tab === "mine") {
    body = !n.length ? `<p class="muted">You have not changed anything here: the original is in use.</p>` : n.map(s => {
      const dead = s === "personal" && n.includes("project") && rep("project");
      return `<section class="agmine"><h3>${AG_WHERE[s]}: ${rep(s) ? "your own version" : "added to the original"}</h3><div class="path">${esc(a.tweaks[s].link || agPath(a, s))}</div>
        ${dead ? `<div class="warnbox">Not used in this project: the project has its own version.</div>` : ""}<div class="md">${md(agText(a.tweaks[s]))}</div></section>`; }).join("");
  } else body = `<div class="md">${md(text || "") || '<span class="muted">It has no instructions yet.</span>'}</div>`;
  const about = !team || ag.tab !== "now" ? "" : !n.length ? "This is the original; you have not changed it."
    : n.some(rep) ? a.source === "lead" ? "Your own version, used instead of the original." : "Your own version. A helper also sees the original, with the word that yours goes first where they differ."
    : "The original, with your own instructions after it.";
  return `${team ? `<div class="wins" role="group" aria-label="Which text">${Object.entries(AG_TABS).map(([k, t]) => `<button type="button" data-tab="${k}" aria-pressed="${ag.tab === k}">${t}${k === "mine" && n.length ? ` (${n.length})` : ""}</button>`).join("")}</div>` : ""}
    ${about ? `<div class="muted agabout">${about}</div>` : ""}<div class="agtext">${body}</div>`;
}
const agPath = (a, s) => a.source === "personal" || a.source === "project" ? a.path || "" : `${ag.data.scopes?.[s]?.dir || (s === "personal" ? "~/.claude/team-kit" : ".claude/team-kit")}/${agFile(a)}.md`;
function agDraw() {
  if (!ag.sel || !ag.data) { agDet.innerHTML = ""; return; }
  const a = agBy(ag.sel);
  if (!a && ag.sel !== "new") { agDet.innerHTML = `<p class="muted">This agent is no longer there.</p>`; return; }
  agDet.innerHTML = `${a ? agTop(a) : ""}<div class="agwhen">${fi("f017")}<span>${esc(agWhen(a))}</span></div>
    ${ag.say ? `<div class="okbox" role="status">${esc(ag.say)}</div>` : ""}${a ? agRead(a) : ""}`;
}
agBox.addEventListener("click", e => {
  const c = e.target.closest("[data-ag]"), t = e.target.closest("[data-tab]");
  if (c) { agPick(c.dataset.ag); return agFocus("#agname"); }
  if (t) { ag.tab = t.dataset.tab; ag.say = ""; agDraw(); agKeep(); agFocus(`[data-tab="${ag.tab}"]`); }
});
$("#agall").onclick = () => { const id = ag.sel; agPick(null); agFocus(`[data-ag="${CSS.escape(id)}"]`); };
const agDirty = d => false;
