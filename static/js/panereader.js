// Not loaded by orgchart.html: orgchart.py puts this in front of the HTML that the side window shows
// (pane_reader_at), never in the file itself. It runs inside the shown page, sandboxed as that page is.
// It does nothing until the org chart page asks (paneRead in pane.js). An ask brings a port of its own;
// the answer, one JSON string, goes back through that port only. Nothing here is trusted by the other side.
(() => {
  document.currentScript?.remove();
  if (parent === window) return;  // opened in a tab of its own: nobody asks
  const HEAD = "h1,h2,h3,h4,h5,h6,[role=heading]", BLOCK = "p,li,td,th,dt,dd,pre,summary,figcaption,blockquote,div,section,article," + HEAD;
  const tidy = (s, n) => String(s ?? "").slice(0, n * 4).replace(/\s+/g, " ").trim().slice(0, n);
  const plain = s => tidy(s, 200).toLowerCase();
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const drawn = el => el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : el.getClientRects().length > 0;

  // The page's sections in order: every heading, under its own id or that of the box it opens; and named boxes without a heading.
  function sections() {
    const out = [];
    for (const el of document.querySelectorAll(HEAD + ",section[id],article[id],details[id]")) {
      if (out.length >= 30000) break;
      if (!el.matches(HEAD)) { if (!el.querySelector(HEAD)) out.push({ el, id: el.id, level: 6, title: tidy(el.getAttribute("aria-label") || el.querySelector("summary")?.textContent, 100) }); continue; }
      let id = el.id;
      for (let a = el.parentElement; !id && a && a !== document.body && a.querySelector(HEAD) === el; a = a.parentElement) id = a.id;
      out.push({ el, id, level: +(/^H(\d)$/.exec(el.tagName)?.[1] ?? el.getAttribute("aria-level") ?? 2) || 2, title: tidy(el.textContent, 100) });
    }
    return out;
  }
  const name = s => ({ id: tidy(s.id, 100), title: s.title });

  function find(words) {
    const w = plain(words), id = String(words).trim().replace(/^#/, "");
    const el = document.getElementById(id); if (el) return { el, id };
    const all = sections(), each = w.split(" ");
    return all.find(s => s.id && s.id.toLowerCase() === id.toLowerCase()) || all.find(s => plain(s.title) === w) || all.find(s => plain(s.title).startsWith(w))
      || all.find(s => plain(s.title).includes(w)) || all.find(s => each.every(x => plain(s.title).includes(x)));
  }

  const titled = hit => hit.title ?? sections().find(x => x.id === hit.id || x.el === hit.el)?.title ?? "";

  // What scrolls: the page, or else the outermost big scrolling box in the middle of the window.
  function scroller() {
    const root = document.scrollingElement || document.documentElement, body = document.body;
    const stuck = [document.documentElement, body].some(e => e && /hidden|clip/.test(getComputedStyle(e).overflowY));
    if (root.scrollHeight > root.clientHeight + 4 && !stuck) return root;
    let best = root;
    for (let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); e; e = e.parentElement)
      if (e !== root && e.scrollHeight > e.clientHeight + 4 && e.clientHeight > innerHeight * .4 && /auto|scroll/.test(getComputedStyle(e).overflowY)) best = e;
    return best;
  }
  function start(s) {  // where what `s` scrolls begins on the screen: its top edge, or below a fixed or sticky bar there
    const root = s === document.scrollingElement || s === document.documentElement, b = root ? { left: 0, width: innerWidth } : s.getBoundingClientRect(), top = root ? 0 : Math.max(0, b.top + s.clientTop);
    for (let e = document.elementFromPoint(b.left + b.width / 2, top + 1); e; e = e.parentElement) {
      if (!/fixed|sticky/.test(getComputedStyle(e).position)) continue;
      const r = e.getBoundingClientRect(); if (r.top <= top + 1 && r.bottom < top + (innerHeight - top) * .4) return Math.max(top, r.bottom);
    }
    return top;
  }

  function text(top) {  // the start of what is readable now
    const walk = document.createTreeWalker(document.body, 5, { acceptNode(n) {
      if (n.nodeType === 3) return n.data.trim() ? 1 : 3;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|IFRAME)$/i.test(n.tagName)) return 2;
      const r = n.getBoundingClientRect();
      return r.height > 0 && r.width > 0 && (r.bottom <= top || r.top >= innerHeight) ? 2 : 3;
    } });
    const range = document.createRange(), end = performance.now() + 80; let out = "", was = null, n;
    while (out.length < 700 && performance.now() < end && (n = walk.nextNode())) {
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect(), box = n.parentElement;
      if (!r.height || r.bottom <= top + 1 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || !drawn(box)) continue;
      const block = box.closest(BLOCK); out += (out && block !== was ? "\n" : "") + n.data.slice(0, 700).replace(/\s+/g, " "); was = block;
    }
    return out.slice(0, 700);
  }

  function look() {
    const s = scroller(), top = start(s), line = top + (innerHeight - top) * .12, all = sections(), seen = [];
    let at = -1;
    all.forEach((x, i) => {
      const r = x.el.getBoundingClientRect(); if (!r.height || !drawn(x.el)) return;
      if (r.top <= line) at = i;
      if (r.bottom > top && r.top < innerHeight) seen.push(name(x));
    });
    const here = [];
    for (let i = at, level = 9; i >= 0 && here.length < 5; i--) if (all[i].level < level && drawn(all[i].el)) { here.unshift(name(all[i])); level = all[i].level; }
    let list = all; for (let l = 5; list.length > 120 && l > 1; l--) list = all.filter(x => x.level <= l);
    return { y: Math.round(s.scrollTop), height: s.scrollHeight, view: s.clientHeight, width: innerWidth, here, seen: seen.slice(0, 30), sections: list.slice(0, 120).map(name), total: all.length, text: text(top) };
  }

  function place(el) {
    el.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
    let s = el.parentElement; while (s && !(s.scrollTop > 0 && s.scrollHeight > s.clientHeight)) s = s.parentElement;
    s ||= document.scrollingElement; if (!s || getComputedStyle(s).scrollSnapType !== "none") return;  // a page that snaps chooses its own places
    const r = el.getBoundingClientRect(), top = start(s), edge = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top + s.clientTop;
    if (top > edge + 1 && r.top < top) s.scrollBy({ top: r.top - top - 8, behavior: "instant" });  // out from under a bar at the top
  }
  function mark(el) {  // an animation: nothing in the page's own styles changes, and it is gone by itself
    const room = el.getBoundingClientRect().left > 8, on = { outline: "3px solid #e8850c", outlineOffset: room ? "4px" : "-3px" };
    el.animate?.([on, { ...on, offset: .75 }, { ...on, outlineColor: "transparent" }], { duration: 2600 });
  }
  async function go(words, marked) {
    let hit;
    while (!(hit = find(words)) && (document.readyState !== "complete" && performance.now() < 5000 || performance.now() < 2000)) await pause(80);  // a page that is still building itself
    if (!hit) return { found: false };
    for (let d = hit.el; d; d = d.parentElement) if (d.tagName === "DETAILS") d.open = true;
    place(hit.el); if (!document.hidden) { await pause(60); place(hit.el); }
    if (marked) mark(hit.el);
    return { found: true, id: tidy(hit.id, 100), title: titled(hit), hidden: !drawn(hit.el) };
  }

  async function answer(ask) {
    while (document.readyState === "loading" && performance.now() < 5000) await pause(40);
    if (ask.go) while (document.readyState !== "complete" && performance.now() < 2500) await pause(40);  // pictures still move things
    for (let i = 0; !innerHeight && !document.hidden && i < 10; i++) await pause(40);  // just shown again
    if (!innerHeight) {  // a tab that was reloaded in the background gives its frame no size until somebody looks at it
      const hit = ask.go && find(ask.go);
      if (hit) addEventListener("resize", () => { if (last === ask.n) go(ask.go, ask.mark); }, { once: true });
      return JSON.stringify({ asleep: true, go: ask.go ? { found: !!hit, id: tidy(hit?.id, 100), title: hit ? titled(hit) : "" } : null, sections: sections().slice(0, 120).map(name), total: 0 });
    }
    const went = ask.go ? await go(ask.go, ask.mark) : null;
    return JSON.stringify({ ...look(), go: went });
  }
  async function draw(ask) {
    if (!innerHeight) return null;
    return teamKitDraw()(ask.draw);  // from orgchart.py: panedraw.js
  }
  let last = null, busy = null, port = null;  // an ask is repeated until it is answered: do it once, answer every port
  addEventListener("message", e => {
    if (e.source !== parent || e.data?.teamKit !== "look" || !e.ports[0]) return;
    e.stopImmediatePropagation();  // not a message of the page's own
    if (e.data.n !== last) { last = e.data.n; busy = (e.data.draw ? draw : answer)(e.data).catch(() => ""); }
    const to = port = e.ports[0], big = !!e.data.draw;
    busy.then(s => { if (!big || to === port) to.postMessage(s); });  // a picture goes once, to the last that asked
  });
})();
