// The Agents view: every type of agent (the lead, the plugin's roles, the person's own) with its instructions,
// the person's changes to them, and new agents. It stands in the timeline's place, as a window at full width
// does (paneLayout in pane.js); the chat stays.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// What the person is typing (drafts) and what is open are kept in this tab's sessionStorage, per session, so a
// reload of the page loses nothing. What was removed is kept by the server, so any tab can put it back.
const agBox = $("#agents"), agList = $("#aglist"), agDet = $("#agdetail");
const AG0 = () => ({ open: false, sel: null, tab: "now", edit: null, drafts: {} });
const ag = { ...AG0(), sid: null, data: null, seen: "", error: "", say: "", bad: "", ask: false, busy: false, failed: {} };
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
  Object.assign(ag, AG0(), { sid, data: null, seen: "", error: "", say: "", bad: "", ask: false });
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
    agDrawList(); if (first || !(ag.edit || ag.ask)) agDraw(); else agConf();  // never under the person's hands: a save finds a change by its hash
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
const AG_WHERE = { personal: "All my projects", project: "Only this project" };

// ---- The person's changes: one file per scope, beside the original (add) or instead of it (replace) ----
const AG_FM = /^[\s\uFEFF]*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;
const agHead = t => String(t || "").match(AG_FM)?.[0] || "";
const agOwn = T => T?.body ? T : null;  // body: the text the hook takes from it; a file with nothing in it changes nothing
const agKind = T => agOwn(T) ? T.mode : null;
const agText = T => T.text.slice(agHead(T.text).length).replace(/\r\n/g, "\n").trim();  // all of it, also what is over the limit
const agChanges = a => ["personal", "project"].filter(s => agOwn(a.tweaks?.[s]));
// The lead's file also holds the answers given in Settings, one line each (isAnswer in setup.js): those are not the
// person's instructions, and going back to the original keeps them. keep: those lines; mine: whether there is more.
const agParts = (a, T) => { const rows = T.text.slice(agHead(T.text).length).match(/[^\n]*\n|[^\n]+$/g) || [], set = l => a.source === "lead" && QUESTIONS.some(Q => isAnswer(Q, l));
  return { keep: rows.filter(set).join(""), mine: rows.filter(l => !set(l)).join("").trim() }; };
