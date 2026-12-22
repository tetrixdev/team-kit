// Not loaded by orgchart.html: orgchart.py puts this into the HTML the side window shows, with panereader.js, as
// the function that copies that page's visible part when a screenshot is asked for (see pane_reader). `lib` is
// vendor/modern-screenshot.js: it copies elements with their computed styles into an SVG. This adds what the library
// lacks: only what is in the window is copied (a page of 50000 px costs no more than its screen), and each block is
// put where it stands on the screen, scrolled, stuck or fixed. The SVG goes to the org chart page as text, which has
// it painted elsewhere (paneRender in pane.js): pictures from the page's own folder are only put in there, in their
// place in the copy, because this page may not read them. `threeD`: the canvases that WebGL or WebGPU draws on.
(lib) => async ({ w, h }, threeD) => {
  const root = document.documentElement, body = document.body, css = e => getComputedStyle(e), at = location.href.replace(/[^/]*$/, "");
  const flowing = /^(block|flow-root|list-item)$/, out = /^(absolute|fixed)$/, px = v => parseFloat(v) || 0, clear = c => c === "transparent" || /[,/] ?0\)$/.test(c);
  const info = new Map(), shells = new Set(), local = [], lost = { frame: new Set(), picture: new Set(), video: new Set(), canvas: new Set() }, rules = [];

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

  // What a canvas shows can only be read in the moment it is drawn when WebGL draws it: right after the page's own turn in a frame.
  const canvases = new Map(), here = [...keep].filter(e => e.localName === "canvas" && e.width && e.height);
  const read = () => { for (const e of here) try {
    const c = document.createElement("canvas"), g = c.getContext("2d"); c.width = e.width; c.height = e.height; g.drawImage(e, 0, 0);
    const u = c.toDataURL(), empty = threeD.has(e) && !g.getImageData(0, 0, c.width, c.height).data.some(v => v);
    canvases.set(e, empty ? null : u);
  } catch { canvases.set(e, null); } };
  if (here.length) await new Promise(r => { const t = setTimeout(() => { read(); r(); }, 150); requestAnimationFrame(() => { clearTimeout(t); read(); r(); }); });

  const path = [root];  // the library asks for each element before it copies it and tells when it has: this keeps which one
  const take = n => { if (n.nodeType === 1) path.push(n); return true; };
  const taken = new Map(), videos = new Map();  // per element: how many of its children are copied; its videos and their place among those
  function filter(n) {
    const p = n.parentElement, yes = choose(n);
    if (yes && n.localName === "video") {  // the library would load it anew, and may wait for that forever
      path.pop(); const i = still(n); if (!videos.has(p)) videos.set(p, []); videos.get(p).push([taken.get(p) || 0, i]); return false;
    }
    if (yes) taken.set(p, (taken.get(p) || 0) + 1);
    return yes;
  }
  function still(e) {  // a video as the picture it shows now
    const i = document.createElement("img"), cs = css(e); let src = "";
    for (const k of cs) i.style.setProperty(k, cs.getPropertyValue(k));
    try { if (e.readyState >= 2 && (e.currentTime || !e.poster)) { const c = document.createElement("canvas"); c.width = e.videoWidth; c.height = e.videoHeight; c.getContext("2d").drawImage(e, 0, 0); src = c.toDataURL(); } } catch {}
    if (!src && e.poster && !e.currentTime) src = e.poster;
    if (!src || e.controls) lost.video.add(e);
    if (!src) { src = none; if (clear(cs.backgroundColor)) i.style.backgroundColor = "#000"; }
    i.src = src; dress(e, i); return i;
  }
  function choose(n) {
    const p = n.parentElement;
    if (n.localName === "source") return false;  // the copy names the picture that was chosen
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
    const e = path.pop(); if (!e) return;
    for (const [i, v] of (videos.get(e) || []).reverse()) copy.insertBefore(v, copy.childNodes[i] || null);
    dress(e, copy);
  }
  function dress(e, copy) {
    const st = copy.style; if (!st || e.ownerSVGElement) return;
    const set = o => { for (const k in o) st.setProperty(k, o[k], "important"); };
    for (const a of ["popover", "hidden", "loading", "srcset", "sizes"]) copy.removeAttribute(a);
    if (e.matches("input[type=password],[autocomplete*=password]")) { copy.setAttribute("value", ""); copy.value = ""; if (e.matches("textarea")) copy.textContent = ""; }
    else if (e.localName === "textarea") copy.textContent = e.value;
    if (e.localName === "option") { if (e.selected) copy.setAttribute("selected", ""); else copy.removeAttribute("selected"); return; }
    if (/^(input|textarea|select|button|progress|meter)$/.test(e.localName)) plain(e, st);
    set({ animation: "none", "container-type": "normal", "content-visibility": "visible" });
    if (e === root) return set({ position: "relative", margin: "0", overflow: "hidden", display: "flow-root" });
    if (e.getRootNode() !== document) return;
    const cs = css(e), p = e.parentElement, k = look(p), own = look(e), r = rects.get(e);
    if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) set({ overflow: "hidden" });
    if (cs.webkitTextFillColor === cs.color) set({ "-webkit-text-fill-color": "currentcolor" });  // as a colour it would go before that of a list's dot
    if (/^(iframe|object|embed)$/.test(e.localName)) lost.frame.add(e);
    if (canvases.has(e)) { const u = canvases.get(e); if (!u) lost.canvas.add(e); else if (copy.localName === "img") copy.src = u; else copy.style.background = `url("${u}") 0 0 / 100% 100%`; }
    for (const [pseudo, on] of [["::marker", cs.display === "list-item"], ["::placeholder", e.placeholder && !e.value]]) if (on) {  // the library leaves these out
      const c = getComputedStyle(e, pseudo), id = `tk${rules.length}`; copy.setAttribute("data-tk", id);
      rules.push(`[data-tk=${id}]${pseudo}{color:${c.color};-webkit-text-fill-color:currentcolor;font-size:${c.fontSize};font-weight:${c.fontWeight}}`);
    }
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

  // A picture from the page's own folder can't be read in here (nor may it be): a mark stands for it until the SVG is painted.
  const none = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  function mark(url) {
    if (!url.startsWith(at)) return null;
    const u = url.slice(at.length); let i = local.indexOf(u); if (i < 0) i = local.push(u) - 1;
    return `data:image/x-tk,${i};`;
  }
  async function fetchFn(url) {
    try { url = new URL(url, document.baseURI).href; } catch {}
    const own = mark(url); if (own) return own;
    try {
      const b = await (await fetch(url, { signal: AbortSignal.timeout(1500), credentials: "omit" })).blob(); if (!b.type.startsWith("image/")) throw 0;
      return await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(b); });
    } catch { lost.picture.add(url); return none; }
  }

  // The library compares every style with that of the bare element. It wants a frame of its own for that, which a sandboxed page can't look into: a shadow root keeps the page's styles out as well.
  const host = document.createElement("div"); host.style.cssText = "all:initial;display:none"; const bare = host.attachShadow({ mode: "closed" });
  const make = n => document.createElement(/-|^(iframe|object|embed|script)$/.test(n) ? "span" : n);  // never one of the page's own elements, or one that loads something
  const sandbox = { remove() {}, contentWindow: { getComputedStyle: (e, p) => getComputedStyle(e, p), document: { createElement: make, createElementNS: (ns, n) => document.createElementNS(ns, n), body: { appendChild: e => bare.appendChild(e), removeChild: e => bare.removeChild(e) } } } };

  const rs = css(root), bs = css(body);
  const dark = /dark/.test(rs.colorScheme) && (!/light/.test(rs.colorScheme) || matchMedia("(prefers-color-scheme: dark)").matches);
  const ground = !clear(rs.backgroundColor) ? rs.backgroundColor : !clear(bs.backgroundColor) ? bs.backgroundColor : dark ? "#121212" : "#fff";
  root.append(host);
  let svg;
  try {  // timeout: how long it waits for pictures anywhere on the page that are not there yet (lazy ones never come)
    svg = await lib.domToForeignObjectSvg(root, { width: w, height: h, backgroundColor: ground, timeout: 500, features: { restoreScrollPosition: false, copyScrollbar: false }, filter, onCloneEachNode: place, fetchFn, sandbox });
  } finally { host.remove(); }
  // What the library passed over (a picture in an SVG, a mask) still has its address: marked now, or counted as not drawn.
  const left = u => { if (/^(data:|#|$)/.test(u)) return u; let full = ""; try { full = new URL(u, document.baseURI).href; } catch {} const own = mark(full); if (!own) lost.picture.add(full); return own || none; };
  for (const e of svg.querySelectorAll("img,image")) for (const a of ["src", "href", "xlink:href"]) if (e.hasAttribute(a)) e.setAttribute(a, left(e.getAttribute(a)));
  for (const e of svg.querySelectorAll("[style*='url(']")) e.setAttribute("style", e.getAttribute("style").replace(/url\((["'])(.*?)\1\)/g, (m, q, u) => /^(data:|#)/.test(u) || u.startsWith(location.href + "#") ? m : `url(${q}${left(u)}${q})`));
  const add = (n, o, first) => { const e = document.createElementNS(svg.namespaceURI, n); for (const k in o) e.setAttribute(k, o[k]); if (first) svg.prepend(e); else svg.append(e); return e; };
  add("rect", { width: w, height: h, fill: ground }, true);
  if (rules.length) add("style", {}, true).textContent = rules.join("\n");
  // Scrollbars that take room, simply: where the page and its boxes are scrolled to.
  for (const e of keep) {
    const cs = css(e), full = e === root, wide = full ? innerWidth - root.clientWidth : e.offsetWidth - e.clientWidth - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    if (wide < 4 || !full && !/auto|scroll/.test(cs.overflowY) || e.scrollHeight <= e.clientHeight) continue;
    const r = rects.get(e), x = full ? w - wide : r.right - px(cs.borderRightWidth) - wide, y = full ? 0 : r.top + e.clientTop, len = e.clientHeight, t = Math.max(20, len * len / e.scrollHeight);
    add("rect", { x, y, width: wide, height: len, fill: dark ? "#2c2c2c" : "#f1f1f1" });
    add("rect", { x: x + wide * .3, y: y + (len - t) * e.scrollTop / (e.scrollHeight - len), width: wide * .4, height: t, fill: dark ? "#9f9f9f" : "#8b8b8b" });
  }
  // Characters XML does not know would spoil all of it.
  const text = new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\v\f\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "");
  return { svg: text, info: JSON.stringify({ local, lost: Object.fromEntries(Object.entries(lost).map(([k, v]) => [k, v.size])) }) };
}
