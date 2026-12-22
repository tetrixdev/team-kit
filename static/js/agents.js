// The Agents page's reading and writing panel: one agent's instructions, the person's changes to them, and new agents;
// its list (the Partner, a row per project, the template) and the projects are in projects.js. An agent comes from the
// template (/api/agents) or from a project (/api/projects; then it has pid, and one scope: "here"). It stands in the timeline's place, as a window at full width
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
// Another session has its own view, and the first call after a reload brings it back. Called once before anything can
// open or write here (main.js, openAgents) and with every new live connection: that one comes after the first picture.
function agentsLive() {
  if (ag.sid === sid) { if (ag.open) agLoad(); return; }
  agKeep();
  let was = {}; try { was = JSON.parse(sessionStorage.getItem("teamKitAgents:" + sid)) || {}; } catch {}
  if (!ag.sid && ag.open) was = { open: true, sel: ag.sel, tab: ag.tab, edit: ag.edit, drafts: { ...was.drafts, ...ag.drafts } };  // opened before the page knew its session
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
    const [r, pj] = await Promise.all([askOwn(`/api/agents?id=${encodeURIComponent(id)}`), pjLoad(id)]);
    if (!r.ok) throw new Error(r.status === 403 ? "The page is older than the server: reload it." : `The org chart server answered ${r.status}.`);
    const d = { ...await r.json(), pj }; if (id !== sid) return;
    const now = JSON.stringify(d), first = !ag.data, same = now === ag.seen; ag.data = d; ag.seen = now; ag.error = "";
    if (same && !first) return;
    agDrawList(); if (first || !(ag.edit || ag.ask)) agDraw(); else agConf();  // never under the person's hands: a save finds a change by its hash
  } catch (e) { if (id !== sid) return; ag.error = e.name === "TypeError" || e.name === "TimeoutError" ? "The org chart server does not answer. Run /team-chart in Claude Code to start it again." : e.message; if (!ag.data) agDrawAll(); }
}
setInterval(() => { if (ag.open && document.visibilityState === "visible") agLoad(); }, 15000);  // files changed by an editor or a teammate
const agId = a => a.pid ? `m/${a.pid}/${a.type}` : a.source + "/" + a.type;
const agBy = id => ag.data?.agents.find(a => agId(a) === id) || pjAgent(id);
const agTeam = a => a.pid ? a.source !== "added" : a.source === "lead" || a.source === "plugin";  // it has an original that the person's text is added to
const agName = a => a.source === "lead" ? "Lead" : short(a.name || a.type);
const agFile = a => a.source === "lead" ? "lead" : short(a.type);
const agWhat = a => a.source === "lead" ? "Agrees the goal, briefs the helpers, checks their claims and reports back." : a.description;
const agFirst = s => (String(s || "").match(/^.*?[.!?](?=\s|$)/s)?.[0] || String(s || "")).trim();
const agBadge = (a, cls = "") => badge(a.type, agName(a).slice(0, 1).toUpperCase(), cls, pjInk(a));
const AG_WHERE = { personal: "In the template, for every project", project: "Only in this session's folder", here: "In this project" };

// ---- The person's changes: one file per scope, beside the original (add) or instead of it (replace) ----
const AG_FM = /^[\s\uFEFF]*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;
const agHead = t => String(t || "").match(AG_FM)?.[0] || "";
const agOwn = T => T?.body ? T : null;  // body: the text the hook takes from it; a file with nothing in it changes nothing
const agKind = T => agOwn(T) ? T.mode : null;
const agText = T => T.text.slice(agHead(T.text).length).replace(/\r\n/g, "\n").trim();  // all of it, also what is over the limit
const agChanges = a => ["personal", "project", "here"].filter(s => agOwn(a.tweaks?.[s]));
// The lead's file also holds the answers given in Settings, one line each (isAnswer in setup.js): those are not the
// person's instructions, and going back to the original keeps them. keep: those lines; mine: whether there is more.
const agParts = (a, T) => { const rows = T.text.slice(agHead(T.text).length).match(/[^\n]*\n|[^\n]+$/g) || [], set = l => a.source === "lead" && !a.pid && QUESTIONS.some(Q => isAnswer(Q, l));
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
  if (sid && ag.sid !== sid) agentsLive();  // what this tab kept first, else it would replace what is opened now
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
const agIsNew = id => id === "new" || id === "p/new" || /^add\//.test(id || "");  // a form for something that is not there yet: its draft has the same name
function agPick(id) {
  Object.assign(ag, { sel: id, tab: "now", edit: null, ask: false, say: "", bad: "" }); agPrune();
  if (agIsNew(id)) { id === "p/new" ? pjDraft(null) : agOwnDraft(null, id); ag.edit = id; }
  agDrawAll(); agDet.scrollTop = 0; agKeep();
}
const agFocus = s => agBox.querySelector(s)?.focus();
function agBack() {  // one step: from the text being written to reading, to all agents, to the timeline
  if (ag.ask || ag.edit && !agIsNew(ag.sel)) { ag.ask = false; ag.edit = null; ag.bad = ""; agPrune(); agDrawAll(); agKeep(); agFocus("#agname"); }
  else if (ag.sel) { const id = ag.sel; agPick(null); agFocus(`[data-ag="${CSS.escape(id)}"]`); }
  else closeAgents();
}
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !ag.open || e.defaultPrevented || e.isComposing || $("#setup").classList.contains("open") || $("#drawer").classList.contains("open")) return;
  e.preventDefault(); agBack();
});

