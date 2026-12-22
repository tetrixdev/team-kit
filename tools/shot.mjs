#!/usr/bin/env node
// Fast page screenshot over the DevTools protocol, waiting until the page is really drawn.
// node tools/shot.mjs <url> <out.png> [--size 1270x1100] [--wait CSS] [--eval JS] [--expect JS] [--quiet 400] [--timeout 30] [--full] [--keep]
// --wait CSS: wait until something matches it; after 8 s it stops and names the selector (exit 1).
// --scheme dark|light: the prefers-color-scheme the page sees (default light).
// --expect JS: evaluated after drawing; its value is printed, and a false/0/empty value exits 3.
// --js FILE: a probe, evaluated in the page after it settled (an async IIFE may await); its value
//   is printed as JSON on the next line (an exception: {"error"}, exit 3). Do loops (hover sweeps,
//   many readings) inside it: one round trip instead of one per step. With out '-' no picture.
//
// Why: `msedge --headless --screenshot --virtual-time-budget=N` never finishes on a page with an
// open EventSource (the org chart's /api/events), so it runs until `timeout` kills the WSL side
// and leaves Edge running on Windows, holding its profile. Plain `--screenshot` returns in ~1 s
// but before the page has fetched its data (blank chart). This waits for: load, then no requests
// in flight (EventSource ignored) for --quiet ms, then --wait selector if given; then captures.
// Works with Linux/macOS Chrome or Chromium, and with Windows Edge/Chrome from WSL.
//
// --keep: a small daemon (this file with --daemon, on a unix socket) keeps the browser, the
// DevTools connection and one open tab per url and size. The next shot of the same page reuses
// the tab when it is still clean: no navigation, no new tab, only "settled, then capture"
// (about 0.2-0.3 s instead of 1.4 s). A reused tab is reloaded first when the page's code
// changed (the server's version differs from the page's window.codeVersion) and is never reused
// after --eval (that may have changed the page). Page errors are those since the tab's last load,
// as a fresh load would report. All worktrees with the same shot.mjs share one daemon, started
// from the main checkout's copy, so it outlives a worktree. It quits after 3 minutes without a
// request (15 while another program has a page open in its browser; 2 s when somebody waits in line
// for a browser on another port), or within 15 s when its own file is gone (worktree removed) or changed.
// The browser is always closed with it: tools/browser/open.mjs, which also lets only one run at a time
// on this computer and stops it above 2 GB or 20 pages; the shots under way then fail with that reason.
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { openBrowser, version, inLine, stoppedWhy } from './browser/open.mjs'

const argv = process.argv.slice(2)
const opt = { size: '1270x1100', quiet: 400, timeout: 30, port: 9333 }
const pos = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--full' || a === '--keep' || a === '--daemon') opt[a.slice(2)] = true
  else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i]
  else pos.push(a)
}
const t0 = Date.now()
const die = (m) => { console.error('shot: ' + m); process.exit(1) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const ME = fileURLToPath(import.meta.url)
const hashOf = (f) => { try { return createHash('sha1').update(readFileSync(f)).digest('hex').slice(0, 12) } catch { return '' } }
const code = (f) => hashOf(f) + hashOf(join(dirname(f), 'browser/open.mjs')).slice(0, 6)  // this file and the one that opens the browser
const HASH = code(ME)
const SOCK = `${process.env.TMPDIR || '/tmp'}/team-kit-shotd-${opt.port}-${HASH}.sock`

// The browser and one DevTools connection to it.
// A one-off shot uses the daemon's browser when that is on the same port, else one of its own, in its turn.
async function browser(kind) {
  let own = null, info = null
  if (kind !== 'daemon' && await inLine({ ok: h => h.kind === 'daemon' && h.port === +opt.port })) info = await version(+opt.port)
  if (!info) { own = await openBrowser({ port: +opt.port, kind, onStop: (why) => own?.onStop?.(why) ?? (kind === 'daemon' || die(why)) }); info = own.info }
  const ws = new WebSocket(info.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket')) })
  let id = 0
  const waiting = new Map(), listeners = []
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && waiting.has(d.id)) { const [res, rej] = waiting.get(d.id); waiting.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result) }
    else for (const l of listeners) l(d)
  }
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    if (ws.readyState !== 1) return rej(new Error('browser connection closed'))
    const n = ++id; waiting.set(n, [res, rej]); ws.send(JSON.stringify({ id: n, method, params, sessionId }))
  })
  return { ws, send, listeners, own }
}

