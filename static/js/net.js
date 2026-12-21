// The Network part of Settings: the connection's maximum, measured (the server runs speedtest.py) or typed in.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// It never starts by itself: a test uses data and calls an outside service.
let netData = null, netTimer = 0, netError = "", netMine = false;  // netMine: a test started from this panel; an older one's result is not news
const mbit = v => v == null ? "not known" : `${v >= 100 ? Math.round(v) : +v.toFixed(1)} Mbit/s`;
const netWhen = t => Date.now() / 1000 - t < 86400 ? ago(t) : "on " + new Date(t * 1000).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
async function netCall(body) {
  const r = await askOwn("/api/net", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error(r.status === 403 ? "the page is older than the server: reload it" : `the server answered ${r.status}`);
  return r.json();
}
async function netLoad(body) {
  let a;
  try { a = await netCall(body); } catch (e) { a = { ok: false, error: e instanceof TypeError || e.name === "TimeoutError" ? "the org chart server does not answer" : e.message }; }
  if (a.service) netData = a;
  netDraw();
  return a;
}
function netFields() {
  const n = netData?.net;
  $("#netdown").value = n?.down_mbps ?? ""; $("#netup").value = n?.up_mbps ?? "";
}
async function netOpen() {
  netError = ""; netMine = false; $("#nethandst").textContent = "";
  const a = await netLoad();
  if (!a.service) { netError = a.error; netDraw(); }
  netFields();
}
function netDraw() {
  clearTimeout(netTimer);
  const d = netData, n = d?.net, run = d?.run, on = !!run?.running;
  if (on) netMine = true;
  $("#netnow").innerHTML = !d ? "" : n?.source ? `Your maximum: <b>${mbit(n.down_mbps)}</b> download, <b>${mbit(n.up_mbps)}</b> upload
    <span class="muted" title="${esc(new Date(n.at * 1000).toLocaleString())}">${n.source === "test" ? "measured" : "typed in"} ${netWhen(n.at)}</span>`
    : `<span class="muted">Not measured yet: the strip compares with the network card's speed.</span>`;
  $("#netgo").textContent = n?.source === "test" ? "Measure again" : "Measure now";
  $("#netgo").disabled = !d || on || d.wait > 0; $("#netgo").hidden = on;
  $("#netstop").hidden = !on; $("#netbar").hidden = !on; $("#nethandsave").disabled = on;
  if (on) {
    const p = Math.round(((run.phase === "up" ? 1 : 0) + Math.min(1, run.done || 0)) * 50);
    $("#netbar i").style.width = p + "%"; $("#netbar").setAttribute("aria-valuenow", p);
  }
  const r = run?.result, wait = d?.wait > 0 && !on ? ` <span class="muted">The next test can start in ${d.wait} s.</span>` : "";
  $("#netrun").innerHTML = on ? `${run.phase === "up" ? "Upload" : "Download"}${run.mbps != null ? `: ${mbit(run.mbps)}` : "…"}`
    : netError ? `<span class="bad">${esc(netError)}</span>`
    : netMine && run?.ok === false ? `<span class="bad">${run.error === "stopped" ? "Stopped" : `Not measured: ${esc(run.error)}`}.</span> ${n?.source ? "The old numbers stay." : ""}${wait}`
    : netMine && r ? `<span style="color:var(--work)">Measured.</span> It used ${r.used_mb} MB.${r.note ? ` Note: ${esc(r.note)}.` : ""}${wait}` : wait;
  $("#netcost").innerHTML = d ? `Uses ${esc(d.service.name)} (<a href="https://${esc(d.service.host)}" target="_blank" rel="noopener">${esc(d.service.host)}</a>): about 10 seconds, and more data the faster you are: about 125 MB at 100 Mbit/s, never more than about ${d.capMb} MB. Cloudflare sees your internet address, as any site does; nothing about this computer or your work is sent. It runs only when you press the button or ask Claude for it.` : "";
  // Only while something moves: a running test, or the pause after one.
  if ($("#setup").classList.contains("open") && (on || d?.wait > 0)) netTimer = setTimeout(async () => { const was = on; await netLoad(); if (was && !netData?.run?.running) netFields(); }, on ? 300 : 1000);
}
$("#netgo").onclick = async () => { netError = ""; $("#netgo").disabled = true; const a = await netLoad({ action: "test" }); if (!a.ok) { netError = `Not started: ${a.error}.`; netDraw(); } };
$("#netstop").onclick = () => netLoad({ action: "stop" });
$("#nethand").onsubmit = async e => {
  e.preventDefault();
  const v = id => { const t = $(id).value.trim().replace(",", "."); return t === "" ? null : Number(t); }, down = v("#netdown"), up = v("#netup"), st = $("#nethandst");
  if ([down, up].some(x => x !== null && !(x > 0))) { st.innerHTML = `<span class="bad">Type a number of Mbit/s above 0, or leave it empty.</span>`; return; }
  netError = ""; netMine = false;
  const a = await netLoad({ action: "set", down_mbps: down, up_mbps: up });
  st.innerHTML = a.ok ? `<span style="color:var(--work)">${a.net?.source ? "Saved." : "Cleared."}</span>` : `<span class="bad">Not saved: ${esc(a.error)}.</span>`;
};