const agMine = a => agChanges(a).filter(s => agParts(a, a.tweaks[s]).mine);
const agCap = t => t[0].toUpperCase() + t.slice(1);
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
function agPick(id) {
  Object.assign(ag, { sel: id, tab: "now", edit: null, ask: false, say: "", bad: "" }); agPrune();
  if (id === "new") { ag.drafts.new ||= agOwnDraft(null); ag.edit = "new"; }
  agDrawAll(); agDet.scrollTop = 0; agKeep();
}
const agFocus = s => agBox.querySelector(s)?.focus();
function agBack() {  // one step: from the text being written to reading, to all agents, to the timeline
  if (ag.ask || ag.edit && ag.sel !== "new") { ag.ask = false; ag.edit = null; ag.bad = ""; agPrune(); agDrawAll(); agKeep(); agFocus("#agname"); }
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
  const mark = n.length ? `<span class="agmark">${full ? a.source === "lead" ? "Your version" : "Your version goes first" : agMine(a).length ? "With your additions" : "With your Settings"}</span>` : "";
  return `<button type="button" class="agcard" data-ag="${esc(id)}" ${ag.sel === id ? 'aria-current="true"' : ""} title="${esc(agName(a))}">
    ${agBadge(a)}<span class="agtx"><b>${esc(agName(a))}</b><span class="agds">${esc(a.source === "lead" ? agWhat(a) : agFirst(a.description))}</span>${mark}${un ? `<span class="agmark un">Not saved yet</span>` : ""}</span></button>`;
}
function agDrawList() {
  agBox.classList.toggle("one", !!ag.sel); $("#agall").hidden = !ag.sel;
  agDrawGone();
  if (!ag.data) { agList.innerHTML = `<div class="${ag.error ? "errbox" : "muted"}">${esc(ag.error || "loading…")}</div>`; return; }
  const f = agList.contains(document.activeElement) ? document.activeElement.dataset.ag : null, all = ag.data.agents, own = all.filter(a => !agTeam(a));
  agList.innerHTML = `<div class="aglead">${all.filter(a => a.source === "lead").map(agCard).join("")}</div>
    <section class="aggroup"><h3>The team <span class="muted">the lead starts these helpers when a job needs them</span></h3><div class="agcards">${all.filter(a => a.source === "plugin").map(agCard).join("")}</div></section>
    <section class="aggroup"><h3>Your own agents <span class="muted">the lead can start these too</span></h3><div class="agcards">${own.map(agCard).join("")}
      <button type="button" class="agcard new" data-ag="new" ${ag.sel === "new" ? 'aria-current="true"' : ""}><span class="tile">${fi("2b")}</span><span class="agtx"><b>New agent</b><span class="agds">Write a helper of your own.</span>${ag.drafts.new && agDirty(ag.drafts.new) ? `<span class="agmark un">Not saved yet</span>` : ""}</span></button></div></section>`;
  if (f) agFocus(`[data-ag="${CSS.escape(f)}"]`);
}
// What was removed, one line per agent and scope, until it is put back or the person hides the line; for a week.
const AG_HIDE = "teamKitAgentsHidden", agHidden = () => { try { return JSON.parse(localStorage.getItem(AG_HIDE)) || []; } catch { return []; } };
const agGone = () => { const hid = agHidden(); return (ag.data?.removed || []).filter(u => ag.failed[u.backup] || !hid.includes(u.backup) && Date.now() / 1000 - u.at < 7 * 86400); };
function agDrawGone() {
  const box = $("#agundo"), us = agGone(), at = box.contains(document.activeElement) ? document.activeElement : null; box.hidden = !us.length;
  const html = us.map(u => { const who = u.name === "lead" && u.kind === "tweak" ? "Lead" : agCap(short(u.name)), bad = ag.failed[u.backup], key = `data-backup="${esc(u.backup)}"`;
    return `<div class="agun"><span>${esc(who)}${u.kind === "own" ? " is deleted" : ": your change is removed"} (${AG_WHERE[u.scope].toLowerCase()}).</span><button class="btn" type="button" data-do="undo" ${key}>Undo</button><button class="btn" type="button" data-do="undone" ${key} aria-label="Hide this line">OK</button>${bad ? `<span class="bad" role="alert">Not put back: ${esc(bad)}. This is the text, to copy:</span><div class="preview" tabindex="0">${esc(u.text)}</div>` : ""}</div>`; }).join("");
  if (box.dataset.html === html) return;  // a text being selected stays selected
  box.dataset.html = html; box.innerHTML = html;
  if (at) box.querySelector(`[data-do="${at.dataset.do}"][data-backup="${CSS.escape(at.dataset.backup || "")}"]`)?.focus();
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
    : n.some(rep) ? a.source === "lead" ? "Your own version, used instead of the original." : "This is what the helper gets: the original, and after it your own version, with the word that yours counts where they differ."
    : agMine(a).length ? "The original, with your own instructions after it." : "The original, with your choices from Settings after it.";
  return `${team ? `<div class="wins" role="group" aria-label="Which text">${Object.entries(AG_TABS).map(([k, t]) => `<button type="button" data-tab="${k}" aria-pressed="${ag.tab === k}">${t}${k === "mine" && n.length ? ` (${n.length})` : ""}</button>`).join("")}</div>` : ""}
    ${about ? `<div class="muted agabout">${about}</div>` : ""}<div class="agtext">${body}</div>`;
}
const agPath = (a, s) => a.source === "personal" || a.source === "project" ? a.path || "" : `${ag.data.scopes?.[s]?.dir || (s === "personal" ? "~/.claude/team-kit" : ".claude/team-kit")}/${agFile(a)}.md`;
function agDraw() {
  if (!ag.sel || !ag.data) { agDet.innerHTML = ""; return; }
  const a = agBy(ag.sel), d = ag.drafts[ag.edit];
  if (!a && !d) { agDet.innerHTML = `<p class="muted">This agent is no longer there.</p>`; return; }
  agDet.innerHTML = `${a ? agTop(a) : `<div class="agtop"><h2 id="agname" tabindex="-1">${ag.sel === "new" ? "New agent" : esc(d.name || "Agent")}</h2></div>`}<div class="agwhen">${fi("f017")}<span>${esc(agWhen(a))}</span></div>
    ${ag.say ? `<div class="okbox" role="status">${esc(ag.say)}</div>` : ""}${d ? d.own ? agOwnForm(a, d) : agForm(a, d) : ag.ask ? agAsk(a) : agActs(a) + agRead(a)}`;
  if (d) { agConf(); agCount(); }
}
function agActs(a) {
  const btn = (act, t, cls = "") => `<button class="btn ${cls}" type="button" data-do="${act}">${t}</button>`, un = agDrafts(agId(a));
  const has = k => agScopes().some(s => agKind(a.tweaks?.[s]) === k), room = agScopes().some(s => agKind(a.tweaks?.[s]) !== "replace");
  return `${un.map(d => `<div class="warnbox">You have text here that is not saved yet${d.own ? "" : ` (${AG_WHERE[d.scope].toLowerCase()})`}. <button class="link" type="button" data-edit="${esc(d.key)}">Continue writing</button></div>`).join("")}
    <div class="row agacts">${agTeam(a) ? (room ? btn("add", has("add") ? "Change my own instructions" : "Add my own instructions") : "") + btn("replace", has("replace") ? "Change my own version" : a.source === "lead" ? "Replace with my own version" : "Add my own version that goes first") + (agMine(a).length ? btn("ask", "Back to the original") : "")
      : a.editable ? btn("own", "Change") + btn("ask", "Delete", "danger") : `<span class="muted">Can't be changed here: ${esc(a.why || "the file can't be written")}.</span>`}</div>${ag.bad ? `<div class="errbox" role="alert">${esc(ag.bad)}</div>` : ""}`;
}