// A tab with its own network and error bookkeeping, in a browser context of its own: a browser
// opens at most 6 connections to one server per context, and every org chart page holds one for
// its live updates, so in a shared context the sixth tab on a server hung all of them for good.
// A context goes away with the connection that made it: a daemon that dies leaves no tabs behind.
async function openTab(b, W, H) {
  const { browserContextId } = await b.send('Target.createBrowserContext', { disposeOnDetach: true })
  const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId: s } = await b.send('Target.attachToTarget', { targetId, flatten: true })
  const tab = { targetId, browserContextId, s, inflight: new Map(), lastNet: Date.now(), loaded: false, errors: [], dirty: false, done: new Set(), lastNew: Date.now() }
  b.listeners.push((d) => {
    if (d.sessionId !== s) return
    const p = d.params || {}
    if (d.method === 'Network.requestWillBeSent' && p.type !== 'EventSource' && !(p.type === 'Document' && p.frameId !== targetId)) { const path = p.request.url.split('?')[0], first = !tab.done.has(path); tab.inflight.set(p.requestId, { url: p.request.url, path, first, at: Date.now() }); tab.lastNet = Date.now(); if (first) tab.lastNew = Date.now() }
    if (d.method === 'Network.loadingFinished' || d.method === 'Network.loadingFailed') { const q = tab.inflight.get(p.requestId); if (q) { tab.done.add(q.path); if (q.first) tab.lastNew = Date.now() } tab.inflight.delete(p.requestId); tab.lastNet = Date.now() }
    if (d.method === 'Page.frameNavigated' && !p.frame?.parentId) { tab.loaded = false; tab.errors = []; tab.done.clear(); tab.lastNew = Date.now(); tab.inflight.clear(); tab.lastNet = Date.now() }
    if (d.method === 'Page.loadEventFired') { tab.loaded = true; tab.loadedAt = Date.now() }
    if (d.method === 'Runtime.exceptionThrown') tab.errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text)
  })
  await Promise.all([b.send('Page.enable', {}, s), b.send('Network.enable', {}, s), b.send('Runtime.enable', {}, s)])
  await b.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }, s)
  return tab
}

const closeTab = (b, tab) => b.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId }).catch(() => {})

async function navigate(b, tab, url) {
  tab.loaded = false; tab.errors = []; tab.done.clear(); tab.lastNew = Date.now(); tab.inflight.clear(); tab.lastNet = Date.now()
  await b.send('Page.navigate', { url }, tab.s)
}

// The page server's code and stylesheet versions, as its live connection says them
// ("event: hello", then "event: css" from servers that swap the stylesheet in place), or null.
async function serverVersion(url) {
  try {
    const u = new URL(url), sid = u.searchParams.get('id')
    if (!sid || !/^https?:$/.test(u.protocol)) return null
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 1500)
    const r = await fetch(`${u.origin}/api/events?id=${encodeURIComponent(sid)}`, { signal: ctl.signal })
    const rd = r.body.getReader(); let buf = '', helloAt = 0
    for (;;) {
      const next = rd.read(), more = helloAt ? Promise.race([next, sleep(150).then(() => ({ timeout: true }))]) : next
      const got = await more
      const h = /event: hello\ndata: ([^\n]*)\n/.exec(buf), c = /event: css\ndata: ([^\n]*)\n/.exec(buf)
      if (got.timeout || got.done) { ctl.abort(); return h ? { hello: h[1], css: c ? c[1] : null } : null }
      buf += Buffer.from(got.value).toString()
      const h2 = /event: hello\ndata: ([^\n]*)\n/.exec(buf), c2 = /event: css\ndata: ([^\n]*)\n/.exec(buf)
      if (h2 && c2) { ctl.abort(); return { hello: h2[1], css: c2[1] } }
      if (h2 && !helloAt) helloAt = Date.now()  // an older server sends no css event: wait a moment, then go on
    }
  } catch {}
  return null
}