// ---- The list ----
function agDrawList() {
  agBox.classList.toggle("one", !!ag.sel);
  agDrawGone();
  if (!ag.data) { agList.innerHTML = `<div class="${ag.error ? "errbox" : "muted"}">${esc(ag.error || "loading…")}</div>`; return; }
  const f = agList.contains(document.activeElement) ? document.activeElement.dataset.ag : null;
  agList.innerHTML = pjList();
  if (f) agFocus(`[data-ag="${CSS.escape(f)}"]`);
}
// What was removed, one line per agent and scope, until it is put back or the person hides the line; for a week.
const AG_HIDE = "teamKitAgentsHidden", agHidden = () => { try { return JSON.parse(localStorage.getItem(AG_HIDE)) || []; } catch { return []; } };
const agGoneAll = () => [...ag.data?.removed || [], ...ag.data?.pj?.removed || []];
const agGone = () => { const hid = agHidden(); return agGoneAll().filter(u => ag.failed[u.backup] || !hid.includes(u.backup) && Date.now() / 1000 - u.at < 7 * 86400); };
function agDrawGone() {
  const box = $("#agundo"), us = agGone(), at = box.contains(document.activeElement) ? document.activeElement : null; box.hidden = !us.length;
  const html = us.map(u => { const who = u.name === "lead" && u.kind === "tweak" ? "Lead" : agCap(short(u.name)), bad = ag.failed[u.backup], key = `data-backup="${esc(u.backup)}"`;
    return `<div class="agun"><span>${esc(u.project ? pjGone(u) : `${who}${u.kind === "own" ? " is deleted" : ": your change is removed"} (${agWhere(u.scope)}).`)}</span><button class="btn" type="button" data-do="undo" ${key}>Undo</button><button class="btn" type="button" data-do="undone" ${key} aria-label="Hide this line">OK</button>${bad ? `<span class="bad" role="alert">Not put back: ${esc(bad)}. This is the text, to copy:</span><div class="preview" tabindex="0">${esc(u.text)}</div>` : ""}</div>`; }).join("");
  if (box.dataset.html === html) return;  // a text being selected stays selected
  box.dataset.html = html; box.innerHTML = html;
  if (at) box.querySelector(`[data-do="${at.dataset.do}"][data-backup="${CSS.escape(at.dataset.backup || "")}"]`)?.focus();
}
const agWhere = s => AG_WHERE[s][0].toLowerCase() + AG_WHERE[s].slice(1);
const agDrawAll = () => { agDrawList(); agDraw(); };

