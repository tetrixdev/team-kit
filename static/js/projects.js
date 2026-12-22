// Projects on the Agents page: the Partner on top, a row per project (goal, places, its Lead and team), and at the
// bottom the template every project follows. This file draws that list and a project's own panel and form; one agent's
// instructions are read and written in agents.js, also when they belong to a project (its drafts, undo and warnings).
// Ids: "partner", "template", "p/<project>", "p/new", "m/<project>/<type>" (a member there), "add/<project>" (a new one
// there), "new" (a new member of the template); the template's own members keep agId()'s "<source>/<type>".
// Classic scripts that share one global scope, loaded in order by orgchart.html.
async function pjLoad(id) {
  try {
    const r = await askOwn(`/api/projects?id=${encodeURIComponent(id)}&texts=0`), d = r.ok ? await r.json() : null;
    if (d?.ok) await pjFill(d, ag.sel);
    return d?.ok ? d : { ...ag.data?.pj, projects: pjAll(), error: d?.error || `The projects can't be read: the org chart server answered ${r.status}.` };
  } catch { return { ...ag.data?.pj, projects: pjAll(), error: "The projects can't be read: the org chart server does not answer." }; }
}
// The list comes without the members' texts (20 projects have 3 MB of them); this gets those of the one that is open.
async function pjFill(d, id) {
  const [, pid, type] = String(id || "").match(/^m\/([^/]+)\/(.+)$/) || [], p = pid && d.projects.find(x => x.id === pid), m = p && pjEvery(p).find(x => x.type === type);
  if (!m || m.original !== undefined || m.asked) return false;
  Object.defineProperty(m, "asked", { value: true });  // not part of what is compared or shown
  try { const r = await askOwn(`/api/projects?id=${encodeURIComponent(sid)}&project=${encodeURIComponent(pid)}&member=${encodeURIComponent(m.name)}`), t = await r.json(); if (t.ok) Object.assign(m, t.member); else m.bad = t.error || "the server gave no answer"; }
  catch { m.bad = "the org chart server does not answer"; }
  return true;
}
const pjAll = () => ag.data?.pj?.projects || [];
const pjOf = id => pjAll().find(p => p.id === id) || null;
const pjName = pid => pjOf(pid)?.name || agGoneAll().find(u => u.project === pid && u.projectName)?.projectName || pid;
const pjEvery = p => [p.lead, ...p.members || []].filter(Boolean);
// The template's members in the order the server gives them in a project: the plugin's roles, then the person's own.
const PJ_ORDER = ["builder", "breaker", "critic", "challenger", "teacher", "reference", "speed", "flow-watcher"];
const pjTeam = () => { const all = ag.data?.agents || [], at = a => (PJ_ORDER.indexOf(agFile(a)) + 1) || 99;
  return all.filter(a => a.source === "plugin").sort((a, b) => at(a) - at(b)).concat(all.filter(a => a.source === "personal")); };