// One shot in a tab that is open (fresh, navigated or reused): settle, --eval, --wait, --expect, capture.
async function take(b, tab, o) {
  const { s } = tab, quiet = Number(o.quiet)
  const scheme = o.scheme === 'dark' ? 'dark' : 'light'  // prefers-color-scheme for this shot (the page repaints on the change)
  if (tab.scheme !== scheme) { await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, s); tab.scheme = scheme }
  // Settled: loaded and no request for `quiet` ms. A page of a busy live session asks for something
  // all the time: 4 s after its load (or this wait's start) only addresses it had not fetched before count.
  const settle = async () => {
    const from = Date.now()
    for (;;) {
      const now = Date.now()
      if (tab.loaded && !tab.inflight.size && now - tab.lastNet >= quiet) break
      if (tab.loaded && now - Math.max(from, tab.loadedAt) > 4000 && now - tab.lastNew >= quiet && ![...tab.inflight.values()].some(q => q.first)) break
      await sleep(50)
    }
    // The org chart draws its first timeline after a chain of requests, and other updates can paint the
    // empty frame before that: wait for the line above it (#tlkick, written by layout()) or an error.
    // Never go on with an empty page: a check reading it would report wrong findings.
    for (const until = Date.now() + 12000; ; await sleep(50)) {
      const r = await b.send('Runtime.evaluate', { expression: '(q => { const k = q("#tlkick"), e = q("#tledge"); return !k || !!k.textContent.trim() || !!(e && e.textContent.trim()) || !!window.tlError })(s => document.querySelector(s))', returnByValue: true }, s)
      if (r.result.value !== false) break
      if (Date.now() > until) throw new Error('the page opened but its timeline is still empty after 12 s')
    }
    await b.send('Runtime.evaluate', { expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }, s)
  }
  await settle()
  if (o.eval) { tab.dirty = true; await b.send('Runtime.evaluate', { expression: o.eval, awaitPromise: true }, s); tab.lastNet = Date.now(); await settle() }
  if (o.wait) {
    for (const until = Date.now() + 8000; ; await sleep(50)) {
      const r = await b.send('Runtime.evaluate', { expression: `!!document.querySelector(${JSON.stringify(o.wait)})`, returnByValue: true }, s)
      if (r.exceptionDetails) throw Object.assign(new Error(`--wait ${o.wait}: not a valid selector`), { final: true })
      if (r.result.value) break
      if (Date.now() > until) throw Object.assign(new Error(`--wait ${o.wait}: nothing on the page matched it in 8 s`), { final: true })
    }
    await settle()
  }
  let expect = '', code = 0, result
  if (o.js) {  // a probe: may change the page, so the tab is not reused after it
    tab.dirty = true
    const r = await b.send('Runtime.evaluate', { expression: o.js, userGesture: true, awaitPromise: true, returnByValue: true }, s)
    result = r.exceptionDetails ? { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text } : r.result.value
    if (r.exceptionDetails) code = 3
  }
  if (o.expect) {
    const r = await b.send('Runtime.evaluate', { expression: o.expect, awaitPromise: true, returnByValue: true }, s)
    const v = r.exceptionDetails ? undefined : r.result.value
    expect = ` expect=${JSON.stringify(v)}`
    if (!v) code = 3
  }
  if (!o.out.endsWith('/-')) {  // out '-': no picture (a probe only)
    const shot = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!o.full }, s)
    writeFileSync(o.out, Buffer.from(shot.data, 'base64'))
  }
  return { expect, code, result, errors: [...tab.errors] }
}

function line(o, r, ms) {
  return `${o.out} ${o.size} in ${(ms / 1000).toFixed(1)}s${r.expect}${r.errors.length ? `, ${r.errors.length} page error(s)` : ''}`
}

