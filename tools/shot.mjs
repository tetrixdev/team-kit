#!/usr/bin/env node
// Fast page screenshot over the DevTools protocol, waiting until the page is really drawn.
// node tools/shot.mjs <url> <out.png> [--size 1270x1100] [--wait CSS] [--eval JS] [--expect JS] [--quiet 400] [--timeout 30] [--full] [--keep]
// --expect JS: evaluated after drawing; its value is printed, and a false/0/empty value exits 3.
//
// Why: `msedge --headless --screenshot --virtual-time-budget=N` never finishes on a page with an
// open EventSource (the org chart's /api/events), so it runs until `timeout` kills the WSL side
// and leaves Edge running on Windows, holding its profile. Plain `--screenshot` returns in ~1 s
// but before the page has fetched its data (blank chart). This waits for: load, then no requests
// in flight (EventSource ignored) for --quiet ms, then --wait selector if given; then captures.
// Works with Linux/macOS Chrome or Chromium, and with Windows Edge/Chrome from WSL.
// --keep leaves the browser running on port 9333 so the next shot skips the ~1 s start.
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const opt = { size: '1270x1100', quiet: 400, timeout: 30, port: 9333 }
const pos = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--full' || a === '--keep') opt[a.slice(2)] = true
  else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i]
  else pos.push(a)
}
if (pos.length < 2) { console.error('usage: node tools/shot.mjs <url> <out.png> [--size WxH] [--wait CSS] [--eval JS] [--expect JS] [--quiet ms] [--timeout s] [--full] [--keep]'); process.exit(2) }
const [url, out] = pos
const [W, H] = opt.size.split('x').map(Number)
const t0 = Date.now()
const die = (m) => { console.error('shot: ' + m); process.exit(1) }
setTimeout(() => die(`gave up after ${opt.timeout}s`), opt.timeout * 1000).unref()

const wsl = existsSync('/proc/sys/fs/binfmt_misc/WSLInterop') || /microsoft/i.test(process.env.WSL_DISTRO_NAME ? 'microsoft' : '')
function findBrowser() {
  if (process.env.SHOT_BROWSER) return process.env.SHOT_BROWSER
  for (const n of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge']) {
    try { return execFileSync('which', [n], { encoding: 'utf8' }).trim() } catch {}
  }
  const paths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
  ]
  return paths.find(existsSync) || die('no Chrome, Chromium or Edge found; set SHOT_BROWSER')
}

async function version() {
  try { return await (await fetch(`http://127.0.0.1:${opt.port}/json/version`, { signal: AbortSignal.timeout(500) })).json() } catch { return null }
}

let started = false
let info = await version()
if (!info) {
  const exe = findBrowser()
  const win = exe.startsWith('/mnt/')
  const prof = win ? `C:\\Windows\\Temp\\team-kit-shot-${opt.port}` : `${process.env.TMPDIR || '/tmp'}/team-kit-shot-${opt.port}`
  spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars', `--remote-debugging-port=${opt.port}`, `--user-data-dir=${prof}`, 'about:blank'],
    { detached: true, stdio: 'ignore', cwd: win ? '/mnt/c/' : undefined }).unref()
  started = true
  for (let i = 0; i < 100 && !(info = await version()); i++) await new Promise(r => setTimeout(r, 100))
  if (!info) die(`browser did not open port ${opt.port}`)
}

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
  const n = ++id; waiting.set(n, [res, rej]); ws.send(JSON.stringify({ id: n, method, params, sessionId }))
})

const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true })
const inflight = new Set()
let lastNet = Date.now(), loaded = false, errors = []
listeners.push((d) => {
  if (d.sessionId !== s) return
  const p = d.params || {}
  if (d.method === 'Network.requestWillBeSent' && p.type !== 'EventSource') { inflight.add(p.requestId); lastNet = Date.now() }
  if (d.method === 'Network.loadingFinished' || d.method === 'Network.loadingFailed') { inflight.delete(p.requestId); lastNet = Date.now() }
  if (d.method === 'Page.loadEventFired') loaded = true
  if (d.method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text)
})
await Promise.all([send('Page.enable', {}, s), send('Network.enable', {}, s), send('Runtime.enable', {}, s)])
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }, s)
await send('Page.navigate', { url }, s)

const sleep = (ms) => new Promise(r => setTimeout(r, ms))
async function settle() {
  while (!loaded || inflight.size || Date.now() - lastNet < Number(opt.quiet)) await sleep(50)
  await send('Runtime.evaluate', { expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }, s)
}
await settle()
if (opt.eval) { await send('Runtime.evaluate', { expression: opt.eval, awaitPromise: true }, s); lastNet = Date.now(); await settle() }
if (opt.wait) {
  for (;;) {
    const r = await send('Runtime.evaluate', { expression: `!!document.querySelector(${JSON.stringify(opt.wait)})`, returnByValue: true }, s)
    if (r.result.value) break
    await sleep(50)
  }
  await settle()
}
let expect = ''
if (opt.expect) {
  const r = await send('Runtime.evaluate', { expression: opt.expect, awaitPromise: true, returnByValue: true }, s)
  const v = r.exceptionDetails ? undefined : r.result.value
  expect = ` expect=${JSON.stringify(v)}`
  if (!v) process.exitCode = 3
}
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!opt.full }, s)
writeFileSync(out, Buffer.from(shot.data, 'base64'))
await send('Target.closeTarget', { targetId })
if (started && !opt.keep) { try { await send('Browser.close') } catch {} }
ws.close()
for (const e of errors) console.error('page error: ' + e)
console.log(`${out} ${W}x${H} in ${((Date.now() - t0) / 1000).toFixed(1)}s${expect}${errors.length ? `, ${errors.length} page error(s)` : ''}`)
process.exit(process.exitCode || 0)
