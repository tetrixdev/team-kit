#!/usr/bin/env node
// How long the org chart page takes to open: node tools/loadtime.mjs <url> [<url> ...] [--runs 15] [--cached] [--json]
// Opens each url in turn (one after the other, alternating, so a busy machine hits them alike) in the
// headless browser tools/shot.mjs uses, and prints medians in ms from the start of the navigation:
//   paint      the first thing drawn (the header and the empty columns)
//   timeline   the first frame with the timeline and the chat drawn (#tlkick filled, then two frames)
//   settled    the last request of the opening done (live connection left out)
// A new context per run: no cache and no kept connection, as after a restart. --cached: the same context, so fonts
// and whatever the server lets the browser keep are there (somebody who opens it again).
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const argv = process.argv.slice(2), urls = argv.filter((a, i) => /^https?:/.test(a)), has = (k) => argv.includes(k)
const runs = Number(argv[argv.indexOf('--runs') + 1]) && has('--runs') ? Number(argv[argv.indexOf('--runs') + 1]) : 15
const info = async () => { try { return await (await fetch('http://127.0.0.1:9333/json/version', { signal: AbortSignal.timeout(500) })).json() } catch { return null } }
let v = await info()
if (!v) { spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'shot.mjs'), 'about:blank', '-', '--js', '/dev/null', '--keep', '--timeout', '8'], { stdio: 'ignore', timeout: 12000 }); v = await info() }
if (!v) { console.error('no browser on port 9333; take one picture with tools/shot.mjs --keep first'); process.exit(1) }
const ws = new WebSocket(v.webSocketDebuggerUrl), waiting = new Map(); let id = 0
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket')) })
ws.onmessage = (m) => { const d = JSON.parse(m.data), w = waiting.get(d.id); if (w) { waiting.delete(d.id); d.error ? w[1](new Error(d.error.message)) : w[0](d.result) } }
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const n = ++id; waiting.set(n, [res, rej]); ws.send(JSON.stringify({ id: n, method, params, sessionId })) })
// Runs in the page before its own code: notes when the timeline is there.
const WATCH = `(() => { window.__errs = []; for (const n of ['error', 'unhandledrejection']) addEventListener(n, e => window.__errs.push(String(e.reason?.stack || e.error?.stack || e.message || 'a file did not load')), true); const look = () => { const k = document.querySelector('#tlkick'); if (k && k.textContent.trim()) (performance.mark('timeline laid out'), requestAnimationFrame)(() => requestAnimationFrame(() => { window.__drawn = performance.now() })); else requestAnimationFrame(look) }; requestAnimationFrame(look) })()`
const READ = `new Promise(done => { const t0 = performance.now(); (function wait() {
  const rs = performance.getEntriesByType('resource').filter(r => !r.name.includes('/api/events')), last = Math.max(0, ...rs.map(r => r.responseEnd));
  if (window.__drawn && performance.now() - last > 300 || performance.now() - t0 > 9000) { const n = performance.getEntriesByType('navigation')[0], p = performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint');
    done({ errors: window.__errs, html: n.responseEnd, paint: p ? p.startTime : null, timeline: window.__drawn || null, settled: last, requests: rs.length + 1, kb: Math.round((n.encodedBodySize + rs.reduce((s, r) => s + r.encodedBodySize, 0)) / 1000), all: [...performance.getEntriesByType('mark').map(m => ['(' + m.name + ')', Math.round(m.startTime), Math.round(m.startTime)]), ...performance.getEntriesByType('longtask').map(m => ['(long task)', Math.round(m.startTime), Math.round(m.startTime + m.duration)])].concat(rs.map(r => [r.name.replace(/^https?:..[^/]*/, '').slice(0, 60), Math.round(r.startTime), Math.round(r.responseEnd)])).sort((a, b) => a[1] - b[1]) }) }
  else setTimeout(wait, 50) })() })`
async function open(url, keep) {
  const ctx = keep || (await send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId: ctx })
  const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true })
  await send('Page.enable', {}, s)
  await send('Emulation.setDeviceMetricsOverride', { width: 1270, height: 1100, deviceScaleFactor: 1, mobile: false }, s)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH }, s)
  await send('Page.navigate', { url }, s)
  for (let i = 0; i < 100; i++) { const r = await send('Runtime.evaluate', { expression: 'location.href !== "about:blank"', returnByValue: true }, s).catch(() => null); if (r?.result?.value) break }
  const r = await send('Runtime.evaluate', { expression: READ, awaitPromise: true, returnByValue: true }, s)
  await send('Target.closeTarget', { targetId })
  if (!keep) await send('Target.disposeBrowserContext', { browserContextId: ctx })
  return r.result.value
}
const got = urls.map(() => []), keep = has('--cached') ? await Promise.all(urls.map(async () => (await send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId)) : []
if (keep.length) for (let i = 0; i < urls.length; i++) for (let k = 0; k < 3; k++) await open(urls[i], keep[i])
for (let r = 0; r < runs; r++) for (let i = 0; i < urls.length; i++) got[i].push(await open(urls[i], keep[i]).catch(() => open(urls[i], keep[i])))  // once more: a page whose code just changed reloads itself
const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], f = (a) => { a = a.filter(x => x !== null); return a.length ? `${mid(a).toFixed(0)} (${Math.min(...a).toFixed(0)}-${Math.max(...a).toFixed(0)})` : 'never' }
urls.forEach((u, i) => {
  const g = got[i]
  if (has('--json')) return console.log(JSON.stringify(g))
  console.log(`${u.replace(/\?.*/, '')}  ${runs} runs: html ${f(g.map(x => x.html))}  paint ${f(g.map(x => x.paint))}  timeline ${f(g.map(x => x.timeline))}  settled ${f(g.map(x => x.settled))}  ${g[0].requests} requests, ${g[0].kb} KB`)
  for (const e of new Set(g.flatMap(x => x.errors))) console.log('   page error: ' + e)
  if (has('--list')) for (const x of g[g.length - 1].all) console.log(`   ${String(x[1]).padStart(5)} - ${String(x[2]).padStart(5)}  ${x[0]}`)
})
ws.close()