// A member as agents.js reads an agent: from its project, with the project's own change as the one scope "here".
const pjMember = (p, m) => ({ ...m, pid: p.id, tweaks: { here: m.change || null } });
function pjAgent(id) {
  const [, pid, type] = String(id || "").match(/^m\/([^/]+)\/(.+)$/) || [], p = pid && pjOf(pid), m = p && pjEvery(p).find(x => x.type === type);
  return m ? pjMember(p, m) : null;
}
const pjWhere = u => { const p = pjOf(u.project), m = p && pjEvery(p).find(x => agFile(x) === u.name); return m ? `m/${u.project}/${m.type}` : `p/${u.project}`; };
// One colour per member, the same in every project and in the template: by its place in the template, else by its name.
function pjInk(a) {
  if (a.source === "lead") return "var(--lead-ink)";
  const at = pjTeam().findIndex(x => x.type === a.type), n = at >= 0 ? at : [...String(a.type)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return `var(--ag${n % 9})`;
}
const PJ_WORD = { template: "follows the template", changed: "changed here", left_out: "left out here", added: "added here" };
const PJ_SIGN = { changed: "f304", left_out: "f068", added: "2b" };
const pjTag = st => st && st !== "template" ? `<span class="pjtag ${st}">${PJ_WORD[st]}</span>` : "";
const pjTitle = n => agCap(n).replace(/-/g, " ");
const pjPlace = x => `${x.path} on ${x.machine === "local" ? "this computer" : x.machine}${x.missing ? " (not found)" : ""}`;
const pjUn = id => agDrafts(id).length ? `<span class="agmark un">Not saved yet</span>` : "";
const pjCur = id => `data-ag="${esc(id)}"${ag.sel === id ? ' aria-current="true"' : ""}`;

// ---- The list ----
function pjChip(a) {
  const st = a.pid ? a.state : agMine(a).length ? "changed" : "", un = agDrafts(agId(a)).length, name = pjTitle(agName(a));
  const say = `${name}: ${a.pid ? PJ_WORD[a.state] : st ? "you changed it, for every project that follows the template" : a.source === "project" ? "only in this session's folder" : "in the template"}${un ? "; you have text here that is not saved yet" : ""}`;
  return `<button type="button" class="pjchip ${st}" ${pjCur(agId(a))} title="${esc(say)}" aria-label="${esc(say)}">${agBadge(a)}<span>${esc(name)}</span>${PJ_SIGN[st] ? `<i class="fi sign" aria-hidden="true">&#x${PJ_SIGN[st]};</i>` : ""}${un ? '<i class="undot" aria-hidden="true"></i>' : ""}</button>`;
}
function pjLead(a, sub) {
  const st = a.pid ? a.state : agMine(a).length ? "changed" : "";
  return `<button type="button" class="pjnode ${st}" ${pjCur(agId(a))}>${agBadge(a)}<span class="agtx"><b>Lead</b><span class="agds">${esc(sub)}</span>${pjTag(a.pid ? st : "")}${pjUn(agId(a))}</span></button>`;
}
function pjRow(p) {
  const id = "p/" + p.id, places = p.places || [];
  return `<section class="pjrow" aria-label="${esc(p.name)}"><div class="pjtop"><button type="button" class="pjhead" ${pjCur(id)}><span class="nm"><strong>${esc(p.name)}</strong>${pjUn(id)}</span>
      ${p.broken ? `<span class="goal bad">${esc(p.broken)}</span>` : `<span class="fold">Places: ${places.length ? places.map(x => `<span>${fi("f07b")}${esc(pjPlace(x))}</span>`).join("") : "No folders"}</span>
      ${p.goal ? `<span class="goal"><span class="muted">Goal:</span> ${esc(p.goal)}</span>` : ""}${p.effect === "later" ? `<span class="fold">${fi("f017")}<span>Not used yet: it has no folder${places.length ? " on this computer" : ""}.</span></span>` : ""}`}</button>${p.lead && !p.broken ? pjLead(pjMember(p, p.lead), `For ${p.name}`) : ""}</div>
    ${p.members?.length && !p.broken ? `<div class="pjchips">${p.members.map(m => pjChip(pjMember(p, m))).join("")}</div>` : ""}</section>`;
}
const pjNew = () => `<button type="button" class="btn primary" ${pjCur("p/new")}>${fi("2b")} New project${ag.drafts["p/new"] && agDirty(ag.drafts["p/new"]) ? " (not saved yet)" : ""}</button>`;
function pjList() {
  const all = ag.data.agents, lead = all.find(a => a.source === "lead"), lost = agLost(), folder = all.filter(a => a.source === "project"), P = pjAll(), err = ag.data.pj.error;
  return `${lost.length ? `<div class="warnbox pjlost"><b>Text of yours that is not saved, for what is deleted now:</b> ${lost.map(d => `<button type="button" class="link" ${pjCur(d.id)}>${esc(agCap(agLostName(d)))}</button>`).join(", ")}</div>` : ""}<button type="button" class="pjnode partner" ${pjCur("partner")}><span class="tile" style="color:var(--lead-ink);background:color-mix(in srgb, var(--lead-ink) 18%, transparent)">${fi("f2b5")}</span><span class="agtx"><b>Partner</b><span class="agds">The one you will always talk to, for every project. Coming: it does not run yet.</span></span></button>
    ${err ? `<div class="errbox" role="alert">${esc(err)}</div>` : P.length ? P.map(pjRow).join("") : `<section class="pjrow pjnone"><p>A project is one thing you work on: its goal, its own instructions and team, and the folders it is in, if any.</p>${pjNew()}</section>`}
    <section class="pjrow tpl" aria-label="Template"><div class="pjtop"><div><h2>Template for a new team</h2><div class="muted">Not a running team. A new project starts with this. Change it here, and every project that follows it changes too.</div>
      <div class="row"><button type="button" class="btn" ${pjCur("template")}>Open template</button>${P.length && !err ? pjNew() : ""}</div></div>${lead ? pjLead(lead, "One for each project") : ""}</div>
      <div class="pjchips">${pjTeam().map(pjChip).join("")}<button type="button" class="pjchip new" ${pjCur("new")}><span class="tile">${fi("2b")}</span><span>New member</span>${ag.drafts.new && agDirty(ag.drafts.new) ? '<i class="undot" title="Not saved yet"></i>' : ""}</button></div></section>
    ${folder.length ? `<section class="pjrow tpl"><h2>Only in this session's folder</h2><div class="muted path">${esc(ag.data.scopes.project?.agentsDir || "")}</div><div class="pjchips">${folder.map(pjChip).join("")}</div></section>` : ""}`;
}

// ---- What a member's panel says about its project ----
// The projects a change of this template member reaches, and those with a version of their own.
function pjReach(a) {
  if (a.pid || a.source === "project" || !pjAll().length) return "";
  const at = pjAll().map(p => ({ p, m: pjEvery(p).find(x => x.type === a.type && x.state !== "added") })).filter(x => x.m), names = l => l.map(x => x.p.name).join(", ");
  const own = at.filter(x => agKind(x.m.change) === "replace"), out = at.filter(x => x.m.state === "left_out" && !own.includes(x)), get = at.filter(x => !own.includes(x) && !out.includes(x));
  return `${get.length ? `A change here also counts in ${get.length === 1 ? "the one project that follows" : `all ${get.length} projects that follow`} it: ${names(get)}.` : "No project follows it now."}${own.length ? ` With a version of their own: ${names(own)}.` : ""}${out.length ? ` Left out in: ${names(out)}.` : ""}`;
}
function pjFrom(a) {
  if (!a.pid) { const t = pjReach(a); return t ? `<div class="pjfrom">${esc(t)}</div>` : ""; }
  const p = pjOf(a.pid), n = pjTitle(agName(a)), T = agKind(a.tweaks.here), t = {
    added: `Only ${p.name} has this member. It is not in the template.`,
    left_out: `The template has this member, but ${p.name} does not use it. Its place stays, so you can bring it back.${T ? " The text you wrote for it here is kept." : ""}`,
    changed: T === "replace" ? `${p.name} has its own version of the template's ${n}. The template itself is unchanged.` : `The template's ${n}, with your own instructions added for ${p.name}. The template itself is unchanged.`,
    template: `The template. ${p.name} did not change this member, so a change to the template also counts here.` }[a.state];
  return `<div class="pjfrom">${pjTag(a.state)}<div>${esc(t)}</div></div>`;
}
const PJ_LATER = "Not used yet: it has no folder on this computer. Everything here is kept, and is used once a project's Lead can be started on its own.";
function pjWhen(a) {
  const p = pjOf(a.pid); if (!p) return "";
  if (p.effect === "later") return PJ_LATER.replace(/\bit has/, `${p.name} has`);
  const who = a.source === "lead" ? "A change applies to the next session that starts there; one that is open keeps what it started with."
    : a.state === "added" || a.fresh ? "The next session that starts there can use it, as it is then; one that is open keeps the members it started with."
    : a.state === "left_out" ? "A session of this project can't start it. One that is running already goes on."
    : `A change applies to the next ${agName(a)} that starts there, also in a session that is open; one that is running keeps what it started with.`;
  return `Used in sessions that start in this project's folder on this computer. ${who}`;
}
const pjGone = u => { const w = u.name === "lead" ? "Lead" : pjTitle(short(u.name || "")), p = u.projectName || pjOf(u.project)?.name || "the project";
  return u.kind === "project" ? `Project ${p} is deleted.` : u.kind === "member" ? `${w} is removed from ${p}.` : u.name === "instructions" ? `The instructions of ${p} are removed.` : `${w}: your change for ${p} is removed.`; };
function pjSaid(a, d) {
  if (d.proj) return d.fresh ? "The project is made. It starts with the template's team." : "Saved.";
  return ["Saved.", d.pid || a?.pid || d.scope !== "personal" ? "" : a ? pjReach(a) : pjAll().length ? "Every project has it too." : ""].filter(Boolean).join(" ");
}

// ---- A project: its panel and its form ----
const pjHead = (icon, name, sub, ink = "var(--you)") => `<div class="agtop"><span class="tile lg" style="color:${ink};background:color-mix(in srgb, ${ink} 18%, transparent)">${fi(icon)}</span><div><h2 id="agname" class="asis" tabindex="-1">${esc(name)}</h2><div class="muted">${esc(sub)}</div></div></div>`;
const pjSay = () => `${ag.say ? `<div class="okbox" role="status">${esc(ag.say)}</div>` : ""}${ag.bad ? `<div class="errbox" role="alert">${esc(ag.bad)}</div>` : ""}`;
function pjPanel(d) {  // null: not one of this file's panels
  if (d?.proj) return pjForm(d);
  if (ag.sel === "partner") return `${pjHead("f2b5", "Partner", "For all your projects", "var(--lead-ink)")}<p class="agwhat">The one you will always talk to. It will know all your projects, pass work to the right Lead and tell you what came out.</p>
    <div class="pjfrom"><b>Coming, it does not run yet.</b><div>The Partner and a Lead per project are not separate conversations yet. Today your main conversation does this work itself, with the Lead's instructions. When it starts in a project's folder, it also gets that project's goal, instructions and team.</div></div>
    <div class="row"><button type="button" class="btn" data-ag="lead/lead">Read the Lead's instructions</button></div>`;
  if (ag.sel === "template") { const n = pjAll().length, m = pjTeam().length;
    return `${pjHead("f24d", "Template", "Not a running team", "var(--muted)")}<p class="agwhat">What every project starts with: a Lead and ${m} member${m === 1 ? "" : "s"}, each with its instructions.</p>
    <div class="pjfrom">${n ? `A change here reaches ${n === 1 ? "your one project" : `all ${n} projects`} (${esc(pjAll().map(p => p.name).join(", "))}), except where a project has its own version or leaves the member out.` : "You have no projects yet. Sessions outside a project use the template too."}</div>
    <h3 class="agh">Members</h3><div class="pjchips flat">${[...ag.data.agents.filter(a => a.source === "lead"), ...pjTeam()].map(pjChip).join("")}</div><div class="row"><button type="button" class="btn" data-ag="new">Add a member to the template</button></div>`; }
  const pid = String(ag.sel).match(/^p\/(.+)$/)?.[1]; if (!pid) return null;
  const p = pjOf(pid); if (!p) return `<p class="muted" id="agname" tabindex="-1">This project is no longer there.</p>${agUnsaved(ag.sel)}`;
  if (ag.ask) return `${pjHead("f07b", p.name, "Project")}<div class="agask"><h3 class="agh">Delete ${esc(p.name)}?</h3><p>Its goal, instructions, changes and added members go. Your folders and everything in them stay as they are. You can undo this for a week.</p>${pjDraftsIn(pid).length ? `<div class="warnbox">You have text in this project that is not saved yet. Undo brings it back too, but only in this tab and while it is open.</div>` : ""}
    <div class="row"><button class="btn danger" type="button" data-do="remove">Delete the project</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
  if (p.broken) return `${pjHead("f07b", p.name, "Project")}${pjSay()}<div class="errbox">${esc(p.broken)}</div><div class="row">${agBtn("ask", "Delete", "danger")}</div>`;
  const own = pjEvery(p).filter(m => m.state !== "template"), orphans = p.orphans || [];
  return `${pjHead("f07b", p.name, ag.data.pj.current === pid ? "Project; this session is in its folder" : "Project")}<div class="agwhen">${fi("f017")}<span>${p.effect === "later" ? PJ_LATER : "Used in new sessions that start in its folder on this computer, or in a folder under it. In a session that is already open there, the next helper that starts gets a changed goal or changed instructions; the Lead keeps what it started with."}</span></div>${pjSay()}${agUnsaved("p/" + pid)}
    <div class="row agacts">${agBtn("editp", "Edit project")}<button class="btn" type="button" data-ag="add/${esc(pid)}">Add a member</button>${agBtn("ask", "Delete", "danger")}</div>
    <h3 class="agh">Goal</h3><p>${esc(p.goal) || '<span class="muted">None written yet.</span>'}</p><h3 class="agh">Places</h3><p>${p.places.map(x => esc(pjPlace(x))).join("<br>") || "No folders"}</p>
    ${(p.notes || []).map(n => `<div class="warnbox">${esc(n)}</div>`).join("")}
    <h3 class="agh">Instructions for everyone on this project</h3><div class="agtext"><div class="md">${p.instructions?.trim() ? md(p.instructions) : '<span class="muted">None written yet.</span>'}</div></div>
    <h3 class="agh">Team</h3><p>${own.length ? own.map(m => `<button type="button" class="link" data-ag="m/${esc(pid)}/${esc(m.type)}">${esc(m.source === "lead" ? "Lead" : pjTitle(short(m.name)))}</button> ${pjTag(m.state)}`).join("<br>") + "<br>Everyone else follows the template." : "Exactly the template."}</p>
    ${orphans.map((o, i) => `<div class="warnbox"><b>${esc(pjTitle(short(o.name)))}</b>: ${o.kind === "added" ? "added here" : "you wrote a text for it here"}, but ${esc(o.why)}.<div class="preview">${esc(o.kind === "added" ? o.entry.original : agText(o.change))}</div><div class="row"><button type="button" class="btn" data-do="orphan" data-i="${i}">Remove this text</button></div></div>`).join("")}`;
}
const pjDraftsIn = pid => Object.values(ag.drafts).filter(d => (d.id === "p/" + pid || d.pid === pid || String(d.id).startsWith(`m/${pid}/`)) && agDirty(d));
function pjDraft(p) {
  const key = p ? `p/${p.id}|proj` : "p/new"; if (ag.drafts[key]) return ag.drafts[key];
  return ag.drafts[key] = agBegin({ key, id: p ? "p/" + p.id : "p/new", proj: true, fresh: !p, name: p?.name || "", goal: p?.goal || "", places: (p?.places || []).map(({ machine, path }) => ({ machine, path })), text: p?.instructions ? p.instructions.replace(/\r\n/g, "\n").trim() + "\n" : "", hash: p?.hash || "" });
}
function pjForm(d) {
  const mach = [...new Set(["local", ...ag.data.pj.machines || [], ...d.places.map(x => x.machine)])], cwd = lastData?.lead?.cwd || "";
  return `${pjHead(d.fresh ? "2b" : "f07b", d.fresh ? "New project" : pjOf(d.id.slice(2))?.name || d.name, d.fresh ? "Starts with the template's team" : "Edit the project", d.fresh ? "var(--accent)" : undefined)}<div class="agform">
    <label><b>Name</b><input type="text" data-f="name" value="${esc(d.name)}" maxlength="80" autocomplete="off" placeholder="For example: Webshop"></label>
    <label><b>Goal</b><textarea data-f="goal" rows="2" class="short" placeholder="When is it good?">${esc("\n" + d.goal)}</textarea></label>
    <fieldset class="pjplaces"><legend><b>Places</b></legend><span class="muted">The folders it is in, on any of your machines. None is fine too: it is then used once a project's Lead can be started on its own.</span>
      ${d.places.map((x, i) => `<div class="pjplace"><input type="text" data-f="path${i}" value="${esc(x.path)}" aria-label="Folder ${i + 1}" placeholder="~/webshop" autocomplete="off" spellcheck="false"><select data-f="machine${i}" aria-label="Machine of folder ${i + 1}">${mach.map(m => `<option value="${esc(m)}" ${m === x.machine ? "selected" : ""}>${m === "local" ? "on this computer" : "on " + esc(m)}</option>`).join("")}</select><button class="hbtn icon" type="button" data-do="unplace" data-i="${i}" title="Take this folder off the list" aria-label="Take folder ${i + 1} off the list">${fi("f00d")}</button></div>`).join("")}
      <div class="row">${agBtn("place", "Add a folder")}${cwd && !d.places.some(x => x.machine === "local" && x.path === cwd) ? `<button class="btn" type="button" data-do="place" data-path="${esc(cwd)}" title="${esc(cwd)}">Add this session's folder</button>` : ""}</div></fieldset>
    <div id="agconf"></div><label><b>Instructions for everyone on this project</b><textarea data-f="text" class="mid" placeholder="What everyone on this project must know">${esc("\n" + d.text)}</textarea></label></div>${agSaveRow(d.fresh ? "Create project" : "Save")}`;
}
function pjTyped(d, f, v) {  // a place's field; the others are the panel's own
  const [, k, i] = f.match(/^(path|machine)(\d+)$/) || []; if (!k) return false;
  if (d.places[i]) d.places[i] = { ...d.places[i], [k]: v };
  return true;
}
const pjPlaces = d => d.places.map(x => ({ machine: x.machine, path: x.path.trim() })).filter(x => x.path);
function pjNow(d) {
  const p = pjOf(d.id.slice(2));
  return p.hash === d.hash ? null : { hash: p.hash, text: p.instructions || "", all: `Name: ${p.name}\nGoal: ${p.goal}\nPlaces: ${(p.places || []).map(pjPlace).join(", ") || "none"}\n\n${p.instructions}` };
}

// Changed in two tabs: what was not touched here is taken from the saved project; the instructions go under each other.
function pjMix(d) {
  const p = pjOf(d.id.slice(2)), [name, goal, places] = JSON.parse(d.start), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (d.name === name) d.name = p.name; if (d.goal === goal) d.goal = p.goal || "";
  if (same(d.places, places)) d.places = (p.places || []).map(({ machine, path }) => ({ machine, path }));
}

// ---- Saving, removing ----
const pjPost = body => saveTweak(body, "/api/projects");
function pjSend(a, d) {
  if (d.proj) return pjPost({ action: d.hash ? "save" : "create", name: d.name.trim(), goal: d.goal.trim(), places: pjPlaces(d), instructions: d.text.trim() ? d.text.trim() + "\n" : "", ...(d.hash ? { id: d.id.slice(2), hash: d.hash } : {}) });
  if (d.own) return pjPost({ action: d.hash ? "member" : "add", id: d.pid, name: d.name, description: d.description.trim(), model: d.model, text: d.text.trim() + "\n", ...(d.hash ? { hash: d.hash } : {}) });
  return pjPost({ action: "member", id: a.pid, name: agFile(a), base: d.base, text: agFull(d) });
}
function pjAsk(a) {
  const p = pjOf(a.pid), add = !agTeam(a), T = a.tweaks.here, n = pjTitle(agName(a));
  return `<div class="agask"><h3 class="agh">${add ? `Remove ${esc(n)} from ${esc(p.name)}?` : "Follow the template again?"}</h3><p>${add ? "Only this project has it." : `Your text for ${esc(p.name)} goes; the template itself never changed.`} You can undo this for a week.</p>${agDrafts(agId(a)).length ? `<div class="warnbox">You have text here that is not saved yet. It stays in this tab while it is open.</div>` : ""}${add ? "" : `<div class="preview">${esc(agText(T))}</div>`}
    <div class="row"><button class="btn danger" type="button" data-do="remove" data-hash="${esc(add ? a.hash : T.hash)}">${add ? "Remove it" : "Follow the template"}</button><button class="btn" type="button" data-do="keep">Keep it</button></div><div id="agbad" role="alert"></div></div>`;
}
async function pjGo(body, stay = true) {  // one removal: then its undo is on top
  const id = sid; if (ag.busy) return; ag.busy = true;
  const r = await pjPost(body); ag.busy = false; if (id !== sid) return;
  ag.ask = false; ag.bad = r.ok ? "" : `Not removed: ${r.error}.`; ag.say = ""; if (r.ok && !stay) ag.sel = null;
  ag.seen = ""; await agLoad(); agDrawAll(); agKeep(); agFocus(r.ok && r.backup ? `[data-do="undo"][data-backup="${CSS.escape(r.backup)}"]` : "#agname");
}
function pjRemove(a, b) {
  if (a) return agTeam(a) ? pjGo({ action: "reset", id: a.pid, name: agFile(a), base: b.dataset.hash }) : pjGo({ action: "remove", id: a.pid, name: a.name, hash: b.dataset.hash }, false);
  const p = pjOf(ag.sel.slice(2)); return p && pjGo({ action: "delete", id: p.id, hash: p.hash }, false);
}
async function pjSwitch(a, action) {  // left out, or used again: at once, the other button undoes it
  const id = sid; if (ag.busy) return; ag.busy = true;
  const r = await pjPost({ action, id: a.pid, name: agFile(a) }); ag.busy = false; if (id !== sid) return;
  ag.bad = r.ok ? "" : `Not changed: ${r.error}.`; ag.say = r.ok ? action === "use" ? "Back in the team." : "Left out of this project." : "";
  ag.seen = ""; await agLoad(); agDrawAll(); agKeep(); agFocus(`[data-do="${r.ok === (action === "use") ? "leave" : "use"}"]`);
}
const pjDoes = (a, d, b) => ({  // the panel's buttons that only projects have
  use: () => pjSwitch(a, "use"), leave: () => pjSwitch(a, "leave_out"),
  editp: () => { agEdit(pjDraft(pjOf(ag.sel.slice(2))).key); agFocus('[data-f="name"]'); },
  place: () => { const i = d.places.push({ machine: "local", path: b.dataset.path || "" }) - 1; agDraw(); agKeep(); agFocus(`[data-f="path${i}"]`); },
  unplace: () => { d.places.splice(+b.dataset.i, 1); agDraw(); agKeep(); agFocus('[data-do="place"]'); },
  orphan: () => { const p = pjOf(ag.sel.slice(2)), o = p?.orphans?.[+b.dataset.i]; if (o) pjGo(o.kind === "added" ? { action: "remove", id: p.id, name: o.name, hash: o.entry.hash } : { action: "reset", id: p.id, name: o.name, base: o.change.hash }); },
});