// ---- Writing: a draft per file and kind, kept until it is saved or thrown away ----
const agScopes = () => ["personal", "project"].filter(s => ag.data.scopes[s]);
const agDirty = d => JSON.stringify(agFields(d)) !== d.start;
const agFields = d => d.own ? [d.name, d.description, d.model, d.text, d.scope] : [d.text];
const agBegin = d => { d.start = JSON.stringify(agFields(d)); return d; };
function agPrune() { for (const [k, d] of Object.entries(ag.drafts)) if (k !== ag.edit && !agDirty(d)) delete ag.drafts[k]; }  // nothing typed: nothing to keep
// The lead's text names the plugin's folder, which changes with each version: written as {{root}}, which the hook fills in.
const agOrig = a => a.source === "lead" && ag.data.root ? a.original.split(ag.data.root).join("{{root}}") : a.original;
function agTweakDraft(a, kind, scope) {
  const T = a.tweaks[scope], cur = agKind(T);
  if (cur === "replace") kind = "replace";  // one file holds either: a version is changed, never added to from here
  const key = `${agId(a)}|${scope}|${kind}`; if (ag.drafts[key]) return ag.drafts[key];
  const turn = kind === "replace" && cur === "add", text = turn ? `${agOrig(a).trim()}\n\n${agText(T)}\n` : cur ? agText(T) + "\n" : kind === "replace" ? agOrig(a).trim() + "\n" : "";
  return ag.drafts[key] = agBegin({ key, id: agId(a), kind, scope, text, turn, base: T?.hash || "", head: cur === kind ? agHead(T.text) : kind === "replace" ? REPLACE_HEAD : "", crlf: /\r\n/.test(T?.text || "") });
}
function agOwnDraft(a) {
  const key = a ? agId(a) + "|own" : "new"; if (ag.drafts[key]) return ag.drafts[key];
  return ag.drafts[key] = agBegin({ key, id: a ? agId(a) : "new", own: true, scope: a ? a.source : "personal", name: a?.name || "", description: a?.description || "", model: a ? a.model || "" : "inherit", text: a ? a.original + "\n" : "", hash: a?.hash || "" });
}
function agEdit(key) { ag.edit = key; ag.ask = false; ag.say = ag.bad = ""; agPrune(); agDrawAll(); agKeep(); agFocus('textarea[data-f="text"]'); }
function agScopeRow(d, fixed) {
  const P = ag.data.scopes.project;
  return `<fieldset class="agscope"><legend>Where should it apply?</legend>${["personal", "project"].map(s => `<label><input type="radio" name="agscope" data-f="scope" value="${s}" ${d.scope === s ? "checked" : ""} ${fixed && d.scope !== s || s === "project" && !P ? "disabled" : ""}> ${AG_WHERE[s]}${s === "project" && !P ? ` <span class="muted">(this session runs in your home folder, so there is no project)</span>` : ""}</label>`).join("")}</fieldset>`;
}
const agSaveRow = `<div class="row"><span class="count" id="agcount"></span><button class="btn primary" type="button" data-do="save">Save</button><button class="btn" type="button" data-do="drop">Don't save</button></div><div id="agbad" role="alert"></div>`;
function agForm(a, d) {
  const lead = a.source === "lead", other = d.scope === "personal" ? "project" : "personal", o = agKind(a.tweaks[other]), rep = d.kind === "replace", why = a.tweaks[d.scope]?.why;
  const about = !rep ? `Your text comes after the original, which stays as it is: you keep getting its updates.`
    : lead ? "Your text is used instead of the original. You then no longer get the original's updates, so compare the two now and then."
    : `The original can't be taken away: the ${esc(agName(a))} gets it, and after it your version, with the word that yours counts where they differ.`;
  const notes = [d.turn && "The instructions you had added are at the end of this text: saving makes it one version of your own.",
    rep && d.scope === "project" && o && "What you wrote for all your projects is then not used in this project.", d.scope === "personal" && o === "replace" && "This project has its own version, so this text is not used here, only in your other projects.",
    d.scope === "project" && "The file is kept in the project's folder: others who work on the project can get it too.", d.text.includes("{{root}}") && "{{root}} stands for team-kit's own folder: leave it as it is."].filter(Boolean);
  return `<h3 class="agh">${rep ? "Your own version" : "Your own instructions"}</h3><div class="muted agabout">${about}</div>${agScopeRow(d)}${notes.map(n => `<div class="muted agabout">${esc(n)}</div>`).join("")}
    ${why ? `<div class="errbox">Can't save here: ${esc(why)}.</div>` : ""}<div id="agconf"></div>
    <textarea data-f="text" aria-label="${rep ? "Your own version" : "Your own instructions"}" ${rep ? "" : 'placeholder="For example: - Always show me a picture of the result."'}>${esc("\n" + d.text)}</textarea>${agSaveRow}
    <div class="path">${esc(agPath(a, d.scope))}</div>${rep ? "" : `<details class="agorig"><summary>The original, to read along</summary><div class="agtext md">${md(a.original)}</div></details>`}`;
}
const AG_MODELS = [["inherit", "The same as the main conversation"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"], ["fable", "Fable"]];
function agOwnForm(a, d) {
  const isNew = d.key === "new", models = AG_MODELS.some(m => m[0] === d.model) ? AG_MODELS : [[d.model, d.model || "Not chosen: Claude Code decides"], ...AG_MODELS];
  return `<div class="agform">${isNew ? `<label><b>Name</b><input type="text" data-f="name" value="${esc(d.name)}" maxlength="60" autocomplete="off" spellcheck="false" placeholder="release-notes"><span class="muted">Small letters, digits and hyphens.</span></label>` : ""}
    <label><b>What is it for?</b><textarea data-f="description" rows="2" class="short" placeholder="Writes the release notes. Use it when a version is about to go out.">${esc("\n" + d.description)}</textarea><span class="muted">The lead reads this to know when to use it.</span></label>
    ${agScopeRow(d, !isNew)}
    <label><b>Model</b><select data-f="model">${models.map(([v, t]) => `<option value="${esc(v)}" ${v === d.model ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
    <div id="agconf"></div><label><b>Instructions</b><textarea data-f="text" placeholder="You write release notes. Read the commits since the last version, and ...">${esc("\n" + d.text)}</textarea></label></div>${agSaveRow}${a ? `<div class="path">${esc(a.path)}</div>` : ""}`;
}
// The saved text as it is now, when it is not the one this draft began from.
function agNow(d) {
  const a = agBy(d.id); if (d.key === "new") return null;
  if (d.own) return !a ? d.hash ? { gone: true, hash: "gone", back: ag.data.removed.find(u => u.kind === "own" && u.scope === d.scope && u.name === d.name) } : null : a.hash !== d.hash ? { hash: a.hash, text: a.original } : null;
  const T = a?.tweaks[d.scope]; if (!T) { d.base = ""; return null; }  // the file is gone: saving makes it again
  return T.hash !== d.base ? { hash: T.hash, text: agText(T), T } : null;
}
function agConf() {
  const box = $("#agconf"), d = ag.drafts[ag.edit]; if (!box || !d) return;
  const c = agNow(d), was = box.dataset.at || ""; if ((c?.hash || "") === was) return;
  box.dataset.at = c?.hash || "";
  box.innerHTML = c?.gone ? `<div class="warnbox" role="alert"><b>This agent was deleted elsewhere since you began.</b> Your text is still here. ${c.back
    ? `Put the agent back with all its settings, and then save your text in it?<div class="row"><button class="btn" type="button" data-do="revive">Put it back with my text</button></div>`
    : `There is no backup of it. Saving makes a new agent with only what you see here: other settings it had, such as its tools or permissions, are lost.<div class="row"><button class="btn" type="button" data-do="anew">Make it anew from this</button></div>`}</div>` : c ? `<div class="warnbox" role="alert"><b>The saved text was changed elsewhere since you began.</b> Nothing is overwritten: yours is below, this is the saved one now:
    <div class="preview">${esc(c.text) || "(empty)"}</div><div class="row"><button class="btn" type="button" data-do="mine">Save mine instead of it</button><button class="btn" type="button" data-do="both">Put mine under it, then I'll look</button></div></div>` : "";
  agCount();
}
function agFull(d) {  // the file's whole text for the person's changes
  const text = d.text.trim() + "\n", head = d.head || (AG_FM.test(text) ? "---\n\n---\n" : "");  // a text that itself starts with --- lines stays text
  return d.crlf ? (head + text).replace(/\r?\n/g, "\r\n") : head + text;
}
function agCount() {
  const d = ag.drafts[ag.edit], c = $("#agcount"); if (!d || !c) return;
  const a = agBy(d.id), max = d.own ? ag.data.max : ag.data.tweakMax, n = bytes(d.own ? d.text : agFull(d)), need = !d.text.trim() ? "Write the instructions first." : d.own && !d.description.trim() ? "Say what it is for first." : d.own && !d.name ? "Give it a name first." : "";
  const changed = agDirty(d) || d.turn; c.classList.toggle("over", n > max);
  c.textContent = n > max ? `Too long: ${KB(n)}, the most is ${KB(max)}.` : !changed ? "Nothing changed yet." : need || "Not saved yet.";
  agDet.querySelector('[data-do="save"]').disabled = ag.busy || !changed || !!need || n > max || !!agNow(d) || !d.own && !!a?.tweaks[d.scope]?.why;
}
agDet.addEventListener("input", e => {
  const d = ag.drafts[ag.edit], f = e.target.dataset.f; if (!d || !f) return;
  if (f === "name") { const v = e.target.value.toLowerCase().replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/^[^a-z]+/, ""); if (v !== e.target.value) e.target.value = v; }
  if (f === "scope" && !d.own) return agMove(d, e.target.value);
  d[f] = e.target.value; $("#agbad").innerHTML = ""; agCount(); agKeep(); clearTimeout(ag.late); ag.late = setTimeout(agDrawList, 400);  // the card's "not saved yet"
});
// The other scope: a text typed for a file that isn't there yet goes along; where that file has its own text, that one is shown and this one waits.
function agMove(d, scope) {
  const a = agBy(d.id);
  if (d.was?.scope === scope && !ag.drafts[d.was.key]) { ag.drafts[d.was.key] = { ...d.was, text: d.text }; delete ag.drafts[d.key]; return agEdit(d.was.key); }  // back where it came from
  const to = agTweakDraft(a, d.kind, scope);
  if (agDirty(d) && !agDirty(to) && !agOwn(a.tweaks[scope])) { to.text = d.text; to.was = { ...d, was: null }; delete ag.drafts[d.key]; }
  const kept = ag.drafts[d.key] && agDirty(d);
  agEdit(to.key); if (kept) $("#agbad").innerHTML = `<div class="okbox">Your unsaved text for ${AG_WHERE[d.scope].toLowerCase()} is kept: choose it above to go on with it.</div>`;
  agFocus(`[data-f="scope"][value="${scope}"]`);
}
function agRedraw() {  // the form anew under the person's hands: the caret stays
  const f = document.activeElement, at = f && agDet.contains(f) && f.dataset.f ? [f.dataset.f, f.selectionStart, f.selectionEnd, f.scrollTop, agDet.scrollTop] : null; agDraw();
  const t = at && (agDet.querySelector(`[data-f="${at[0]}"]`) || agDet.querySelector('textarea[data-f="text"]')); if (!t) return;
  t.focus({ preventScroll: true }); if (t.dataset.f === at[0]) { try { t.setSelectionRange(at[1], at[2]); } catch {} t.scrollTop = at[3]; } agDet.scrollTop = at[4];
}
async function agSave() {
  const d = ag.drafts[ag.edit], a = agBy(d.id), id = sid, sent = JSON.parse(JSON.stringify(d)); if (ag.busy) return;
  ag.busy = true; agCount();
  const r = d.own ? await saveTweak({ action: d.hash ? "save" : "create", scope: d.scope, name: d.name, description: d.description.trim(), model: d.model, text: d.text.trim() + "\n", ...(d.hash ? { hash: d.hash } : {}) }, "/api/agents")
    : await saveTweak({ action: "write", scope: d.scope, name: agFile(a), base: d.base, text: agFull(d) });
  ag.busy = false; if (id !== sid) return;
  if (!r.ok) {
    await agLoad(); agCount(); const b = $("#agbad");
    if (b && ag.edit === d.key) b.innerHTML = r.conflict && agNow(d) ? "" : `<div class="errbox">Not saved: ${esc(r.error)}. Your text is still here.</div>`;
    return;
  }
  const more = JSON.stringify(agFields(d)) !== JSON.stringify(agFields(sent));  // typed on while it was being saved
  const kept = ag.drafts[d.key] === d, turned = more && kept && d.key === "new";
  if (turned) {  // the agent is there now: what was typed since is an unsaved change to it
    const here = ag.edit === "new", to = `${sent.scope}/${sent.name}`; delete ag.drafts.new;
    Object.assign(d, { key: to + "|own", id: to, name: sent.name, scope: sent.scope, hash: r.hash, start: JSON.stringify(agFields(sent)) }); ag.drafts[d.key] = d;
    if (here) { ag.sel = to; ag.edit = d.key; }
  } else if (more && kept) { d.start = JSON.stringify(agFields(sent)); d.turn = false; d[d.own ? "hash" : "base"] = r.hash || ""; } else if (kept) delete ag.drafts[d.key];
  if (ag.edit === d.key && !more) { ag.edit = null; ag.say = "Saved."; if (d.key === "new") ag.sel = `${d.scope}/${d.name}`; }
  ag.seen = ""; await agLoad(); agDrawList(); if (!ag.edit) { agDraw(); agDet.scrollTop = 0; agFocus("#agname"); } else if (turned && ag.edit === d.key) agRedraw(); else agCount();
  agKeep();
}

// ---- Back to the original, and deleting: first what goes, then an undo ----
function agAsk(a) {
  const n = agMine(a);
  if (!agTeam(a)) return `<div class="agask"><h3 class="agh">Delete ${esc(agName(a))}?</h3><p>The lead can then no longer start it${a.source === "project" ? ", and neither can others who work on this project" : " in any of your projects"}. You can undo this.</p>${agDrafts(agId(a)).length ? `<div class="warnbox">You have text here that is not saved yet. Undo brings it back too, but only in this tab and while it is open.</div>` : ""}<div class="path">${esc(a.path)}</div>
    <div class="row"><button class="btn danger" type="button" data-do="remove" data-hash="${esc(a.hash)}">Delete it</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
  return `<div class="agask"><h3 class="agh">Back to the original</h3><p>This text of yours is removed; the original itself never changed. You can undo it.</p>
    ${n.map(s => { const T = a.tweaks[s], { keep, mine } = agParts(a, T);
      return `<label class="agpick"><input type="checkbox" data-gone="${s}" data-hash="${esc(T.hash)}" ${T.why ? "disabled" : "checked"}> <b>${AG_WHERE[s]}: ${T.mode === "replace" ? "your own version" : "your added instructions"}</b></label>${T.why ? `<div class="errbox">Can't be removed here: ${esc(T.why)}.</div>` : ""}<div class="preview">${esc(mine)}</div>${keep ? `<div class="okbox">Your choices from Settings stay:<div class="preview">${esc(keep.trim())}</div></div>` : ""}`; }).join("")}
    <div class="row"><button class="btn danger" type="button" data-do="remove">Remove it</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
}
async function agRemove(b) {
  const a = agBy(ag.sel), id = sid, items = []; let bad = ""; if (ag.busy) return;
  const picks = agTeam(a) ? [...agDet.querySelectorAll("[data-gone]:checked")].map(x => ({ s: x.dataset.gone, hash: x.dataset.hash })) : [];
  if (agTeam(a) && !picks.length) { $("#agbad").innerHTML = `<div class="errbox">Tick what should go.</div>`; return; }
  ag.busy = true;
  if (!agTeam(a)) {
    const r = await saveTweak({ action: "delete", scope: a.source, name: a.name, hash: b.dataset.hash }, "/api/agents");
    if (r.ok) items.push(r.backup); else bad = r.error;
  } else for (const { s, hash } of picks) {
    const T = a.tweaks[s], { keep } = agParts(a, T), r = await saveTweak({ scope: s, name: agFile(a), base: hash, backup: true, ...(T.link || keep ? { action: "write", text: keep } : { action: "delete" }) });  // a link stays: the file it stands for is emptied
    if (r.ok) items.push(r.backup); else bad = r.error;
  }
  ag.busy = false; if (id !== sid) return;
  ag.ask = false; ag.bad = bad ? `Not removed: ${bad}.` : ""; if (items.length && !agTeam(a)) ag.sel = null;  // an unsaved text in it waits for the undo
  ag.seen = ""; await agLoad(); agDrawAll(); agKeep(); agFocus(`[data-do="undo"][data-backup="${CSS.escape(items[0] || "")}"]`);
}
// The whole file that puts a removed text back beside what is there now, or null when the person has written something
// else there since. The lead's Settings answers are always the present ones, also when that is none.
function agMerge(a, was, T) {
  const now = T ? agParts(a, T) : { keep: "", mine: "" }, old = agParts(a, { text: was });
  if (now.mine || T && agHead(T.text)) return null;
  const lines = t => t.split(/\r?\n/).filter(Boolean).join("\n");
  if (lines(old.keep) === lines(now.keep)) return was;  // to the byte as it was
  const nl = /\r\n/.test(was) ? "\r\n" : "\n", head = agHead(was);
  const own = head + (was.slice(head.length).match(/[^\n]*\n|[^\n]+$/g) || []).filter(l => !QUESTIONS.some(Q => isAnswer(Q, l))).join("");
  // Past the limit the hook reads no further: then the answers go first, so that they keep counting.
  if (bytes(own + now.keep) > ag.data.tweakMax) return head + lines(now.keep).split("\n").map(l => l && l + nl).join("") + own.slice(head.length);
  return own + (own && !own.endsWith("\n") && now.keep ? nl : "") + lines(now.keep).split("\n").map(l => l && l + nl).join("");
}
async function agUndo(backup) {
  const id = sid; if (ag.busy) return;
  ag.busy = true; delete ag.failed[backup]; await agLoad();  // what is there now
  const u = id === sid && ag.data?.removed.find(x => x.backup === backup); let r = { ok: false, error: "it is not in the backups any more" };
  if (u?.kind === "own") r = await saveTweak({ action: "restore", scope: u.scope, name: u.name, backup }, "/api/agents");
  else if (u) {
    const a = ag.data.agents.find(x => agTeam(x) && agFile(x) === u.name), T = a.tweaks[u.scope], text = agMerge(a, u.text, T);
    r = text === null ? { ok: false, error: "you have written something else there since" } : await saveTweak({ action: "write", scope: u.scope, name: u.name, text, base: T?.hash || "", restored: backup });
  }
  ag.busy = false; if (id !== sid) return;
  if (!r.ok) ag.failed[backup] = r.error;
  ag.seen = ""; await agLoad();
  if (r.ok && !ag.edit) { agPick(u.kind === "own" ? `${u.scope}/${u.name}` : u.name === "lead" ? "lead/lead" : `plugin/team-kit:${u.name}`); ag.say = "Put back."; agDraw(); agFocus("#agname"); }
  agDrawList(); agCount(); agKeep();
}
// The agent this draft is of was deleted: back with every field it had, then the draft on top of it.
async function agRevive(d) {
  const back = agNow(d)?.back, id = sid; if (!back || ag.busy) return;
  ag.busy = true; agCount();
  const r = await saveTweak({ action: "restore", scope: d.scope, name: d.name, backup: back.backup }, "/api/agents");
  ag.busy = false; if (id !== sid) return;
  await agLoad(); agConf(); agCount();
  if (!r.ok && !r.conflict) $("#agbad").innerHTML = `<div class="errbox">Not put back: ${esc(r.error)}. Your text is still here.</div>`;
  else if (!agNow(d)) await agSave();  // changed before it was deleted: both texts are shown instead
}
agBox.addEventListener("click", e => {
  const go = e.target.closest("[data-edit]"), b = e.target.closest("[data-do]"), d = ag.drafts[ag.edit], a = agBy(ag.sel);
  if (go) return agEdit(go.dataset.edit);
  if (!b) return;
  const kindAt = k => agScopes().find(s => agKind(a.tweaks[s]) === k);
  const does = {
    add: () => agEdit(agTweakDraft(a, "add", kindAt("add") || agScopes().find(s => !agOwn(a.tweaks[s]))).key),
    replace: () => agEdit(agTweakDraft(a, "replace", kindAt("replace") || "personal").key),
    own: () => agEdit(agOwnDraft(a).key),
    ask: () => { ag.ask = true; ag.say = ag.bad = ""; agDraw(); agFocus('[data-do="keep"]'); },
    keep: () => { ag.ask = false; agDraw(); agFocus('[data-do="ask"]'); },
    save: agSave, remove: () => agRemove(b), undo: () => agUndo(b.dataset.backup), revive: () => agRevive(d), anew: () => { d.hash = ""; agConf(); agSave(); },
    undone: () => { delete ag.failed[b.dataset.backup]; try { localStorage.setItem(AG_HIDE, JSON.stringify([...agHidden(), b.dataset.backup].slice(-200))); } catch {} agDrawGone(); },
    drop: () => {
      if (agDirty(d) && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = "Throw my text away"; b.classList.add("danger"); return; }
      delete ag.drafts[d.key]; ag.edit = null; if (ag.sel === "new") { agPick(null); return agFocus('[data-ag="new"]'); } agDrawAll(); agKeep(); agFocus("#agname");
    },
    mine: () => { const c = agNow(d); if (!c) return; d[d.own ? "hash" : "base"] = c.hash; if (c.T) d.crlf = /\r\n/.test(c.T.text); agConf(); agSave(); },
    both: () => {
      const c = agNow(d); if (!c) return;
      if (c.T && agOwn(c.T)) { const kind = agKind(c.T), key = `${d.id}|${d.scope}|${kind}`; delete ag.drafts[d.key]; Object.assign(d, { kind, key, head: agHead(c.T.text), turn: false }); ag.drafts[key] = d; ag.edit = key; }
      d.text = `${c.text.trim()}\n\n${d.text.trim()}\n`; d[d.own ? "hash" : "base"] = c.hash; agDrawAll(); agKeep(); agFocus('textarea[data-f="text"]');
    },
  }[b.dataset.do];
  does?.();
});
agBox.addEventListener("click", e => {
  const c = e.target.closest("[data-ag]"), t = e.target.closest("[data-tab]");
  if (c) { agPick(c.dataset.ag); return agFocus(ag.edit ? '[data-f="name"]' : "#agname"); }
  if (t) { ag.tab = t.dataset.tab; ag.say = ag.bad = ""; agDraw(); agKeep(); agFocus(`[data-tab="${ag.tab}"]`); }
});
$("#agall").onclick = () => { const id = ag.sel; agPick(null); agFocus(`[data-ag="${CSS.escape(id)}"]`); };
