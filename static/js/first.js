// What the page needs to draw itself the first time, asked for in one request before anything else loads.
// One after the other these took most of the time to the first timeline: the chat waited for the timeline, the
// timeline for the logos, the logos for the session list. /api/first answers in lines, one part each, as soon as
// it has it. Whoever needs a part takes it with first(name); what is not there (no session in the address, an older
// server, a part that failed) is undefined, and then the usual request goes out.
const FIRST = (() => {
  const p = new URLSearchParams(location.search), id = p.get("id"), parts = new Map();
  if (!id) return { id, parts };
  const day = p.get("zoom") === "day" || p.get("view") === "overview", mid = new Date().setHours(0, 0, 0, 0);
  const win = day ? Math.ceil((Date.now() - mid) / 1000 + 60) : +(p.get("win") ?? 3600);  // as startTimeline() asks for it
  for (const n of ["sessions", "icons", "session", "timeline", "conversation", "usage", "resources", "strips"]) { let done; parts.set(n, { value: new Promise(r => { done = r; }), done }); }
  (async () => {
    const r = await fetch(`/api/first?id=${encodeURIComponent(id)}&window=${win}${day ? "&step=60" : ""}`); if (!r.ok) return;
    const rd = r.body.getReader(), text = new TextDecoder();
    for (let buf = "";;) {
      const { value, done } = await rd.read(); if (done) break;
      const lines = (buf + text.decode(value, { stream: true })).split("\n"); buf = lines.pop();
      for (const l of lines) { const d = JSON.parse(l); performance.mark(`first:${d.part}`); parts.get(d.part)?.done(d.data); }
    }
  })().catch(() => {}).finally(() => { for (const x of parts.values()) x.done(undefined); });
  return { id, parts, win, day };
})();
// A part, once: it is a picture of the moment the page opened, so later calls ask the server.
async function first(name, id) {
  const x = FIRST.parts.get(name); if (!x || x.taken) return undefined;
  x.taken = true;
  return id !== undefined && id !== FIRST.id ? undefined : x.value;
}
