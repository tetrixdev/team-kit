// The Setup panel and the person's additions (tweak files).
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// ---- Setup panel and the person's additions (tweak files; README "Tweaking the prompts") ----
const TOKEN = document.querySelector('meta[name="team-kit-token"]')?.content || "";
const KB = n => (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
const bytes = t => new TextEncoder().encode(t).length;
let tweaks = null;  // what /api/tweaks said last
async function loadTweaks() {
  const r = await fetch(`/api/tweaks?id=${encodeURIComponent(sid)}`, { headers: { "X-Team-Kit-Token": TOKEN } });
  if (!r.ok) throw new Error(r.status === 403 ? "The page is older than the server: reload it." : `server answered ${r.status}`);
  return tweaks = await r.json();
}
async function saveTweak(body) {
  const r = await fetch("/api/tweaks", { method: "POST", headers: { "Content-Type": "application/json", "X-Team-Kit-Token": TOKEN }, body: JSON.stringify({ session: sid, ...body }) });
  if (r.status === 409) return r.json(); // changed since the page read it: the answer says so
  if (!r.ok) return { ok: false, error: r.status === 403 ? "refused: reload the page" : `server answered ${r.status}` };
  return r.json();
}
const SCOPE_NAME = { personal: "All my projects", project: "Only this project" };
// As the hook reads it: frontmatter at the very start whose mode is replace (any case).
const isReplace = t => { const fm = String(t || "").replace(/^[\s\uFEFF]+/, "").match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  const m = fm && fm[1].match(/^\s*mode\s*:\s*(.*?)\s*$/im); return !!m && m[1].replace(/^["']|["']$/g, "").trim().toLowerCase() === "replace"; };
const REPLACE_HEAD = "---\nmode: replace\n---\n";

const TEAM = [
  ["lead", "this main conversation: it agrees the goal with you, briefs helpers, checks their claims and reports back. It does not do the long work itself."],
  ["builder", "makes the thing better, measured by the tests."],
  ["breaker", "owns the tests and checks every claimed success."],
  ["critic", "compares results blind."],
  ["challenger", "tries one radically different approach."],
  ["teacher", "works out the best possible answer, slowly."],
  ["reference", "researches how the real world does it."],
  ["speed", "makes checks and programs faster."],
  ["flow-watcher", "finds what holds the team up."],
];
// The questions of skills/setup, and the line each answer turns into ("" = the plugin's default: no line).
const QUESTIONS = [
  { key: "ask", q: "How much should the lead ask before acting?", opts: [
    ["Ask only what's mine to decide", "", "the plugin's default: it keeps the rest moving"],
    ["Check with me before big steps", "- Check with me before big steps: say what you plan and wait for my yes."],
    ["Ask before anything that changes files", "- Ask me before anything that changes files: say what you will change and wait for my yes."]] },
  { key: "updates", q: "How long should updates be?", opts: [
    ["Very short: a line or two", "- Keep updates to a line or two."],
    ["Short: a few lines, conclusion first", "", "the plugin's default"],
    ["Detailed: with reasons", "- Give detailed updates: the conclusion first, then the reasons."]] },
  { key: "git", q: "May helpers commit and push on their own?", opts: [
    ["No preference", "", "no line: the lead decides per brief"],
    ["Commit yes, push only when I say", "- Helpers may commit; push only when I say so."],
    ["Commit and push on their own", "- Helpers may commit and push on their own."],
    ["Neither without asking me", "- Helpers do not commit or push without asking me first."]] },
  { key: "lang", q: "Which language should the lead and helpers use with you?", opts: [
    ["Same as I write in", "", "the usual behaviour"],
    ["English", "- Talk to me in English."]], other: x => `- Talk to me in ${x}.`, otherLabel: "Another language:" },
  { key: "chart", q: "Open the org chart when a chat starts?", opts: [
    ["Ask each time", "", "the plugin's default: the lead asks once at the start of a chat"],
    ["Always", "- At the start of a chat, open the org chart with the show_in_chart tool ('close') without asking."],
    ["Never", "- Do not offer to open the org chart at the start of a chat; I will run /team-chart myself."]] },
];
const setupState = { scope: "personal", existing: "add", status: "" };

function setupLines() {
  const f = $("#setupform"), out = [];
  for (const Q of QUESTIONS) {
    const v = f.querySelector(`input[name="${Q.key}"]:checked`)?.value;
    if (v === "other") {
      const t = f.querySelector(`input[name="${Q.key}-other"]`).value.trim();
      if (t) out.push(Q.other ? Q.other(t) : "- " + t.replace(/^-\s*/, ""));
    } else if (v != null && Q.opts[+v][1]) out.push(Q.opts[+v][1]);
  }
  return out;
}

function drawSetupForm() {
  $("#setuproles").innerHTML = TEAM.map(([r, line]) =>
    `<li><button class="link" type="button" data-prompt="${r === "lead" ? "lead" : "team-kit:" + r}" title="Read the full instructions">${r === "lead" ? "The lead" : r}</button>: ${esc(line)}</li>`).join("");
  $("#setupform").innerHTML = QUESTIONS.map(Q => `<fieldset><legend>${esc(Q.q)}</legend>
    ${Q.opts.map(([label, , def], i) => `<label class="opt"><input type="radio" name="${Q.key}" value="${i}" ${def ? "checked" : ""}> <span>${esc(label)}${def ? ` <span class="def">(${esc(def)})</span>` : ""}</span></label>`).join("")}
    <label class="opt"><input type="radio" name="${Q.key}" value="other"> <span>${esc(Q.otherLabel || "Other:")}</span> <input type="text" name="${Q.key}-other" aria-label="${esc(Q.q)}: your own answer"></label>
  </fieldset>`).join("");
}

function setupTarget() {
  const sc = tweaks?.scopes?.[setupState.scope];
  return { sc, path: sc ? sc.dir + "/lead.md" : "", old: sc?.files?.lead || null };
}

function setupText() {
  const lines = setupLines(), { old } = setupTarget();
  if (!lines.length) return { lines, text: null };
  const add = lines.join("\n") + "\n";
  if (!old || setupState.existing === "replace") return { lines, text: add };
  if (setupState.existing === "leave") return { lines, text: null };
  return { lines, text: old.text.replace(/\s+$/, "") + "\n" + add };
}

function drawSetupPreview() {
  if (!tweaks) { $("#setupwhere").innerHTML = `<div class="errbox">${esc(setupState.loadError || "loading…")}</div>`; $("#setuppreview").innerHTML = ""; $("#setupsave").disabled = true; return; }
  const scopes = Object.keys(tweaks.scopes);
  if (!scopes.includes(setupState.scope)) setupState.scope = "personal";
  const { path, old } = setupTarget();
  $("#setupwhere").innerHTML = `<fieldset style="border:0;padding:0;margin:0 0 8px"><legend style="font-weight:600;font-size:13.5px">Where should these preferences apply?</legend>
    ${["personal", "project"].map(s => `<label class="opt"><input type="radio" name="scope" value="${s}" ${setupState.scope === s ? "checked" : ""} ${tweaks.scopes[s] ? "" : "disabled"}> <span>${SCOPE_NAME[s]}${
      s === "personal" ? ` <span class="def">(${esc(tweaks.scopes.personal.dir)})</span>` : tweaks.scopes.project ? ` <span class="def">(${esc(tweaks.scopes.project.dir)}; it applies after the personal one)</span>` : ` <span class="def">(this session runs in your home folder: no project folder)</span>`}</span></label>`).join("")}</fieldset>` +
    (old ? `<div class="warnbox">This file exists already. Its text now:</div><div class="preview">${esc(old.text)}</div>
      ${isReplace(old.text) ? `<div class="warnbox">It starts with <code>mode: replace</code>: lines added to it become part of that replacement.</div>` : ""}
      <fieldset style="border:0;padding:0;margin:6px 0"><legend style="font-weight:600;font-size:13.5px">What should happen to it?</legend>
      ${[["add", "Add the new lines to the end (the usual choice)"], ["replace", "Replace the file with the new lines"], ["leave", "Leave it as it is (cancel)"]].map(([v, l]) =>
        `<label class="opt"><input type="radio" name="existing" value="${v}" ${setupState.existing === v ? "checked" : ""}> <span>${l}</span></label>`).join("")}</fieldset>` : "");
  const { lines, text } = setupText();
  const size = text ? bytes(text) : 0, over = size > tweaks.max;
  $("#setuppreview").innerHTML = !lines.length
    ? `<div class="okbox">Every answer is the plugin's default: there is nothing to write.${tweaks.scopes.personal.exists ? "" : ` <button class="link" type="button" id="setupinit">Create the empty folder ${esc(tweaks.scopes.personal.dir)}</button> to stop the "New to team-kit?" hint.`}</div>`
    : text === null ? `<div class="muted" style="font-size:12.5px">The file stays as it is.</div>`
    : `<div style="font-size:13px;margin-top:6px">This exact text will be written to <span class="path">${esc(path)}</span> (${KB(size)} of ${KB(tweaks.max)}):</div>
       <div class="preview">${esc(text)}</div>${over ? `<div class="errbox">Too big: the most is ${KB(tweaks.max)}.</div>` : ""}
       <div class="muted" style="font-size:12px">Its lines are added after the plugin's own lead instructions (no <code>mode: replace</code>), so plugin updates keep coming. Applies to new sessions; you can change or delete it any time under "Lead instructions".</div>`;
  $("#setupsave").disabled = !text || over;
  $("#setupstatus").innerHTML = setupState.status;
}

async function openSetup() {
  document.body.classList.add("setup-open"); $("#setup").classList.add("open");
  if (!$("#setupform").children.length) drawSetupForm();
  setupState.status = "";
  try { await loadTweaks(); setupState.loadError = ""; } catch (e) { tweaks = null; setupState.loadError = String(e.message || e); }
  drawSetupPreview();
}
function closeSetup() {
  document.body.classList.remove("setup-open"); $("#setup").classList.remove("open"); $("#drawer").classList.remove("over");
  try { localStorage.setItem("teamKitSetupSeen", "1"); } catch {}
}
$("#setupbtn").onclick = openSetup;
$("#setupclose").onclick = closeSetup;
$("#setupnotnow").onclick = closeSetup;
document.addEventListener("keydown", e => { if (e.key === "Escape" && $("#setup").classList.contains("open") && !$("#drawer").classList.contains("open")) closeSetup(); });
$("#setup").addEventListener("input", e => {
  if (e.target.name === "scope") { setupState.scope = e.target.value; setupState.existing = "add"; }
  if (e.target.name === "existing") setupState.existing = e.target.value;
  if (/-other$/.test(e.target.name || "")) { const r = $("#setupform").querySelector(`input[name="${e.target.name.slice(0, -6)}"][value="other"]`); if (r) r.checked = true; }
  setupState.status = ""; drawSetupPreview();
});
$("#setup").addEventListener("click", async e => {
  if (e.target.id !== "setupinit") return;
  const a = await saveTweak({ scope: "personal", action: "init" });
  setupState.status = a.ok ? `<span class="muted">Created ${esc(a.dir)}.</span>` : `<span class="bad">${esc(a.error)}</span>`;
  await loadTweaks().catch(() => {}); drawSetupPreview();
});
$("#setupsave").onclick = async () => {
  const { text } = setupText(), { old } = setupTarget();
  if (!text) return;
  $("#setupsave").disabled = true;
  const a = await saveTweak({ scope: setupState.scope, name: "lead", action: "write", text, base: old ? old.hash : "" });
  setupState.status = a.ok ? `<span style="color:var(--work)">Saved ${esc(a.path)}. It applies to new sessions.</span>` : `<span class="bad">Not saved: ${esc(a.error)}</span>`;
  if (a.ok) setupState.existing = "add";
  await loadTweaks().catch(() => {}); drawSetupPreview();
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
        <div style="font-size:13px"><b>${SCOPE_NAME[sc]}</b> <span class="path">${esc(S.dir)}/${esc(name)}.md</span>${f ? "" : ' <span class="muted">(no file yet)</span>'}</div>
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
    body = { scope, name, action: "delete", base: sc.dataset.hash };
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

