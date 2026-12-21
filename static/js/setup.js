// The Settings panel and the person's additions (tweak files).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// ---- Settings panel and the person's additions (tweak files; README "Tweaking the prompts") ----
const KB = n => (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
const bytes = t => new TextEncoder().encode(t).length;
let tweaks = null;  // what /api/tweaks said last
async function loadTweaks() {
  const r = await askOwn(`/api/tweaks?id=${encodeURIComponent(sid)}`);
  if (!r.ok) throw new Error(r.status === 403 ? "The page is older than the server: reload it." : `server answered ${r.status}`);
  return tweaks = await r.json();
}
async function saveTweak(body, path = "/api/tweaks") {
  let r;
  try { r = await askOwn(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: sid, ...body }) }); }
  catch { return { ok: false, error: "the org chart server does not answer. Run /team-chart in Claude Code to start it again, then save once more." }; }
  if (r.status === 409) return r.json(); // changed since the page read it: the answer says so
  if (!r.ok) return { ok: false, error: r.status === 403 ? "refused: reload the page" : `server answered ${r.status}` };
  return r.json();
}
const SCOPE_NAME = { personal: "All my projects", project: "Only this project" };
// As the hook reads it: frontmatter at the very start whose mode is replace (any case).
const isReplace = t => { const fm = String(t || "").replace(/^[\s\uFEFF]+/, "").match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  const m = fm && fm[1].match(/^\s*mode\s*:\s*(.*?)\s*$/im); return !!m && m[1].replace(/^["']|["']$/g, "").trim().toLowerCase() === "replace"; };
const REPLACE_HEAD = "---\nmode: replace\n---\n";

// The questions, and the line each answer turns into in lead.md ("" = the plugin's default: no line).
// An answer in the person's own words is written as "- <own>: words", so that it is found again.
const QUESTIONS = [
  { key: "ask", own: "How much to ask me", q: "How much should the lead ask before acting?", opts: [
    ["Ask only what's mine to decide", "", "the plugin's default: it keeps the rest moving"],
    ["Check with me before big steps", "- Check with me before big steps: say what you plan and wait for my yes."],
    ["Ask before anything that changes files", "- Ask me before anything that changes files: say what you will change and wait for my yes."]] },
  { key: "updates", own: "Length of updates", q: "How long should updates be?", opts: [
    ["Very short: a line or two", "- Keep updates to a line or two."],
    ["Short: a few lines, conclusion first", "", "the plugin's default"],
    ["Detailed: with reasons", "- Give detailed updates: the conclusion first, then the reasons."]] },
  { key: "git", own: "Commits and pushes by helpers", q: "May helpers commit and push on their own?", opts: [
    ["On a feature branch, continuously; merging into main is up to you", "", "the plugin's default, so no work gets lost; a project's own rules win"],
    ["Commit on a feature branch, push only when I say", "- Helpers may commit; push only when I say so."],
    ["Commit and push on their own, said outright", "- Helpers may commit and push on their own.", "works like the default, as a line in the file: for a project that differs from your answer for all projects"],
    ["Neither without asking me", "- Helpers do not commit or push without asking me first."]] },
  { key: "lang", own: "Language to use with me", q: "Which language should the lead and helpers use with you?", opts: [
    ["Same as I write in", "", "the usual behaviour"],
    ["English", "- Talk to me in English."]], otherLabel: "Another language:" },
  { key: "chart", own: "Opening the org chart at the start of a chat", q: "Open the org chart when a chat starts?", opts: [
    ["Ask each time", "", "the plugin's default: the lead asks once at the start of a chat"],
    ["Always", "- At the start of a chat, open the org chart with the show_in_chart tool ('close') without asking."],
    ["Never", "- Do not offer to open the org chart at the start of a chat; I will run /team-chart myself."]] },
];
const ownLine = (Q, t) => `- ${Q.own}: ${t}`;
// Only a line that is exactly one this panel writes is an answer; any other line is the person's own and stays.
// Older versions wrote a language as "- Talk to me in Dutch.": only names in capitals count, no sentence.
const OLD_LANG = /^- Talk to me in ((?!\p{Ll})\p{L}[\p{L}\p{M}'’-]*(?: (?!\p{Ll})\p{L}[\p{L}\p{M}'’-]*)*)\.$/u;
function ownText(Q, line) {
  const t = line.startsWith(ownLine(Q, "")) ? line.slice(ownLine(Q, "").length) : "";
  return t && t === t.trim() ? t : Q.key === "lang" && line.match(OLD_LANG)?.[1] || "";
}
const isAnswer = (Q, line) => { const l = line.replace(/\r?\n$/, ""); return !!l && (Q.opts.some(o => o[1] === l) || !!ownText(Q, l)); };
// The answer a file holds: its line, "" for none. More than one (added by hand or by an older version): the last.
const savedLine = (Q, text) => (text || "").split(/\r?\n/).filter(l => isAnswer(Q, l)).pop() || "";
const answerLabel = (Q, line) => Q.opts.find(o => o[1] === line)?.[0] || ownText(Q, line);

// One answer changed in the file's text: its line is replaced where it stands (or taken out, or added at
// the end); every other line stays exactly as it is.
function setAnswer(text, Q, line) {
  const eol = /\r\n/.test(text) ? "\r\n" : "\n", rows = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const at = rows.flatMap((r, i) => isAnswer(Q, r) ? [i] : []), last = at.pop();
  if (last === undefined) return line ? text + (text && !text.endsWith("\n") ? eol : "") + line + eol : text;
  return rows.map((r, i) => at.includes(i) ? "" : i !== last ? r : line ? line + r.match(/\r?\n?$/)[0] : "").join("");
}

// picks: per scope, only the answers changed since the panel opened (key -> line, "" = the default).
const setupState = { scope: "personal", picks: {}, status: "" };
const setupFile = (scope = setupState.scope) => tweaks?.scopes?.[scope]?.files?.lead || null;

function drawSetupForm() {
  if (!tweaks) { $("#setupwhere").innerHTML = ""; $("#setupform").innerHTML = ""; return; }
  $("#setupwhere").innerHTML = `<fieldset><legend>Where do these choices apply?</legend>
    ${["personal", "project"].map(s => `<label class="opt"><input type="radio" name="scope" value="${s}" ${setupState.scope === s ? "checked" : ""} ${tweaks.scopes[s] ? "" : "disabled"}> <span>${SCOPE_NAME[s]}${
      s === "personal" ? ` <span class="def">(${esc(tweaks.scopes.personal.dir)})</span>` : tweaks.scopes.project ? ` <span class="def">(${esc(tweaks.scopes.project.dir)}; it applies after the one for all projects)</span>` : ` <span class="def">(this session runs in your home folder: no project folder)</span>`}</span></label>`).join("")}</fieldset>`;
  const text = setupFile()?.text, picks = setupState.picks[setupState.scope] || {}, elsewhere = setupState.scope === "personal" ? "project" : "personal";
  $("#setupform").innerHTML = QUESTIONS.map(Q => {
    const line = picks[Q.key] ?? savedLine(Q, text), own = Q.opts.some(o => o[1] === line) ? "" : ownText(Q, line);
    const there = savedLine(Q, setupFile(elsewhere)?.text);
    return `<fieldset><legend>${esc(Q.q)}</legend>
    ${there ? `<div class="def">${elsewhere === "project" ? "This project has its own answer" : "Your answer for all projects, used here unless you choose another"}: ${esc(answerLabel(Q, there))}</div>` : ""}
    ${Q.opts.map(([label, l, def], i) => `<label class="opt"><input type="radio" name="${Q.key}" value="${i}" ${l === line ? "checked" : ""}> <span>${esc(label)}${def ? ` <span class="def">(${esc(def)})</span>` : ""}</span></label>`).join("")}
    <label class="opt"><input type="radio" name="${Q.key}" value="other" ${own ? "checked" : ""}> <span>${esc(Q.otherLabel || "Other:")}</span> <input type="text" name="${Q.key}-other" value="${esc(own)}" aria-label="${esc(Q.q)}: your own answer"></label>
  </fieldset>`; }).join("");
}

// The file's text with the changed answers in it, and which lines go and come.
function setupText() {
  const old = setupFile()?.text || "", picks = setupState.picks[setupState.scope] || {}, gone = [], come = [];
  let text = old;
  for (const Q of QUESTIONS) {
    const was = savedLine(Q, old), now = picks[Q.key];
    if (now === undefined || now === was) continue;
    text = setAnswer(text, Q, now);
    if (was) gone.push(was);
    if (now) come.push(now);
  }
  return { text, gone, come, changed: text !== old };
}

function drawSetupPreview() {
  $("#setupstatus").innerHTML = setupState.status;
  if (!tweaks) { $("#setuppreview").innerHTML = `<div class="errbox">${esc(setupState.loadError || "loading…")}</div>`; $("#setupsave").disabled = true; return; }
  const path = tweaks.scopes[setupState.scope].dir + "/lead.md", file = setupFile(), { text, gone, come, changed } = setupText();
  const size = bytes(text), over = size > tweaks.max, empty = !text.trim();
  $("#setuppreview").innerHTML = (file?.why ? `<div class="errbox">Can't save here: ${esc(file.why)}. <span class="path">${esc(path)}</span></div>` : "")
    + (file?.link ? `<div class="muted" style="font-size:12.5px"><span class="path">${esc(path)}</span> is a link: saving changes <span class="path">${esc(file.link)}</span>.</div>` : "") + (file && isReplace(file.text) ? `<div class="warnbox">This file starts with <code>mode: replace</code>: its lines are used instead of the plugin's own lead instructions.</div>` : "") + (!changed
    ? `<div class="muted" style="font-size:12.5px">${file ? `Saved in <span class="path">${esc(path)}</span>. Nothing changed.` : "Every answer is the plugin's default: nothing is saved here yet."}</div>`
    : `<div style="font-size:13px">Save changes only this in <span class="path">${esc(path)}</span>${file ? "; the rest of the file stays as it is" : ""}:</div>
       <div class="preview">${esc([...gone.map(l => "Removed: " + l), ...come.map(l => "Added:   " + l)].join("\n"))}</div>
       ${over ? `<div class="errbox">Too big: the file would be ${KB(size)}, the most is ${KB(tweaks.max)}.</div>` : ""}
       <details style="font-size:12.5px"><summary>The whole file after saving</summary>${empty ? `<div class="muted">Nothing is left in it${file?.link ? "" : ", so the file is removed"}.</div>` : `<div class="preview">${esc(text)}</div>`}</details>`);
  $("#setupsave").disabled = !changed || over || !!file?.why;
}

async function openSetup() {
  if ($("#setup").classList.contains("open")) return;  // asked for again: keep what is being changed
  document.body.classList.add("setup-open"); $("#setup").classList.add("open");
  Object.assign(setupState, { picks: {}, status: "", loadError: "" }); tweaks = null;
  drawSetupForm(); drawSetupPreview();
  netOpen();
  try { await loadTweaks(); } catch (e) { tweaks = null; setupState.loadError = String(e.message || e); }
  // The project's own answers win in this session, so they are the current ones when there are any.
  setupState.scope = QUESTIONS.some(Q => savedLine(Q, setupFile("project")?.text)) ? "project" : "personal";
  drawSetupForm(); drawSetupPreview();
}
function closeSetup() {
  document.body.classList.remove("setup-open"); $("#setup").classList.remove("open"); $("#drawer").classList.remove("over");
}
$("#setupbtn").onclick = openSetup;
$("#setupclose").onclick = closeSetup;
document.addEventListener("keydown", e => { if (e.key === "Escape" && $("#setup").classList.contains("open") && !$("#drawer").classList.contains("open")) closeSetup(); });
$("#setup").addEventListener("input", e => {
  if (!tweaks) return;
  const name = e.target.name || "", f = $("#setupform");
  setupState.status = "";
  if (name === "scope") {
    setupState.scope = e.target.value; drawSetupForm(); $("#setupwhere input:checked")?.focus();
    return drawSetupPreview();
  }
  const Q = QUESTIONS.find(q => q.key === name.replace(/-other$/, "")); if (!Q) return;
  if (name !== Q.key) f.querySelector(`input[name="${Q.key}"][value="other"]`).checked = true;
  const v = f.querySelector(`input[name="${Q.key}"]:checked`).value, own = f.querySelector(`input[name="${Q.key}-other"]`).value.trim();
  const picks = setupState.picks[setupState.scope] ||= {};
  if (v !== "other") picks[Q.key] = Q.opts[+v][1];
  else if (own) picks[Q.key] = ownLine(Q, own);
  else delete picks[Q.key];  // "Other" without words: no answer yet, the saved one stays
  drawSetupPreview();
});
$("#setupsave").onclick = async () => {
  const { text, changed } = setupText(), scope = setupState.scope, { hash: base = "", link } = setupFile(scope) || {};
  if (!changed) return;
  $("#setupsave").disabled = true;
  let a;
  try { a = await saveTweak({ scope, name: "lead", base, ...(text.trim() || link ? { action: "write", text } : { action: "delete" }) }); } catch { a = { ok: false, error: "can't reach the server" }; }
  setupState.status = a.ok ? `<span style="color:var(--work)">Saved. It applies to new sessions.</span>`
    : `<span class="bad">Not saved: ${a.conflict ? "the file was changed elsewhere meanwhile. Your change is now shown against its new text: look, and save again." : esc(a.error)}</span>`;
  if (a.ok) delete setupState.picks[scope];
  await loadTweaks().catch(() => {});
  drawSetupForm(); drawSetupPreview();
};

// "Your additions" in the instructions drawer: one editor per scope for lead.md or <role>.md.
async function drawAdditions(role, box) {
  const name = role === "lead" ? "lead" : role.startsWith("team-kit:") ? role.slice(9) : null;
  try { await loadTweaks(); } catch (e) { box.innerHTML = `<div class="adds"><h3>Your additions</h3><div class="errbox">${esc(e.message || e)}</div></div>`; return; }
  if (!name || !tweaks.names.includes(name)) { box.innerHTML = ""; return; }
  const when = name === "lead" ? "Lead changes apply to new sessions (a running session keeps the text it started with)." : `Changes apply the next time a ${esc(name)} helper starts.`;
  box.innerHTML = `<div class="adds"><h3>Your additions</h3>
    <div class="muted" style="font-size:12.5px">Your own text for ${name === "lead" ? "the lead" : "this role"}, added after the plugin's instructions below (personal first, then this project). ${when} Each file is read up to ${KB(tweaks.max)}.</div>
    ${["personal", "project"].map(sc => {
      const S = tweaks.scopes[sc];
      if (!S) return `<div class="scope muted" style="font-size:12.5px"><b>${SCOPE_NAME[sc]}</b>: this session runs in your home folder, so there is no project folder.</div>`;
      const f = S.files[name], t = f ? f.text : "";
      return `<div class="scope" data-scope="${sc}" data-name="${esc(name)}" data-hash="${f ? esc(f.hash) : ""}">
        <div style="font-size:13px"><b>${SCOPE_NAME[sc]}</b> <span class="path">${esc(S.dir)}/${esc(name)}.md</span>${f ? "" : ' <span class="muted">(no file yet)</span>'}${f?.link ? ` <span class="muted">(a link to ${esc(f.link)})</span>` : ""}</div>${f?.why ? `
        <div class="errbox">Can't save here: ${esc(f.why)}.</div>` : ""}
        <textarea spellcheck="false" aria-label="${SCOPE_NAME[sc]}: ${esc(name)}.md">${esc(t)}</textarea>
        <label><input type="checkbox" class="repl" ${isReplace(t) ? "checked" : ""}> <code>mode: replace</code>: use this text instead of the plugin's</label>
        <div class="warnbox repl-warn" ${isReplace(t) ? "" : "hidden"}>With replace, ${name === "lead" ? "the lead" : "this role"} no longer gets the plugin's updates: compare it with the plugin's text now and then.</div>
        <div class="row"><span class="count"></span><button class="btn primary" type="button" data-act="save">Save</button><button class="btn danger" type="button" data-act="delete" ${f ? "" : "disabled"}>Delete</button></div>
        <div class="st" style="font-size:12.5px"></div></div>`; }).join("")}
  </div>`;
  box.querySelectorAll(".scope[data-scope]").forEach(countAdds);
}
function countAdds(sc) {
  const n = bytes(sc.querySelector("textarea").value), c = sc.querySelector(".count");
  c.textContent = `${KB(n)} of ${KB(tweaks.max)}`; c.classList.toggle("over", n > tweaks.max);
  sc.querySelector('[data-act="save"]').disabled = n > tweaks.max;
}
document.addEventListener("input", e => {
  const sc = e.target.closest?.(".adds .scope[data-scope]"); if (!sc) return;
  const ta = sc.querySelector("textarea");
  if (e.target.classList.contains("repl")) {  // the checkbox adds or removes the frontmatter in the text itself
    const t = ta.value.replace(/^[\s\uFEFF]*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");
    ta.value = e.target.checked ? REPLACE_HEAD + t : t;
  } else sc.querySelector(".repl").checked = isReplace(ta.value);
  sc.querySelector(".repl-warn").hidden = !sc.querySelector(".repl").checked;
  countAdds(sc);
});
document.addEventListener("click", async e => {
  const b = e.target.closest?.(".adds [data-act]"); if (!b) return;
  const sc = b.closest(".scope"), st = sc.querySelector(".st"), name = sc.dataset.name, scope = sc.dataset.scope;
  const text = sc.querySelector("textarea").value;
  let body;
  if (b.dataset.act === "delete") {
    if (!confirm(`Delete ${tweaks.scopes[scope].dir}/${name}.md?`)) return;
    body = { scope, name, action: "delete", base: sc.dataset.hash, backup: true };
  } else if (!text.trim()) { st.innerHTML = `<span class="bad">Empty: use Delete to remove the file.</span>`; return; }
  else body = { scope, name, action: "write", text, base: sc.dataset.hash };
  b.disabled = true;
  const a = await saveTweak(body);
  b.disabled = false;
  if (!a.ok) { st.innerHTML = `<span class="bad">Not saved: ${esc(a.error)}</span>`; return; }
  await loadTweaks().catch(() => {});
  const f = tweaks.scopes[scope]?.files[name];
  sc.dataset.hash = f ? f.hash : "";
  sc.querySelector('[data-act="delete"]').disabled = !f;
  if (a.deleted) { sc.querySelector("textarea").value = ""; sc.querySelector(".repl").checked = false; sc.querySelector(".repl-warn").hidden = true; countAdds(sc); }
  st.innerHTML = `<span style="color:var(--work)">${a.deleted ? "Deleted" : "Saved"} ${esc(a.path)}.</span>`;
});