// ---- One agent ----
function agWhen(a) {
  if (a?.pid) return pjWhen(a);
  if (a?.source === "lead") return "A change applies to new sessions. This conversation keeps the instructions it started with, also when it is resumed.";
  if (a && agTeam(a)) return `A change applies to the next ${agName(a)} that starts, in this session too. One that is already running keeps what it started with.`;
  return "Claude Code notices a new or changed agent within a few seconds; the next one that starts uses it. One that is already running keeps what it started with. If the lead can't find it, start a new session.";
}
const agModel = m => !m || m === "inherit" ? "the same as the main conversation" : m;
function agTop(a) {
  const src = a.pid ? pjOf(a.pid).name : { lead: "In the template, not running", plugin: "In the template, not running", personal: "In the template: your own, for every project", project: "Your own, only in this session's folder" }[a.source];
  const tools = Array.isArray(a.tools) ? a.tools.join(", ") : a.tools;
  return `<div class="agtop">${agBadge(a, "lg")}<div><h2 id="agname" tabindex="-1">${esc(agName(a))}</h2><div class="muted">${esc(src)}${a.source === "lead" ? "" : ` · model: ${esc(agModel(a.model))}`}${tools ? ` · tools: ${esc(tools)}` : ""}</div></div></div>
    <p class="agwhat">${esc(agWhat(a))}</p>${pjFrom(a)}`;
}
const agTabs = a => a.pid ? { now: a.state === "left_out" ? "What it would get" : "What it gets here", original: "The template", mine: "Changed here" } : { now: "In use now", original: "Original", mine: "My changes" };
function agRead(a) {
  const n = agChanges(a), team = agTeam(a), rep = s => agKind(a.tweaks[s]) === "replace";
  let text = team && ag.tab === "original" ? a.original : a.effective ?? a.original, body;
  if (team && ag.tab === "mine") {
    body = !n.length ? `<p class="muted">You have not changed anything here: the ${a.pid ? "template" : "original"} is in use.</p>` : n.map(s => {
      const dead = s === "personal" && n.includes("project") && rep("project");
      return `<section class="agmine"><h3>${AG_WHERE[s]}: ${rep(s) ? "your own version" : `added to the ${a.pid ? "template" : "original"}`}</h3><div class="path">${esc(a.tweaks[s].link || agPath(a, s))}</div>
        ${dead ? `<div class="warnbox">Not used here: this folder has its own version.</div>` : ""}<div class="md">${md(agText(a.tweaks[s]))}</div></section>`; }).join("");
  } else body = `<div class="md">${(text || "").trim() ? md(text) : '<span class="muted">It has no instructions yet.</span>'}</div>`;
  const about = !team || a.pid || ag.tab !== "now" ? "" : !n.length ? "This is the original; you have not changed it."
    : n.some(rep) ? a.source === "lead" ? "Your own version, used instead of the original." : "This is what the helper gets: the original, and after it your own version, with the word that yours counts where they differ."
    : agMine(a).length ? "The original, with your own instructions after it." : "The original, with your choices from Settings after it.";
  return `${team ? `<div class="wins" role="group" aria-label="Which text">${Object.entries(agTabs(a)).map(([k, t]) => `<button type="button" data-tab="${k}" aria-pressed="${ag.tab === k}">${t}${k === "mine" && n.length ? ` (${n.length})` : ""}</button>`).join("")}</div>` : ""}
    ${about ? `<div class="muted agabout">${about}</div>` : ""}<div class="agtext">${body}</div>`;
}
const agPath = (a, s) => a.pid ? a.source === "added" ? a.path || "" : `${pjOf(a.pid).dir}/${agFile(a)}.md` : a.source === "personal" || a.source === "project" ? a.path || "" : `${ag.data.scopes?.[s]?.dir || (s === "personal" ? "~/.claude/team-kit" : ".claude/team-kit")}/${agFile(a)}.md`;
function agDraw() {
  if (!ag.sel || !ag.data) { agDet.innerHTML = ""; return; }
  const a = agBy(ag.sel), d = ag.drafts[ag.edit], shut = `<button class="hbtn icon agx" type="button" data-do="shut" title="Close" aria-label="Close">${fi("f00d")}<span>&larr; All projects</span></button>`, own = pjPanel(d);
  if (own) { agDet.innerHTML = shut + own; if (d) { agConf(); agCount(); } return; }
  if (!a && !d) { agDet.innerHTML = `${shut}<p class="muted" id="agname" tabindex="-1">This is no longer there.</p>${agUnsaved(ag.sel)}`; return; }
  agDet.innerHTML = `${shut}${a ? agTop(a) : `<div class="agtop"><h2 id="agname" tabindex="-1">${d.fresh ? `New member${d.pid ? ` for ${esc(pjName(d.pid))}` : " of the template"}` : esc(agCap(agLostName(d)))}</h2></div>`}${!a && agMissing(d) ? "" : `<div class="agwhen">${fi("f017")}<span>${esc(agWhen(a || d))}</span></div>`}
    ${ag.say ? `<div class="okbox" role="status">${esc(ag.say)}</div>` : ""}${d ? d.own ? agOwnForm(a, d) : a ? agForm(a, d) : agLostForm(d) : a.original === undefined ? `<div class="${a.bad ? "errbox" : "muted"}">${a.bad ? `Its instructions can't be read: ${esc(a.bad)}.` : "loading…"}</div>` : ag.ask ? agAsk(a) : agActs(a) + agRead(a)}`;
  if (a?.pid && a.original === undefined && !a.bad) pjFill(ag.data.pj, ag.sel).then(got => { if (!got || agBy(ag.sel)?.type !== a.type || !agDet.childNodes.length) return; const f = document.activeElement?.id; agRedraw(); if (f === "agname") agFocus("#agname"); });
  if (d) { agConf(); agCount(); }
}
const agBtn = (act, t, cls = "") => `<button class="btn ${cls}" type="button" data-do="${act}">${t}</button>`;
const agUnsaved = id => agDrafts(id).map(d => `<div class="warnbox">You have text here that is not saved yet${d.own || d.proj || d.scope === "here" ? "" : ` (${agWhere(d.scope)})`}. <button class="link" type="button" data-edit="${esc(d.key)}">Continue writing</button></div>`).join("");
function agActs(a) {
  const has = k => agScopes(a).some(s => agKind(a.tweaks?.[s]) === k), room = agScopes(a).some(s => agKind(a.tweaks?.[s]) !== "replace"), here = a.pid ? "here" : "of my own";
  const no = `<span class="muted">Can't be changed here: ${esc(a.why || "the file can't be written")}.</span>`;
  return `${agUnsaved(agId(a))}
    <div class="row agacts">${a.locked ? `<span class="muted">Can't be changed here: ${esc(a.locked.replace(/\.$/, ""))}.</span>` : a.state === "left_out" ? agBtn("use", "Use again", "primary") : agTeam(a) ? (room ? agBtn("add", has("add") ? "Change my own instructions" : `Add instructions ${here}`) : "")
      + agBtn("replace", has("replace") ? "Change my own version" : a.source === "lead" ? "Replace with my own version" : "Add my own version that goes first")
      + (agMine(a).length ? agBtn("ask", a.pid ? "Follow the template again" : "Back to the original") : "") + (a.pid && a.source !== "lead" ? agBtn("leave", "Leave out of this project") : "")
      : a.editable ? agBtn("own", "Change") + agBtn("ask", a.pid ? "Remove from this project" : "Delete", "danger") : no}</div>${ag.bad ? `<div class="errbox" role="alert">${esc(ag.bad)}</div>` : ""}`;
}

// ---- Writing: a draft per file and kind, kept until it is saved or thrown away ----
const agScopes = a => a.pid ? ["here"] : ["personal", "project"].filter(s => ag.data.scopes[s]);
const agDirty = d => JSON.stringify(agFields(d)) !== d.start;
const agFields = d => d.proj ? [d.name, d.goal, d.places, d.text] : d.own ? [d.name, d.description, d.model, d.text, d.scope] : [d.text];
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
function agOwnDraft(a, form = "new") {  // form: which of the new ones, "new" (in the template) or "add/<project>"
  const key = a ? agId(a) + "|own" : form, pid = a ? a.pid : form.slice(4); if (ag.drafts[key]) return ag.drafts[key];
  return ag.drafts[key] = agBegin({ key, id: a ? agId(a) : form, fresh: !a, own: true, pid, scope: pid ? "here" : a ? a.source : "personal", name: a?.name || "", description: a?.description || "", model: a ? a.model || "" : "inherit", text: a ? a.original + "\n" : "", hash: a?.hash || "" });
}
function agEdit(key) { ag.edit = key; ag.ask = false; ag.say = ag.bad = ""; agPrune(); agDrawAll(); agKeep(); agFocus('textarea[data-f="text"]'); }
function agScopeRow(d, fixed) {
  const P = ag.data.scopes.project;
  return `<fieldset class="agscope"><legend>Where should it apply?</legend>${["personal", "project"].map(s => `<label><input type="radio" name="agscope" data-f="scope" value="${s}" ${d.scope === s ? "checked" : ""} ${fixed && d.scope !== s || s === "project" && !P ? "disabled" : ""}> ${AG_WHERE[s]}${s === "project" && !P ? ` <span class="muted">(this session runs in your home folder)</span>` : ""}</label>`).join("")}</fieldset>`;
}
const agSaveRow = (save = "Save") => `<div class="row"><span class="count" id="agcount"></span><button class="btn primary" type="button" data-do="save">${save}</button><button class="btn" type="button" data-do="drop">Don't save</button></div><div id="agbad" role="alert"></div>`;
function agForm(a, d) {
  const lead = a.source === "lead", other = d.scope === "personal" ? "project" : "personal", o = agKind(a.tweaks[other]), rep = d.kind === "replace", why = a.tweaks[d.scope]?.why;
  const about = a.pid ? !rep ? "Your text comes after the template's, which stays as it is: later changes of the template count here too." : lead ? "In this project your text is used instead of the template's. Later changes of the template then no longer reach it."
      : `The original can't be taken away: the ${esc(agName(a))} gets it, and after it your version for this project, with the word that yours counts where they differ.`
    : !rep ? `Your text comes after the original, which stays as it is: you keep getting its updates.`
    : lead ? "Your text is used instead of the original. You then no longer get the original's updates, so compare the two now and then."
    : `The original can't be taken away: the ${esc(agName(a))} gets it, and after it your version, with the word that yours counts where they differ.`;
  const notes = [d.turn && "The instructions you had added are at the end of this text: saving makes it one version of your own.",
    rep && d.scope === "project" && o && "What you wrote in the template is then not used in this folder.", d.scope === "personal" && o === "replace" && "This session's folder has its own version, so this text is not used here, only elsewhere.",
    d.scope === "project" && "The file is kept in that folder: others who work in it can get it too.", d.scope === "personal" && pjReach(a), d.text.includes("{{root}}") && "{{root}} stands for team-kit's own folder: leave it as it is."].filter(Boolean);
  return `<h3 class="agh">${rep ? "Your own version" : "Your own instructions"}</h3><div class="muted agabout">${about}</div>${a.pid ? "" : agScopeRow(d)}${notes.map(n => `<div class="muted agabout">${esc(n)}</div>`).join("")}
    ${why ? `<div class="errbox">Can't save here: ${esc(why)}.</div>` : ""}<div id="agconf"></div>
    <textarea data-f="text" aria-label="${rep ? "Your own version" : "Your own instructions"}" ${rep ? "" : 'placeholder="For example: - Always show me a picture of the result."'}>${esc("\n" + d.text)}</textarea>${agSaveRow()}
    <div class="path">${esc(agPath(a, d.scope))}</div>${rep ? "" : `<details class="agorig"><summary>The ${a.pid ? "template" : "original"}, to read along</summary><div class="agtext md">${md(a.original || "")}</div></details>`}`;
}
const AG_MODELS = [["inherit", "The same as the main conversation"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"], ["fable", "Fable"]];
function agOwnForm(a, d) {
  const isNew = d.fresh, models = AG_MODELS.some(m => m[0] === d.model) ? AG_MODELS : [[d.model, d.model || "Not chosen: Claude Code decides"], ...AG_MODELS];
  return `<div class="agform">${isNew ? `<label><b>Name</b><input type="text" data-f="name" value="${esc(d.name)}" maxlength="60" autocomplete="off" spellcheck="false" placeholder="release-notes"><span class="muted">Small letters, digits and hyphens.</span></label>` : ""}
    <label><b>What is it for?</b><textarea data-f="description" rows="2" class="short" placeholder="Writes the release notes. Use it when a version is about to go out.">${esc("\n" + d.description)}</textarea><span class="muted">The lead reads this to know when to use it.</span></label>
    ${d.pid ? "" : agScopeRow(d, !isNew)}
    <label><b>Model</b><select data-f="model">${models.map(([v, t]) => `<option value="${esc(v)}" ${v === d.model ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
    <div id="agconf"></div><label><b>Instructions</b><textarea data-f="text" placeholder="You write release notes. Read the commits since the last version, and ...">${esc("\n" + d.text)}</textarea></label></div>${agSaveRow()}${a ? `<div class="path">${esc(a.path)}</div>` : ""}`;
}
// A change to something that is not there any more: its text stays readable, and can be saved once that is put back.
const agLostForm = d => `<h3 class="agh">Your text for it</h3><div id="agconf"></div><textarea data-f="text" aria-label="Your text for it">${esc("\n" + d.text)}</textarea>${agSaveRow()}`;
const agPid = d => d.proj ? d.fresh ? "" : d.id.slice(2) : d.pid || d.id.match(/^m\/([^/]+)\//)?.[1] || "";
const agLost = () => Object.values(ag.drafts).filter(d => agDirty(d) && agNow(d)?.gone);
const agLostName = d => d.proj ? d.name || "project" : `${d.fresh ? d.name || "a new member" : d.own ? d.name : short(d.id.split("/").pop())}${agPid(d) ? ` in ${pjName(agPid(d))}` : ""}`;
// What this draft belongs to is not there: null when it is, else what can put it back (back: from the backups).
function agMissing(d) {
  const pid = agPid(d), gone = f => ({ gone: true, hash: "gone", back: agGoneAll().find(f) });
  if (pid && !pjOf(pid)) return ag.data.pj.error ? { wait: true, hash: "wait" } : gone(u => u.kind === "project" && u.project === pid);
  if (d.proj || d.fresh || agBy(d.id)) return null;
  if (d.own) return !d.hash ? null : gone(u => pid ? u.kind === "member" && u.project === pid && u.name === d.name : u.kind === "own" && u.scope === d.scope && u.name === d.name);
  return gone(u => u.kind === "own" && u.scope === "personal" && u.name === short(d.id.split("/").pop()));  // a project's change to a member that left the template
}
// The saved text as it is now, when it is not the one this draft began from.
function agNow(d) {
  const no = agMissing(d); if (no || d.fresh) return no;
  if (d.proj) return pjNow(d);
  const a = agBy(d.id);
  if (d.own) return !a || a.hash === d.hash ? null : a.original === undefined ? { wait: true, hash: "wait", why: "It was changed elsewhere, and the text saved now can't be read." } : { hash: a.hash, text: a.original };
  const T = a?.tweaks[d.scope]; if (!T) { d.base = ""; return null; }  // the file is gone: saving makes it again
  return T.hash !== d.base ? { hash: T.hash, text: agText(T), T } : null;
}
function agConf() {
  const box = $("#agconf"), d = ag.drafts[ag.edit]; if (!box || !d) return;
  const c = agNow(d), was = box.dataset.at || ""; if ((c?.hash || "") === was) return;
  box.dataset.at = c?.hash || "";
  const pid = agPid(d), whole = pid && !pjOf(pid) && !d.proj;  // the project it is in went, not only this
  box.innerHTML = c?.wait ? `<div class="warnbox" role="alert">${esc(c.why || ag.data.pj.error)} Your text is still here, and can be saved once that can be read again.</div>`
    : c?.gone ? `<div class="warnbox" role="alert"><b>${whole ? `The project ${esc(pjName(pid))}` : "This"} was deleted elsewhere since you began.</b> Your text is still here. ${c.back
    ? `Put ${whole ? "the project" : "it"} back ${whole ? "with everything in it" : "with all its settings"}, and then save your text in it?<div class="row"><button class="btn" type="button" data-do="revive">Put ${whole ? "the project" : "it"} back with my text</button></div>`
    : whole || !d.own && !d.proj ? "There is no backup of it, so this text can't be saved there. Copy what you want to keep."
    : `There is no backup of it. Saving makes a new one with only what you see here: ${d.proj ? "changes to its team and members added there" : "other settings it had, such as its tools or permissions,"} are lost.<div class="row"><button class="btn" type="button" data-do="anew">Make it anew from this</button></div>`}</div>` : c ? `<div class="warnbox" role="alert"><b>The saved text was changed elsewhere since you began.</b> Nothing is overwritten: yours is below, this is the saved one now:
    <div class="preview">${esc(c.all || c.text) || "(empty)"}</div><div class="row"><button class="btn" type="button" data-do="mine">Save mine instead of it</button><button class="btn" type="button" data-do="both">Put mine under it, then I'll look</button></div></div>` : "";
  agCount();
}
function agFull(d) {  // the file's whole text for the person's changes
  const text = d.text.trim() + "\n", head = d.head || (AG_FM.test(text) ? "---\n\n---\n" : "");  // a text that itself starts with --- lines stays text
  return d.crlf ? (head + text).replace(/\r?\n/g, "\r\n") : head + text;
}
function agCount() {
  const d = ag.drafts[ag.edit], c = $("#agcount"); if (!d || !c) return;
  const a = agBy(d.id), max = d.own || d.proj ? ag.data.max : ag.data.tweakMax, n = bytes(d.own || d.proj ? d.text : agFull(d)), need = d.proj ? d.name.trim() ? "" : "Give it a name first." : !d.text.trim() ? "Write the instructions first." : d.own && !d.description.trim() ? "Say what it is for first." : d.own && !d.name ? "Give it a name first." : "";
  const changed = agDirty(d) || d.turn; c.classList.toggle("over", n > max);
  c.textContent = n > max ? `Too long: ${KB(n)}, the most is ${KB(max)}.` : !changed ? "Nothing changed yet." : need || "Not saved yet.";
  agDet.querySelector('[data-do="save"]').disabled = ag.busy || !changed || !!need || n > max || !!agNow(d) || !d.own && !d.proj && !!a?.tweaks[d.scope]?.why;
}
agDet.addEventListener("input", e => {
  const d = ag.drafts[ag.edit], f = e.target.dataset.f; if (!d || !f) return;
  if (d.proj && pjTyped(d, f, e.target.value)) { $("#agbad").innerHTML = ""; agCount(); return agKeep(); }
  if (f === "name" && !d.proj) { const v = e.target.value.toLowerCase().replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/^[^a-z]+/, ""); if (v !== e.target.value) e.target.value = v; }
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
  agEdit(to.key); if (kept) $("#agbad").innerHTML = `<div class="okbox">Your unsaved text (${agWhere(d.scope)}) is kept: choose it above to go on with it.</div>`;
  agFocus(`[data-f="scope"][value="${scope}"]`);
}
function agRedraw() {  // the form anew under the person's hands: the caret stays
  const f = document.activeElement, at = f && agDet.contains(f) && f.dataset.f ? [f.dataset.f, f.selectionStart, f.selectionEnd, f.scrollTop, agDet.scrollTop] : null; agDraw();
  const t = at && (agDet.querySelector(`[data-f="${at[0]}"]`) || agDet.querySelector('textarea[data-f="text"]')); if (!t) return;
  t.focus({ preventScroll: true }); if (t.dataset.f === at[0]) { try { t.setSelectionRange(at[1], at[2]); } catch {} t.scrollTop = at[3]; } agDet.scrollTop = at[4];
}
async function agSave() {
  const d = ag.drafts[ag.edit], a = agBy(d.id), id = sid, sent = JSON.parse(JSON.stringify(d)); if (ag.busy || agNow(d)) return;
  ag.busy = true; agCount();
  const r = d.proj || d.pid || a?.pid ? await pjSend(a, d) : d.own ? await saveTweak({ action: d.hash ? "save" : "create", scope: d.scope, name: d.name, description: d.description.trim(), model: d.model, text: d.text.trim() + "\n", ...(d.hash ? { hash: d.hash } : {}) }, "/api/agents")
    : await saveTweak({ action: "write", scope: d.scope, name: agFile(a), base: d.base, text: agFull(d) });
  ag.busy = false; if (id !== sid) return;
  if (!r.ok) {
    await agLoad(); agCount(); const b = $("#agbad");
    if (b && ag.edit === d.key) b.innerHTML = r.conflict && agNow(d) ? "" : `<div class="errbox">Not saved: ${esc(r.error)}. Your text is still here.</div>`;
    return;
  }
  const more = JSON.stringify(agFields(d)) !== JSON.stringify(agFields(sent));  // typed on while it was being saved
  const kept = ag.drafts[d.key] === d, made = d.fresh && (d.proj ? `p/${r.id}` : d.pid ? `m/${d.pid}/team-kit:${sent.name}` : `${sent.scope}/${sent.name}`), turned = more && kept && d.fresh;
  if (turned) {  // the agent is there now: what was typed since is an unsaved change to it
    const here = ag.edit === d.key, to = made; delete ag.drafts[d.key];
    Object.assign(d, { key: to + (d.proj ? "|proj" : "|own"), id: to, fresh: false, ...(d.proj ? {} : { name: sent.name, scope: sent.scope }), hash: r.hash, start: JSON.stringify(agFields(sent)) }); ag.drafts[d.key] = d;
    if (here) { ag.sel = to; ag.edit = d.key; }
  } else if (more && kept) { d.start = JSON.stringify(agFields(sent)); d.turn = false; d[d.own || d.proj ? "hash" : "base"] = r.hash || ""; } else if (kept) delete ag.drafts[d.key];
  if (ag.edit === d.key && !more) { ag.edit = null; ag.say = pjSaid(a, d); if (made) ag.sel = made; }
  ag.seen = ""; await agLoad(); agDrawList(); if (!ag.edit) { agDraw(); agDet.scrollTop = 0; agFocus("#agname"); } else if (turned && ag.edit === d.key) agRedraw(); else agCount();
  agKeep();
}

// ---- Back to the original, and deleting: first what goes, then an undo ----
function agAsk(a) {
  const n = agMine(a);
  if (a.pid) return pjAsk(a);
  if (!agTeam(a)) return `<div class="agask"><h3 class="agh">Delete ${esc(agName(a))}?</h3><p>The lead can then no longer start it${a.source === "project" ? ", and neither can others who work in this folder" : " in any of your projects"}. You can undo this.</p>${agDrafts(agId(a)).length ? `<div class="warnbox">You have text here that is not saved yet. Undo brings it back too, but only in this tab and while it is open.</div>` : ""}<div class="path">${esc(a.path)}</div>
    <div class="row"><button class="btn danger" type="button" data-do="remove" data-hash="${esc(a.hash)}">Delete it</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
  return `<div class="agask"><h3 class="agh">Back to the original</h3><p>This text of yours is removed; the original itself never changed. You can undo it.${n.includes("personal") && pjReach(a) ? " " + esc(pjReach(a)) : ""}</p>
    ${n.map(s => { const T = a.tweaks[s], { keep, mine } = agParts(a, T);
      return `<label class="agpick"><input type="checkbox" data-gone="${s}" data-hash="${esc(T.hash)}" ${T.why ? "disabled" : "checked"}> <b>${AG_WHERE[s]}: ${T.mode === "replace" ? "your own version" : "your added instructions"}</b></label>${T.why ? `<div class="errbox">Can't be removed here: ${esc(T.why)}.</div>` : ""}<div class="preview">${esc(mine)}</div>${keep ? `<div class="okbox">Your choices from Settings stay:<div class="preview">${esc(keep.trim())}</div></div>` : ""}`; }).join("")}
    <div class="row"><button class="btn danger" type="button" data-do="remove">Remove it</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
}
async function agRemove(b) {
  const a = agBy(ag.sel), id = sid, items = []; let bad = ""; if (ag.busy) return;
  if (!a || a.pid) return pjRemove(a, b);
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
  const u = id === sid && agGoneAll().find(x => x.backup === backup); let r = { ok: false, error: "it is not in the backups any more" };
  if (u?.project) r = await saveTweak({ action: "restore", backup }, "/api/projects");
  else if (u?.kind === "own") r = await saveTweak({ action: "restore", scope: u.scope, name: u.name, backup }, "/api/agents");
  else if (u) {
    const a = ag.data.agents.find(x => agTeam(x) && agFile(x) === u.name), T = a.tweaks[u.scope], text = agMerge(a, u.text, T);
    r = text === null ? { ok: false, error: "you have written something else there since" } : await saveTweak({ action: "write", scope: u.scope, name: u.name, text, base: T?.hash || "", restored: backup });
  }
  ag.busy = false; if (id !== sid) return;
  if (!r.ok) ag.failed[backup] = r.error;
  ag.seen = ""; await agLoad();
  if (r.ok && !ag.edit) { agPick(u.project ? pjWhere(u) : u.kind === "own" ? `${u.scope}/${u.name}` : u.name === "lead" ? "lead/lead" : `plugin/team-kit:${u.name}`); ag.say = "Put back."; agDraw(); agFocus("#agname"); }
  agDrawList(); agCount(); agKeep();
}
// The agent this draft is of was deleted: back with every field it had, then the draft on top of it.
async function agRevive(d) {
  const back = agNow(d)?.back, id = sid, lost = !agBy(d.id); if (!back || ag.busy) return;
  ag.busy = true; agCount();
  const r = back.project ? await saveTweak({ action: "restore", backup: back.backup }, "/api/projects") : await saveTweak({ action: "restore", scope: back.scope, name: back.name, backup: back.backup }, "/api/agents");
  ag.busy = false; if (id !== sid) return;
  await agLoad(); if (lost && !d.fresh && agBy(d.id)) agRedraw(); agConf(); agCount();
  if (!r.ok && !r.conflict) $("#agbad").innerHTML = `<div class="errbox">Not put back: ${esc(r.error)}. Your text is still here.</div>`;
  else if (!agNow(d)) await agSave();  // changed before it was deleted: both texts are shown instead
}
async function agAnew(d) {  // nothing can bring it back: made again from the draft; when that fails, the draft is what it was
  const was = d.hash; d.hash = ""; d.fresh = !!d.proj; agConf(); await agSave();
  if (!d.hash && ag.drafts[d.key] === d) { d.hash = was; d.fresh = false; const bad = $("#agbad")?.innerHTML; agConf(); if (bad) $("#agbad").innerHTML = bad; agKeep(); }
}
agBox.addEventListener("click", e => {
  const go = e.target.closest("[data-edit]"), b = e.target.closest("[data-do]"), d = ag.drafts[ag.edit], a = agBy(ag.sel);
  if (go) return agEdit(go.dataset.edit);
  if (!b) return;
  const kindAt = k => agScopes(a).find(s => agKind(a.tweaks[s]) === k);
  const does = {
    add: () => agEdit(agTweakDraft(a, "add", kindAt("add") || agScopes(a).find(s => !agOwn(a.tweaks[s]))).key),
    replace: () => agEdit(agTweakDraft(a, "replace", kindAt("replace") || agScopes(a)[0]).key),
    own: () => agEdit(agOwnDraft(a).key),
    ask: () => { ag.ask = true; ag.say = ag.bad = ""; agDraw(); agFocus('[data-do="keep"]'); },
    keep: () => { ag.ask = false; agDraw(); agFocus('[data-do="ask"]'); },
    save: agSave, remove: () => agRemove(b), undo: () => agUndo(b.dataset.backup), revive: () => agRevive(d), anew: () => agAnew(d),
    undone: () => { delete ag.failed[b.dataset.backup]; try { localStorage.setItem(AG_HIDE, JSON.stringify([...agHidden(), b.dataset.backup].slice(-200))); } catch {} agDrawGone(); },
    drop: () => {
      if (agDirty(d) && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = "Throw my text away"; b.classList.add("danger"); return; }
      delete ag.drafts[d.key]; ag.edit = null; if (agIsNew(ag.sel)) { const id = ag.sel; agPick(null); return agFocus(`[data-ag="${CSS.escape(id)}"]`); } agDrawAll(); agKeep(); agFocus("#agname");
    },
    mine: () => { const c = agNow(d); if (!c) return; d[d.own || d.proj ? "hash" : "base"] = c.hash; if (c.T) d.crlf = /\r\n/.test(c.T.text); agConf(); agSave(); },
    both: () => {
      const c = agNow(d); if (!c) return;
      if (c.T && agOwn(c.T)) { const kind = agKind(c.T), key = `${d.id}|${d.scope}|${kind}`; delete ag.drafts[d.key]; Object.assign(d, { kind, key, head: agHead(c.T.text), turn: false }); ag.drafts[key] = d; ag.edit = key; }
      if (d.proj) pjMix(d);
      d.text = `${c.text.trim()}\n\n${d.text.trim()}\n`.trimStart(); d[d.own || d.proj ? "hash" : "base"] = c.hash; agDrawAll(); agKeep(); agFocus('textarea[data-f="text"]');
    },
    shut: () => { const id = ag.sel; agPick(null); agFocus(`[data-ag="${CSS.escape(id)}"]`); }, ...pjDoes(a, d, b),
  }[b.dataset.do];
  does?.();
});
agBox.addEventListener("click", e => {
  const c = e.target.closest("[data-ag]"), t = e.target.closest("[data-tab]");
  if (c) { agPick(c.dataset.ag); agFocus(ag.edit ? '[data-f="name"]' : "#agname"); agList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" }); return; }
  if (t) { ag.tab = t.dataset.tab; ag.say = ag.bad = ""; agDraw(); agKeep(); agFocus(`[data-tab="${ag.tab}"]`); }
});
