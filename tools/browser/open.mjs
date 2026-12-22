// The one way to start a test browser. import { openBrowser } from this file, or (easier) use tools/shot.mjs --keep and tabs.mjs.
//   const b = await openBrowser({ port: 9333, onStop: why => ... });  b.port;  await b.close()
//   node tools/browser/open.mjs      who has the browser now
// Why: in December 2026 test browsers grew to about 13 GB each and left Windows with 0.7 GB, and browsers of killed tests stayed open for a day.
// - One at a time on this computer: the place is a listening port (9332), which the system frees however its owner ends. Others
//   wait in line, first come first served, and say for whom.
// - Never above 2 GB together (LIMIT.mb) or 20 pages: it is stopped, and `onStop` gets the reason. It isn't started when the computer has less than
//   8 GB left to give out.
// - It can't outlive its owner: a guard process (guard.ps1 on Windows, `--guard` here elsewhere) holds it and ends it, and removes its
//   profile folder, when its standard input closes: at close(), at an exit, a crash and a kill -9 alike.
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { createInterface } from 'node:readline'
import { tmpdir, totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'node:path'

// Tests of this file may make the limits stricter, never looser.
export const LIMIT = { mb: Math.min(2048, +process.env.TK_BROWSER_MB || 2048), free: Math.max(8192, +process.env.TK_BROWSER_FREE_MB || 0), pages: Math.min(20, +process.env.TK_BROWSER_PAGES || 20) }
const PLACE = 9332, NAME = 'team-kit-browser-', ME = fileURLToPath(import.meta.url), LAST = join(tmpdir(), 'team-kit-browser-last.json')
const nap = (ms) => new Promise(r => setTimeout(r, ms))

export function findBrowser() {
  if (process.env.SHOT_BROWSER) return process.env.SHOT_BROWSER
  for (const n of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge']) {
    try { return execFileSync('which', [n], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch {}
  }
  const at = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
  if (!at) throw new Error('no Chrome, Chromium or Edge found; set SHOT_BROWSER')
  return at
}
export async function version(port = 9333, ms = 1000) {
  try { return await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(ms) })).json() } catch { return null }
}
// Why the last browser was stopped or did not start, when that was after `since`: for a test whose connection to it just closed.
export function stoppedWhy(since) { try { const l = JSON.parse(readFileSync(LAST, 'utf8')); return l.at >= since ? l.why : '' } catch { return '' } }

// Who has the place: {pid, port, kind, who, since}, or null. `left` is a promise for the moment it leaves: resolves to our number in the line then.
export function holder() {
  return new Promise((done) => {
    const c = connect(PLACE, '127.0.0.1'); let buf = '', me = null, out, n = 0
    const left = new Promise(r => { out = r })
    let up = false; c.on('connect', () => { up = true })
    setTimeout(() => { if (!up) { c.destroy(); done(null) } }, 400)  // WSL: a port nobody listens on may never answer
    c.setTimeout(2000, () => { if (up && !me) { c.destroy(); done({ who: `something else on port ${PLACE}`, port: 0, left: Promise.resolve(0), leave() {} }) } })
    c.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) try { const m = JSON.parse(l); if (m.go !== undefined) n = m.go; else if (!me) { me = m; done({ ...m, left, leave: () => c.destroy() }) } } catch {} })
    c.on('error', () => {}); c.on('close', () => { done(null); out(n) })
  })
}
const told = (h) => `${h.who}${h.port ? `, port ${h.port}` : ''}${h.since ? `, for ${Math.round((Date.now() - h.since) / 1000)} s` : ''}`

// Waits until the place is free or `ok(holder)` says that one will do (returned then).
export async function inLine({ wait = 600, ok = () => false, say = (m) => console.error(m) } = {}) {
  const until = Date.now() + wait * 1000; let said = ''
  for (;;) {
    const h = await holder()
    if (!h || ok(h)) { h?.leave(); return h }
    if (said !== h.who + h.since) { said = h.who + h.since; say(`waiting in line: one test browser at a time on this computer, and one is open (${told(h)})`) }
    let timer; const n = await Promise.race([h.left, new Promise(r => { timer = setTimeout(r, Math.max(0, until - Date.now()), -1) })]); clearTimeout(timer); h.leave()
    if (Date.now() >= until) throw new Error(`no test browser: after ${wait} s in line it is still taken (${told(h)})`)
    if (n > 0) await nap(n * 300)  // those before us in the line go first
  }
}