// --daemon: serve shots on SOCK, one request per connection (a JSON line in, a JSON line out).
async function daemon() {
  const b = await browser('daemon')
  const tabs = new Map(), queues = new Map()
  let last = Date.now(), active = 0, quitting = false
  const idleMs = Number(process.env.SHOT_IDLE_MS || 3 * 60 * 1000)
  const quit = async () => {
    if (quitting) return
    quitting = true
    try { unlinkSync(SOCK) } catch {}  // first: a request from now on starts a new daemon
    await b.own.close(); process.exit(0)
  }
  // Pages of other programs in this browser (tabs.mjs, lib.mjs): they go when their connection does, so one there is in use.
  const others = async () => { try { return (await b.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url !== 'about:blank' && ![...tabs.values()].some(x => x.targetId === t.targetId)).length } catch { return 0 } }
  setInterval(async () => {
    const idle = Date.now() - last
    if (active || quitting || idle < Math.min(2000, idleMs)) return
    if (code(ME) !== HASH || idle > 5 * idleMs) return quit()
    if ((idle > idleMs || b.own.waiting()) && !await others() && !active) quit()
  }, Math.min(2000, idleMs))
  const stopped = []  // the shots under way: told why when the browser is stopped
  b.own.onStop = async (why) => { quitting = true; try { unlinkSync(SOCK) } catch {} for (const f of stopped) f(why); await sleep(100); await b.own.close(); process.exit(1) }
  b.ws.onclose = () => b.own.stopped || quit()
  const drop = (tab) => { for (const [k, t] of tabs) if (t === tab) tabs.delete(k); return closeTab(b, tab) }
  // A kept page goes on following the live session, which costs its server work: at most 6 stay
  // open, each for 2 minutes after its last use.
  const tidy = () => {
    const free = [...tabs.values()].filter(t => !t.busy).sort((x, y) => y.used - x.used)
    free.forEach((t, k) => { if (k >= 6 || Date.now() - t.used > 120000) drop(t) })
  }
  setInterval(tidy, 15000)
  // One try at a shot. `at` is the try: when it ran out of time (at.dead) its tab is closed, and
  // it must not touch the tabs of the next try any more.
  const run = async (o, at) => {
    const [W, H] = o.size.split('x').map(Number), key = `${o.size} ${o.url}`
    const open = async () => {
      const tab = await openTab(b, W, H)
      if (at.dead) { closeTab(b, tab); throw new Error('given up') }
      at.tab = tab; tab.busy = true; tabs.set(key, tab); await navigate(b, tab, o.url)
      return tab
    }
    let tab = tabs.get(key)
    if (tab && o.eval) { drop(tab); tab = null }
    if (!tab) tab = await open()
    else {
      at.tab = tab; tab.busy = true
      const [sv, pv] = await Promise.all([serverVersion(o.url),
        b.send('Runtime.evaluate', { expression: 'String(window.codeVersion || "")', returnByValue: true }, tab.s).then(r => r.result.value).catch(() => '')])
      let fresh = !sv || sv.hello !== pv
      if (!fresh && sv.css) {  // a new stylesheet is swapped in place by the page: wait until it applies
        const ok = `window.cssVersion === ${JSON.stringify(sv.css)} && window.cssReady !== false`
        const until = Date.now() + 1500
        for (;;) {
          const r = await b.send('Runtime.evaluate', { expression: ok, returnByValue: true }, tab.s).catch(() => null)
          if (r?.result?.value) break
          if (Date.now() > until) { fresh = true; break }
          await sleep(30)
        }
      }
      if (at.dead) throw new Error('given up')
      if (fresh) { drop(tab); tab = await open() }  // new code, or no way to tell: a fresh tab, as a first shot (navigating a page that is reloading itself can hang)
    }
    const res = await take(b, tab, o)
    tab.busy = false; tab.used = Date.now()
    if (tab.dirty) drop(tab)  // an --eval or a probe may have changed the page: never reused
    return res
  }
  const pending = (tab) => !tab ? ' (no tab yet)'  // what a stuck tab was waiting for
    : ` (loaded=${tab.loaded}, waiting for: ${[...tab.inflight.values()].map(q => `${q.url.replace(/^\w+:\/\/[^/]*/, '').slice(0, 60)} since ${((Date.now() - q.at) / 1000).toFixed(1)}s`).join(', ') || 'no request'})`
  const attempt = async (o, ms) => {
    const at = {}
    let timer
    const late = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`attempt timed out after ${ms / 1000}s${pending(at.tab)}`)), ms) })
    try { return await Promise.race([run(o, at), late]) } catch (e) { at.dead = true; if (at.tab) drop(at.tab); throw e } finally { clearTimeout(timer) }
  }
  // At most 4 shots at once: more only slow each other and the page server down.
  let free = 4
  const turn = []
  const enter = () => free > 0 ? (free--, Promise.resolve()) : new Promise(r => turn.push(r))
  const leave = () => { const next = turn.shift(); if (next) next(); else free++ }
  // A tab whose DevTools session went away (the page swapped its renderer on a reload, say) or
  // that got stuck is dropped, and the shot is taken once more in a fresh tab in the time left.
  const shoot = async (o, until) => {
    await enter()
    try {
      const left = until - Date.now()
      if (left < 500) throw new Error('no turn in time: too many shots at once')
      try { return await attempt(o, o.js || o.wait ? left : Math.min(10000, Math.max(3000, left / 2))) } catch (e) {
        if (e.final || until - Date.now() < 1000) throw e  // final: a second try would say the same
        return await attempt(o, until - Date.now())
      }
    } finally { leave() }
  }
  try { unlinkSync(SOCK) } catch {}
  createServer((c) => {
    let buf = ''
    c.on('data', async (d) => {
      buf += d; if (!buf.includes('\n')) return
      last = Date.now(); active++
      const o = JSON.parse(buf), t = Date.now(), key = `${o.size} ${o.url}`
      const prev = queues.get(key) || Promise.resolve()
      const until = t + Math.max(1, Number(o.timeout || 30) - 1) * 1000
      const p = prev.then(() => shoot(o, until)).then(r => ({ ok: true, ...r, line: line(o, r, Date.now() - t) }), e => ({ ok: false, error: String(e.message || e) }))
      queues.set(key, p.catch(() => {}))
      const answer = await Promise.race([p, new Promise(r => stopped.push(why => r({ ok: false, error: `the test browser was stopped: ${why}` })))])
      last = Date.now(); active--
      c.end(JSON.stringify(answer) + '\n')
    })
    c.on('error', () => {})
  }).listen(SOCK)
}

