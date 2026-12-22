// Not loaded by orgchart.html: orgchart.py puts this into the HTML the side window shows, with panereader.js, as
// the function that draws that page's visible part when a screenshot is asked for (see pane_reader). `lib` is
// vendor/modern-screenshot.js: it copies elements with their computed styles into an SVG and paints that.
// This adds what the library lacks: only what is in the window is copied (a page of 50000 px costs no more than
// its screen), and each block is put where it stands on the screen, scrolled, stuck or fixed.
(lib) => async ({ w, h, pw, ph }) => {
  const root = document.documentElement, body = document.body, css = e => getComputedStyle(e), at = location.href.replace(/[^/]*$/, "");
  const flowing = /^(block|flow-root|list-item)$/, out = /^(absolute|fixed)$/, px = v => parseFloat(v) || 0;
  const info = new Map(), shells = new Set(), pictures = [], lost = new Set();
  // A page whose own rules (CSP) forbid this kind of picture would come out blank: better no picture.
  await new Promise((ok, no) => { const i = new Image(); i.onload = ok; i.onerror = () => no(Error("not allowed")); i.src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>"; });

  // ---- What is in the window: an element with a part of itself, or of something in it, there ----
  const every = [root, ...root.querySelectorAll("*")], rects = new Map(), keep = new Set([root, body]);
  if (every.length > 200000) throw Error("too big");
  for (const e of every) rects.set(e, e.getBoundingClientRect());
  for (let i = every.length; i--;) {
    const e = every[i], r = rects.get(e);
    if (keep.has(e) || (r.width || r.height) && r.bottom > -20 && r.right > -20 && r.top < h + 20 && r.left < w + 20) { keep.add(e); if (e.parentElement) keep.add(e.parentElement); }
  }

  // A transform that only moves is taken into the place; under a turned or scaled one everything keeps its own layout.
  const matrix = cs => { let m = new DOMMatrix(cs.transform === "none" ? "" : cs.transform);
    if (cs.translate !== "none" || cs.rotate !== "none" || cs.scale !== "none") m = new DOMMatrix([1, .001, 0, 1, 0, 0]);  // the separate properties: left as they are
    return m; };
  const moves = m => m.is2D && m.a === 1 && m.d === 1 && !m.b && !m.c;

  // How the children of `p` are laid out. "blocks": boxes under each other and nothing else, so each can be placed
  // and those out of the window left out; "text": lines, kept whole; "own": flex, grid, tables, floats.
  function look(p) {
    let k = info.get(p); if (k) return k;
    const cs = css(p), up = p === root ? null : look(p.parentElement);
    info.set(p, k = { cs, kind: "own", turned: !!up?.turned || !moves(matrix(cs)), y: 0, x: 0 });
    if (k.turned) return k;
    if (up?.kind === "text" && /^inline$|^contents$/.test(cs.display)) { k.kind = "text"; return k; }
    if (p.namespaceURI !== root.namespaceURI || p.shadowRoot || !flowing.test(cs.display) || cs.columnCount !== "auto" || cs.columnWidth !== "auto" || !cs.writingMode.startsWith("horizontal")) return k;
    const before = getComputedStyle(p, "::before");
    let kind = before.content !== "none" && before.content !== "normal" && !out.test(before.position) && before.display !== "none" && before.height !== "0px" ? "own" : "blocks";
    for (const n of p.childNodes) {
      if (n.nodeType === 3) { if (n.data.trim() || /^(pre|break)/.test(cs.whiteSpaceCollapse || cs.whiteSpace) && n.data) { kind = "text"; break; } continue; }
      if (n.nodeType !== 1) continue;
      const c = css(n); if (c.display === "none" || out.test(c.position)) continue;
      if (/^(inline|contents|ruby)/.test(c.display)) { kind = "text"; break; }
      if (c.float !== "none" || !/^(block|flow-root|list-item|flex|grid|table)$/.test(c.display)) kind = "own";
    }
    const r = p === root ? { top: 0, left: 0 } : rects.get(p);  // the page in the copy is not scrolled: what is in it moves up
    k.kind = kind; k.y = r.top + p.clientTop + px(cs.paddingTop); k.x = r.left + p.clientLeft + px(cs.paddingLeft);
    return k;
  }
  // The box in the copy that an absolute one is placed against.
  function anchor(e) {
    for (let a = e.parentElement; a && a !== root; a = a.parentElement) {
      const c = css(a);
      if (c.position !== "static" || !moves(matrix(c)) || c.filter !== "none" || c.perspective !== "none" || (c.backdropFilter || "none") !== "none" || /paint|layout|strict|content/.test(c.contain) || /transform|filter/.test(c.willChange))
        return { x: rects.get(a).left + a.clientLeft, y: rects.get(a).top + a.clientTop };
    }
    return { x: 0, y: 0 };
  }

  const path = [root];  // the library asks for each element before it copies it and tells when it has: this keeps which one
  const take = n => { if (n.nodeType === 1) path.push(n); return true; };
  function filter(n) {
    const p = n.parentElement;
    if (!p || n.getRootNode() !== document) return take(n);
    if (shells.has(p)) return false;
    if (/^(select|optgroup|datalist)$/.test(p.localName)) return take(n);  // options have no box of their own
    if (n.nodeType !== 1 || keep.has(n)) return take(n);
    const k = look(p), c = css(n);
    if (c.display === "none") return false;
    if (k.turned || k.kind === "text" || n.namespaceURI !== root.namespaceURI) return take(n);
    if (k.kind === "blocks" || out.test(c.position)) return false;
    if (!/^(inline|contents)$/.test(c.display)) shells.add(n);  // its place stays, empty
    return take(n);
  }

  // A control the page left as it is: with a border or background written out it would lose the system's own look.
  const looks = {};
  function plain(e, st) {
    const read = c => [c.backgroundColor, c.backgroundImage, c.borderTopWidth, c.borderTopStyle, c.borderTopColor, c.borderLeftColor, c.borderTopLeftRadius].join(), type = `${e.localName} ${e.type}`;
    if (!looks[type]) { const b = make(e.localName); if (e.localName === "input") b.type = e.type; bare.append(b); looks[type] = read(css(b)); b.remove(); }
    if (read(css(e)) === looks[type]) for (const k of [...st]) if (/^(background|border)-/.test(k)) st.removeProperty(k);
  }

  function place(copy) {
    const e = path.pop(), st = copy?.style; if (!e || !st || e.ownerSVGElement) return;
    const set = o => { for (const k in o) st.setProperty(k, o[k], "important"); };
    for (const a of ["popover", "hidden", "loading"]) copy.removeAttribute(a);
    if (e.matches("input[type=password],[autocomplete*=password]")) { copy.setAttribute("value", ""); copy.value = ""; if (e.matches("textarea")) copy.textContent = ""; }
    else if (e.localName === "textarea") copy.textContent = e.value;
    if (e.localName === "option") { if (e.selected) copy.setAttribute("selected", ""); else copy.removeAttribute("selected"); return; }
    if (/^(input|textarea|select|button|progress|meter)$/.test(e.localName)) plain(e, st);
    set({ animation: "none", "container-type": "normal", "content-visibility": "visible" });
    if (e === root) return set({ position: "relative", margin: "0", overflow: "hidden", display: "flow-root" });
    if (e.getRootNode() !== document) return;
    const cs = css(e), p = e.parentElement, k = look(p), own = look(e), r = rects.get(e);
    if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) set({ overflow: "hidden" });
    if (e.localName === "img") picture(e, cs, r);
    if (/^(iframe|object|embed)$/.test(e.localName)) lost.add(e);
    if (k.turned || e.localName === "br") return;
    if (!own.turned && cs.transform !== "none") set({ transform: "none", ...(cs.position === "static" ? { position: "relative" } : {}) });
    const free = { right: "auto", bottom: "auto", margin: "0" };
    if (own.turned) { /* stays where the library puts it */ }
    else if (out.test(cs.position) || cs.position === "sticky" && k.kind === "blocks") {
      const a = anchor(e); set({ position: "absolute", ...free, left: `${r.left - a.x}px`, top: `${r.top - a.y}px` });
    } else if (k.kind === "blocks") {
      set({ margin: `${r.top - k.y}px 0 0 ${r.left - k.x}px`, ...(cs.position === "relative" ? { inset: "0 auto auto 0" } : {}) }); k.y = r.bottom;
    } else if (k.kind === "own") {
      if (/flex|grid/.test(k.cs.display)) set({ flex: "none", "min-width": "0", "min-height": "0" });
      let x = -p.scrollLeft, y = -p.scrollTop;
      if (cs.position === "sticky") { const was = e.style.position; e.style.position = "static"; const o = e.getBoundingClientRect(); e.style.position = was; x += r.left - o.left; y += r.top - o.top; set({ position: "relative", inset: "auto" }); }
      if (x || y) set({ translate: `${x}px ${y}px` });
    }
    if (own.kind === "blocks") set({ display: cs.display === "list-item" ? "flow-root list-item" : "flow-root" });
    if (own.kind === "text" && !shells.has(e)) {
      const line = document.createRange(); line.selectNodeContents(e); const all = [...line.getClientRects()].filter(b => b.width);
      if (all.length && cs.whiteSpace === "normal" && cs.display !== "inline" && Math.max(...all.map(b => b.top)) < Math.min(...all.map(b => b.bottom))) set({ "white-space": "nowrap" });  // one line stays one
      if ((e.scrollLeft || e.scrollTop) && e.localName !== "textarea") { const d = document.createElement("div"); d.style.cssText = `display:block;translate:${-e.scrollLeft}px ${-e.scrollTop}px`; d.append(...copy.childNodes); copy.append(d); }
    }
    let top = false; try { top = e.matches(":modal") || e.matches(":popover-open"); } catch {}
    if (top) set({ "z-index": "2147483647", "box-shadow": `0 0 0 9999px ${getComputedStyle(e, "::backdrop").backgroundColor}` });
  }

  // A picture from the page's own folder can't be read in here (nor may it be): its place goes along and the org chart page puts it in.
  function picture(e, cs, r) {
    const src = e.currentSrc || e.src; if (!src.startsWith(at) || !r.width || cs.visibility !== "visible") return;
    const over = document.elementFromPoint(Math.max(0, Math.min(w - 1, r.left + r.width / 2)), Math.max(0, Math.min(h - 1, r.top + r.height / 2)));
    if (over && !over.contains(e) || pictures.length >= 40) { lost.add(src); return; }
    let c = [0, 0, w, h];
    for (let a = e.parentElement; a && a !== body; a = a.parentElement) if (css(a).overflowX !== "visible") { const b = rects.get(a); c = [Math.max(c[0], b.left), Math.max(c[1], b.top), Math.min(c[2], b.right), Math.min(c[3], b.bottom)]; }
    pictures.push({ src: src.slice(at.length), box: [r.left + e.clientLeft + px(cs.paddingLeft), r.top + e.clientTop + px(cs.paddingTop), px(cs.width), px(cs.height)].map((v, i) => i > 1 && cs.boxSizing === "border-box" ? v - (i === 2 ? r.width - e.clientWidth + px(cs.paddingLeft) + px(cs.paddingRight) : r.height - e.clientHeight + px(cs.paddingTop) + px(cs.paddingBottom)) : v),
      clip: c, fit: cs.objectFit, round: Math.min(px(cs.borderTopLeftRadius) * (/%/.test(cs.borderTopLeftRadius) ? r.width / 100 : 1), r.width / 2) });
  }
  const none = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  async function fetchFn(url) {
    if (url.startsWith(at)) { if (!pictures.some(p => at + p.src === url)) lost.add(url); return none; }
    try {
      const b = await (await fetch(url, { signal: AbortSignal.timeout(1500), credentials: "omit" })).blob(); if (!b.type.startsWith("image/")) throw 0;
      return await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(b); });
    } catch { lost.add(url); return none; }
  }

  // The library compares every style with that of the bare element. It wants a frame of its own for that, which a sandboxed page can't look into: a shadow root keeps the page's styles out as well.
  const host = document.createElement("div"); host.style.cssText = "all:initial;display:none"; const bare = host.attachShadow({ mode: "closed" });
  const make = n => document.createElement(/-|^(iframe|object|embed|script)$/.test(n) ? "span" : n);  // never one of the page's own elements, or one that loads something
  const sandbox = { remove() {}, contentWindow: { getComputedStyle: (e, p) => getComputedStyle(e, p), document: { createElement: make, createElementNS: (ns, n) => document.createElementNS(ns, n), body: { appendChild: e => bare.appendChild(e), removeChild: e => bare.removeChild(e) } } } };

  const clear = c => c === "transparent" || /[,/] ?0\)$/.test(c), rs = css(root), bs = css(body);
  const dark = /dark/.test(rs.colorScheme) && (!/light/.test(rs.colorScheme) || matchMedia("(prefers-color-scheme: dark)").matches);
  const ground = !clear(rs.backgroundColor) ? rs.backgroundColor : !clear(bs.backgroundColor) ? bs.backgroundColor : dark ? "#121212" : "#fff";
  root.append(host);
  let drawn;
  try {
    drawn = await lib.domToCanvas(root, { width: w, height: h, scale: pw / w, backgroundColor: ground, timeout: 1500, features: { restoreScrollPosition: false, copyScrollbar: false }, filter, onCloneEachNode: place, fetchFn, sandbox });
  } finally { host.remove(); }
  const c = document.createElement("canvas"); c.width = pw; c.height = ph;
  const g = c.getContext("2d"), s = pw / w; g.fillStyle = ground; g.fillRect(0, 0, pw, ph); g.drawImage(drawn, 0, 0);
  // Scrollbars that take room, simply: where the page and its boxes are scrolled to.
  for (const e of keep) {
    const cs = css(e), full = e === root, wide = full ? innerWidth - root.clientWidth : e.offsetWidth - e.clientWidth - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    if (wide < 4 || !full && !/auto|scroll/.test(cs.overflowY) || e.scrollHeight <= e.clientHeight) continue;
    const r = rects.get(e), x = full ? w - wide : r.right - px(cs.borderRightWidth) - wide, y = full ? 0 : r.top + e.clientTop, len = e.clientHeight, t = Math.max(20, len * len / e.scrollHeight);
    g.fillStyle = dark ? "#2c2c2c" : "#f1f1f1"; g.fillRect(x * s, y * s, wide * s, len * s);
    g.fillStyle = dark ? "#9f9f9f" : "#8b8b8b"; g.fillRect((x + wide * .3) * s, (y + (len - t) * e.scrollTop / (e.scrollHeight - len)) * s, wide * .4 * s, t * s);
  }
  const blob = await new Promise(r => c.toBlob(r, "image/png")); if (!blob) throw Error("no picture");
  return { png: await blob.arrayBuffer(), info: JSON.stringify({ pictures, missing: lost.size }) };
}