const note = (why) => { try { writeFileSync(LAST, JSON.stringify({ at: Date.now(), why })) } catch {} }
async function takePlace(me, opt) {
  for (;;) {
    await inLine(opt)
    const waiting = new Set()
    const s = createServer((c) => { waiting.add(c); c.on('close', () => waiting.delete(c)); c.on('error', () => {}); c.write(JSON.stringify(me) + '\n') })
    if (await new Promise(r => { s.once('error', () => r(false)); s.listen({ port: PLACE, host: '127.0.0.1', exclusive: true }, () => r(true)) }))
      return { waiting: () => waiting.size, free: () => new Promise(r => { s.close(r); [...waiting].forEach((c, i) => c.end(JSON.stringify({ go: i }) + '\n')); setTimeout(r, 500) }) }
    await nap(100)
  }
}

export async function openBrowser({ port = 9333, kind = 'once', who = '', wait, onStop = () => {}, say } = {}) {
  const exe = findBrowser(), win = exe.startsWith('/mnt/')
  const place = await takePlace({ pid: process.pid, port, kind, who: who || `${basename(process.argv[1] || 'node')} in ${process.env.PWD || process.cwd()}`, since: Date.now() }, { wait, say })
  let there; for (let i = 0; i < 15 && (there = await version(port, 400)); i++) await nap(200)  // the one before may still be on its way out
  if (there) { await place.free(); const why = `port ${port} is answered by a browser that was not started through tools/browser/open.mjs; close that one first`; note(why); throw new Error(why) }
  const cmd = win ? ['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',  // in full: a test's PATH may have the stand-in of tools/fake
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', execFileSync('wslpath', ['-w', join(dirname(ME), 'guard.ps1')], { encoding: 'utf8' }).trim(),
    '-Exe', execFileSync('wslpath', ['-w', exe], { encoding: 'utf8' }).trim(), '-Name', NAME, '-Port', port, '-MaxMB', LIMIT.mb, '-FreeMB', LIMIT.free]
    : [process.execPath, ME, '--guard', exe, port, LIMIT.mb, LIMIT.free]
  // detached: a signal to our whole group must not end the guard before it has cleaned up
  const g = spawn(cmd[0], cmd.slice(1).map(String), { detached: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: win ? '/mnt/c' : '/' })
  const b = { port, mb: 0, peak: 0, free: 0, each: {}, pid: 0, stopped: '', waiting: place.waiting }
  let err = '', closing = false
  const stop = (why) => { if (b.stopped || closing) return; b.stopped = why; note(why); g.stdin.end(); onStop(why) }
  g.stdin.on('error', () => {}); g.stderr.on('data', d => { err = (err + d).slice(-600) }); g.on('error', e => stop(`the guard did not start: ${e.message}`))
  const gone = new Promise(r => g.on('close', r)).then(() => { clearInterval(count); stop(`the browser's guard ended${err ? `: ${err.trim()}` : ''}`); return place.free() })
  createInterface({ input: g.stdout }).on('line', (l) => { let d; try { d = JSON.parse(l) } catch { return }; if (d.pid) b.pid = d.pid; if (d.free) b.free = d.free; if (d.mb) { b.mb = d.mb; b.each = d.each; b.peak = Math.max(b.peak, d.mb) } if (d.stop) stop(d.stop) })
  const count = setInterval(async () => {
    try {
      const n = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(900) })).json()).filter(t => t.type === 'page').length
      if (n > LIMIT.pages) stop(`pages: ${n} are open in one test browser, the limit is ${LIMIT.pages}; close a page when its test is done`)
    } catch {}
  }, 1000)
  b.close = async () => { closing = true; g.stdin.end(); await Promise.race([gone, nap(10000)]) }
  const from = Date.now()
  for (let i = 0; i < 200 && Date.now() - from < 15000 && !b.stopped; i++) { if (b.pid && (b.info = await version(port, 400))) return b; await nap(50) }
  const why = b.stopped || `the browser did not open port ${port}`; note(why)
  await b.close(); throw new Error(why)
}