async function viaDaemon(o) {
  const ask = () => new Promise((res, rej) => {
    const c = connect(SOCK); let buf = ''
    c.on('connect', () => c.write(JSON.stringify(o) + '\n'))
    c.on('data', d => { buf += d })
    c.on('end', () => { try { res(JSON.parse(buf)) } catch { rej(new Error('bad answer')) } })
    c.on('error', rej)
  })
  try { return await ask() } catch (e) { const why = e.message === 'bad answer' && stoppedWhy(t0); if (why) throw new Error(`the test browser was stopped: ${why}`) }
  await inLine({ ok: h => h.kind === 'daemon' && h.port === +opt.port })
  let main = ''  // the main checkout's copy, when it is the same file: that one outlives this worktree
  try { main = join(dirname(execFileSync('git', ['-C', dirname(ME), 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()), 'tools/shot.mjs') } catch {}
  spawn(process.execPath, [main && code(main) === HASH ? main : ME, '--daemon', '--port', String(opt.port)], { detached: true, stdio: 'ignore', cwd: '/' }).unref()
  for (let i = 0; i < 400 && !stoppedWhy(t0); i++) { await sleep(50); if (existsSync(SOCK)) { try { return await ask() } catch (e) { if (e.message === 'bad answer') break } } }
  throw new Error(stoppedWhy(t0) || 'the shot daemon did not start')
}

if (opt.daemon) { await daemon() } else {
  if (pos.length < 2) { console.error('usage: node tools/shot.mjs <url> <out.png> [--size WxH] [--wait CSS] [--eval JS] [--expect JS] [--quiet ms] [--timeout s] [--scheme dark] [--full] [--keep]'); process.exit(2) }
  const [url, outArg] = pos
  const o = { url, out: outArg.startsWith('/') ? outArg : `${process.cwd()}/${outArg}`, size: opt.size, wait: opt.wait, eval: opt.eval, expect: opt.expect, js: opt.js ? readFileSync(opt.js, 'utf8') : undefined, quiet: opt.quiet, full: !!opt.full, timeout: opt.timeout, scheme: opt.scheme }
  // The time runs once the browser is ours: standing in line is not the page's fault.
  await inLine({ ok: h => h.kind === 'daemon' && h.port === +opt.port }).catch(e => die(e.message))
  setTimeout(() => die(`gave up after ${opt.timeout}s`), opt.timeout * 1000).unref()
  let r
  if (opt.keep) {
    const a = await viaDaemon(o).catch(e => die(e.message))
    if (!a.ok) die(a.error)
    r = a
    for (const e of r.errors) console.error('page error: ' + e)
    console.log(`${a.line.replace(/ in [0-9.]+s/, ` in ${((Date.now() - t0) / 1000).toFixed(1)}s`)}`)
    if (opt.js) console.log(JSON.stringify(a.result ?? null))
  } else {
    const [W, H] = o.size.split('x').map(Number)
    const b = await browser('once').catch(e => die(e.message))
    const tab = await openTab(b, W, H)
    await navigate(b, tab, url)
    r = await take(b, tab, o).catch(async e => { await closeTab(b, tab); await b.own?.close(); die(e.message) })
    await closeTab(b, tab)
    b.ws.close(); await b.own?.close()
    for (const e of r.errors) console.error('page error: ' + e)
    console.log(line(o, r, Date.now() - t0))
    if (opt.js) console.log(JSON.stringify(r.result ?? null))
  }
  process.exit(r.code || 0)
}
