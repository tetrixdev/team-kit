// Not loaded by orgchart.html: orgchart.py puts this in front of the HTML that the side window shows
// (pane_reader_at), never in the file itself. It runs inside the shown page, sandboxed as that page is.
// It does nothing until the org chart page asks (paneRead in pane.js). An ask brings a port of its own;
// the answer, one JSON string, goes back through that port only. Nothing here is trusted by the other side.
(() => {
  document.currentScript?.remove();
  if (parent === window) return;  // opened in a tab of its own: nobody asks
  // Only by watching is it known which canvases are drawn on with WebGL (asking a canvas would decide it); for the page nothing changes.
  const threeD = new WeakSet();
  HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, { apply(f, c, a) { const g = Reflect.apply(f, c, a); if (g && /webgl|webgpu/.test(a[0])) threeD.add(c); return g; } });
  // The side window allows no dialogs (pane.js): the calls do nothing there. The org chart page is told once, so that it can say so.
  let told = false;
  for (const n of ["alert", "confirm", "prompt", "print"]) window[n] = new Proxy(window[n], { apply(f, _, a) { if (!told) { told = true; parent.postMessage({ teamKit: "dialog" }, "*"); } return Reflect.apply(f, window, a); } });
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
      out.push({ el, id, level: +(/^H(\d)$/.exec(el.tagName)?.[1] ?? el.getAttribute("aria-level") ?? 2) || 2, title: typed(el) ? "" : tidy(el.textContent, 100) });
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
    for (const down of [1, 12, 24, 40]) for (let e = document.elementFromPoint(b.left + b.width / 2, top + down); e; e = e.parentElement) {  // it may float a little below the edge
      const c = getComputedStyle(e), r = e.getBoundingClientRect(); if (!/fixed|sticky/.test(c.position) || r.bottom >= top + (innerHeight - top) * .4) continue;
      if (r.top <= top + 1 || c.position === "fixed" || Math.abs(r.top - top - parseFloat(c.top)) < 2) return Math.max(top, r.bottom);  // a sticky one only where it sticks
    }
    return top;
  }

  // ---- Can it be seen? ----
  const alpha = c => { const m = /^rgba\(.*,\s*([\d.]+)\)$|\/\s*([\d.]+)\)$/.exec(c); return c === "transparent" ? 0 : m ? +(m[1] ?? m[2]) : 1; };
  const faint = e => {
    let o = 1;
    for (; e && o > .1; e = e.parentElement) { const c = getComputedStyle(e), m = /opacity\(([\d.]+)\)/.exec(c.filter); o *= c.opacity * (m ? m[1] : 1); }
    return o <= .1;
  };
  const rgb = c => /^rgba?\(/.test(c) ? c.match(/[\d.]+/g).slice(0, 3).map(Number) : null;
  // Do the letters of `e` stand out? `pile`: what is there, from `e` down. Not when they are see-through or have the
  // colour of the ground; when the ground is a picture or unclear, they count as seen.
  function inked(e, pile) {
    const c = getComputedStyle(e), ink = c.webkitTextFillColor || c.color;
    if (c.textShadow !== "none" || parseFloat(c.webkitTextStrokeWidth) > 0) return true;
    for (let a = e; a; a = a.parentElement) if (/text/.test(getComputedStyle(a).backgroundClip)) return true;
    if (alpha(ink) <= .1) return false;
    const same = g => { const a = rgb(ink), b = rgb(g); return a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) < 4 : ink === g; };
    for (const x of pile) {
      const g = getComputedStyle(x), solid = alpha(g.backgroundColor);
      if (g.backgroundImage !== "none" || /^(img|canvas|video|iframe|object|embed|svg)$/i.test(x.tagName)) return true;
      if (["::before", "::after"].some(p => { const q = getComputedStyle(x, p); return q.content !== "none" && q.content !== "normal" && (q.backgroundImage !== "none" || alpha(q.backgroundColor) > .1); })) return true;
      if (solid > .9) return !same(g.backgroundColor);
      if (solid > .1) return true;
    }
    return /dark/.test(getComputedStyle(document.documentElement).colorScheme) || !same("rgb(255, 255, 255)");
  }
  function folded(e) {  // cut away by a box around it that does not scroll: a closed accordion, a slide off to the side
    const r = e.getBoundingClientRect();
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a); if (!/hidden|clip/.test(c.overflowX + c.overflowY)) continue;
      const b = a.getBoundingClientRect(); if (Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) < 2 || Math.min(r.right, b.right) - Math.max(r.left, b.left) < 2) return true;
    }
    return false;
  }
  function covers(e) {
    const c = getComputedStyle(e);
    return +c.opacity > .5 && (alpha(c.backgroundColor) > .5 || c.backgroundImage !== "none" || /^(img|canvas|video|iframe|input|textarea|select|object|embed)$/i.test(e.tagName));
  }
  // The first of the lines `rects` of `box` that is really there to see: asked at three points what the browser has there.
  function lineSeen(box, rects, top) {
    if (!drawn(box) || faint(box)) return null;
    const blind = getComputedStyle(box).pointerEvents === "none"; let tries = 0;  // still, by a rule of its own: then only cut-off counts
    for (const r of rects) {
      const y = (Math.max(r.top, top) + Math.min(r.bottom, innerHeight)) / 2, l = Math.max(0, r.left), q = Math.min(innerWidth, r.right);
      if (r.bottom - top < r.height / 3 || innerHeight - r.top < r.height / 3 || q - l < 2 || r.height < 2) continue;
      if (++tries > 40) return null;
      if (blind) { if (!folded(box)) return r; continue; }
      for (const x of [l + Math.min(10, (q - l) / 2), (l + q) / 2, q - Math.min(10, (q - l) / 2)]) {
        const pile = document.elementsFromPoint(x, y), i = pile.findIndex(e => box.contains(e));
        if (i >= 0 && !pile.slice(0, i).some(covers) && inked(pile[i], pile.slice(i))) return r;
      }
    }
    return null;
  }
  const linesOf = n => { const g = document.createRange(); g.selectNodeContents(n); return g.getClientRects(); };
  const typed = n => n.isContentEditable;  // what somebody typed stays out, like the text of fields

  function text(top) {  // the start of what is readable now
    const walk = document.createTreeWalker(document.body, 5, { acceptNode(n) {
      if (n.nodeType === 3) return n.data.trim() ? 1 : 3;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|IFRAME)$/i.test(n.tagName) || typed(n)) return 2;
      const r = n.getBoundingClientRect();
      return r.height > 0 && r.width > 0 && (r.bottom <= top || r.top >= innerHeight) ? 2 : 3;
    } });
    const end = performance.now() + 150; let out = "", was = null, n;
    while (out.length < 700 && performance.now() < end && (n = walk.nextNode())) {
      const box = n.parentElement, line = lineSeen(box, linesOf(n), top); if (!line) continue;
      const c = document.caretRangeFromPoint?.(Math.max(0, line.left) + 1, (Math.max(line.top, top) + Math.min(line.bottom, innerHeight)) / 2), from = c?.startContainer === n ? c.startOffset : 0;  // not what is scrolled away above it
      const block = box.closest(BLOCK); out += (out && block !== was ? "\n" : "") + n.data.slice(from, from + 700).replace(/\s+/g, " "); was = block;
    }
    return out.slice(0, 700);
  }

  // The browser does not name what the mouse goes through, so for the length of one look nothing lets it through. A sheet
  // added this way changes nothing in the document, and is gone before anything is painted.
  function look() {
    const was = document.adoptedStyleSheets; let sheet = null;
    try { sheet = new CSSStyleSheet(); sheet.replaceSync("*{pointer-events:auto!important}"); document.adoptedStyleSheets = [...was, sheet]; } catch {}
    try { return seen(); } finally { if (sheet) document.adoptedStyleSheets = was; }
  }
  function seen() {
    const s = scroller(), top = start(s), line = top + (innerHeight - top) * .12, all = sections(), inView = [];
    let modal = null; try { modal = [...document.querySelectorAll("dialog:modal")].pop() || null; } catch {}
    // A heading counts for where the person is when it stands above that line, not beside the window, folded away or behind an open dialog.
    const stands = (e, r) => r.height && r.right > 1 && r.left < innerWidth - 1 && (!modal || modal.contains(e)) && drawn(e) && !faint(e) && !folded(e);
    const here = [];
    for (let i = all.length, level = 9; i--;) {
      const x = all[i], r = x.el.getBoundingClientRect(), high = r.top <= line;
      if (r.bottom > top && r.top < innerHeight && (x.el.matches(HEAD) ? lineSeen(x.el, linesOf(x.el), top) : stands(x.el, r))) inView.unshift(name(x));
      if (high && x.level < level && here.length < 5 && stands(x.el, r)) { here.unshift(name(x)); level = x.level; }
    }
    let list = all; for (let l = 5; list.length > 120 && l > 1; l--) list = all.filter(x => x.level <= l);
    return { y: Math.round(s.scrollTop), height: s.scrollHeight, view: s.clientHeight, width: innerWidth, here, seen: inView.slice(0, 30), sections: list.slice(0, 120).map(name), total: all.length, text: text(top) };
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

  let later = null;  // a jump that waits until somebody looks at this page again; a new one takes its place, a question does not
  const wake = () => { if (later && innerHeight) { const a = later; later = null; go(a.go, a.mark); } };
  addEventListener("resize", wake); document.addEventListener("visibilitychange", wake);
  async function answer(ask) {
    if (ask.go) later = null;
    while (document.readyState === "loading" && performance.now() < 5000) await pause(40);
    if (ask.go) while (document.readyState !== "complete" && performance.now() < 2500) await pause(40);  // pictures still move things
    for (let i = 0; !innerHeight && !document.hidden && i < 10; i++) await pause(40);  // just shown again
    if (!innerHeight) {  // a tab that was reloaded in the background gives its frame no size until somebody looks at it
      const hit = ask.go && find(ask.go);
      if (hit) later = ask;
      return JSON.stringify({ asleep: true, go: ask.go ? { found: !!hit, id: tidy(hit?.id, 100), title: hit ? titled(hit) : "" } : null, sections: sections().slice(0, 120).map(name), total: 0 });
    }
    const went = ask.go ? await go(ask.go, ask.mark) : null;
    return JSON.stringify({ ...look(), go: went });
  }
  async function draw(ask) {
    if (!innerHeight) return null;
    return teamKitDraw()(ask.draw, threeD);  // from orgchart.py: panedraw.js
  }
  let last = null, busy = null, port = null;  // an ask is repeated until it is answered: do it once, answer every port
  // The person is writing in the org chart page, which holds a clear layer over this page (guard.js): it passes on the wheel, and
  // the press that ends it. As if made here, but for what a browser grants to a real press only.
  const chain = function* (el) { for (; el; el = el.parentElement ?? el.getRootNode().host) yield el; };
  function passed({ teamKit: what, x, y, dx, dy }) {
    let at = document.elementFromPoint(x, y); while (at?.shadowRoot?.elementFromPoint(x, y) && at.shadowRoot.elementFromPoint(x, y) !== at) at = at.shadowRoot.elementFromPoint(x, y);
    if (!at) return;
    const how = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y };
    if (what === "wheel") {
      if (!at.dispatchEvent(new WheelEvent("wheel", { ...how, deltaX: dx, deltaY: dy }))) return;
      for (const el of chain(at)) {
        const root = el === document.scrollingElement, s = getComputedStyle(el), can = o => root ? o !== "hidden" : /auto|scroll/.test(o), was = [el.scrollLeft, el.scrollTop];
        el.scrollBy({ left: can(s.overflowX) ? dx : 0, top: can(s.overflowY) ? dy : 0, behavior: "instant" });
        if (el.scrollLeft !== was[0] || el.scrollTop !== was[1]) return;
      }
      return;
    }
    const down = at.dispatchEvent(new PointerEvent("pointerdown", { ...how, button: 0, buttons: 1, isPrimary: true, pointerType: "mouse" })) && at.dispatchEvent(new MouseEvent("mousedown", { ...how, buttons: 1, detail: 1 }));
    if (down) for (const el of chain(at)) if (el.matches("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]")) { el.focus({ preventScroll: true }); break; }
    at.dispatchEvent(new PointerEvent("pointerup", { ...how, isPrimary: true, pointerType: "mouse" })); at.dispatchEvent(new MouseEvent("mouseup", { ...how, detail: 1 }));
    at.dispatchEvent(new MouseEvent("click", { ...how, detail: 1 }));
  }
  addEventListener("message", e => {
    if (e.source === parent && ["wheel", "press"].includes(e.data?.teamKit)) { e.stopImmediatePropagation(); return passed(e.data); }
    if (e.source !== parent || e.data?.teamKit !== "look" || !e.ports[0]) return;
    e.stopImmediatePropagation();  // not a message of the page's own
    if (e.data.n !== last) { last = e.data.n; busy = (e.data.draw ? draw : answer)(e.data).catch(() => ""); }
    const to = port = e.ports[0], big = !!e.data.draw;
    busy.then(s => { if (!big || to === port) to.postMessage(s); });  // a picture goes once, to the last that asked
  });
})();