// A DevTools connection to the warm browser of shot.mjs --keep, which is started when it isn't there. `gone(why)`: it was stopped meanwhile.
export async function warm({ port = 9333, gone = (why) => { console.error(why); process.exit(1) } } = {}) {
  const ours = (h) => h.kind === 'daemon' && h.port === port
  if (!await inLine({ ok: ours })) execFileSync(process.execPath, [join(dirname(ME), '../shot.mjs'), 'about:blank', '-', '--keep', '--port', String(port)], { stdio: ['ignore', 'ignore', 'inherit'], timeout: 40000 })
  const ws = new WebSocket((await version(port)).webSocketDebuggerUrl), close = ws.close.bind(ws); let bye = false
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = () => no(new Error('no connection to the test browser')) })
  const from = Date.now(); ws.close = () => { bye = true; close() }
  ws.addEventListener('close', () => { if (!bye) gone(`the test browser was stopped: ${stoppedWhy(from) || 'it ended'}`) })
  return ws
}

// ---- The guard on Linux and macOS: the same promises as guard.ps1 ----
async function guard(exe, port, max, need) {
  const say = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n') } catch {} }
  process.stdout.on('error', () => {}); process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); process.on('SIGHUP', () => {})
  const clean = () => { for (const d of readdirSync(tmpdir())) if (d.startsWith(NAME) && /\d$/.test(d)) try { rmSync(join(tmpdir(), d), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {} }
  const free = () => { try { const m = readFileSync('/proc/meminfo', 'utf8'), k = (n) => +(new RegExp(`^${n}: *(\\d+)`, 'm').exec(m)?.[1] || 0) >> 10; return k('MemAvailable') + k('SwapFree') } catch { return Infinity } }  // macOS doesn't say it
  const f = free(), want = need > 8192 ? need : Math.min(need, totalmem() / 2 ** 22)  // a small computer: a quarter of its memory
  if (f !== Infinity) say({ free: f })
  if (f < want) { say({ stop: `memory: this computer has only ${f} MB left, a test browser starts from ${Math.round(want)} MB` }); return }
  clean(); const prof = join(tmpdir(), NAME + process.pid); mkdirSync(prof)
  const p = spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { detached: true, stdio: 'ignore' })
  let over = ''; p.on('error', e => { over = `the browser did not start: ${e.message}` }); p.on('exit', () => { over ||= 'the browser ended by itself' })
  if (p.pid) say({ pid: p.pid })
  let gone = false; process.stdin.resume(); process.stdin.on('end', () => { gone = true }); process.stdin.on('error', () => { gone = true })
  const all = () => {  // the browser's processes with their memory: its group and everything below it
    const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,pgid=,rss='], { encoding: 'utf8' }).trim().split('\n').map(l => l.trim().split(/\s+/).map(Number)), mine = new Map()
    for (let more = true; more;) { more = false; for (const [pid, pp, pg, rss] of rows) if (!mine.has(pid) && (pid === p.pid || pg === p.pid || mine.has(pp))) { mine.set(pid, rss >> 10); more = true } }
    for (const pid of mine.keys()) try { mine.set(pid, +/^Pss: *(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1] >> 10) } catch {}  // memory shared between them counts once
    return mine
  }
  for (let k = 1; !gone && !over; k++) {
    await nap(200); const each = all(), mb = [...each.values()].reduce((a, b) => a + b, 0)
    if (mb > max) over = `memory: the browser used ${mb} MB, the limit is ${max} MB`
    if (over || k % 5 === 0) say({ mb, free: free() === Infinity ? 0 : free(), each: Object.fromEntries(each) })
  }
  if (over) say({ stop: over })
  for (let i = 0; i < 20; i++) { const ids = p.pid ? [...all().keys()] : []; if (!ids.length) break; for (const id of ids) try { process.kill(id, 'SIGKILL') } catch {} await nap(50) }
  clean(); say({ closed: true })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === '--guard') { const [exe, port, max, need] = process.argv.slice(3); await guard(exe, +port, +max, +need); process.exit(0) }
  const h = await holder(); console.log(h ? `a test browser is open: ${told(h)}, process ${h.pid}` : 'no test browser is open'); process.exit(0)
}
