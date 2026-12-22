#!/usr/bin/env node
// node tools/test-browser.mjs [words]: what tools/browser/open.mjs promises, with real browsers, one after another.
// It waits in line like everybody, on a port of its own (9339).
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findBrowser, holder, inLine, version } from './browser/open.mjs'

const HERE = import.meta.dirname, PORT = 9339, WIN = findBrowser().startsWith('/mnt/'), T = mkdtempSync(join(tmpdir(), 'tk-browser-test-')), want = process.argv.slice(2).join(' ')
const nap = (ms) => new Promise(r => setTimeout(r, ms))
const alive = (pid) => { if (!WIN) return existsSync(`/proc/${pid}`); return execFileSync('tasklist.exe', ['/NH', '/FI', `PID eq ${pid}`], { encoding: 'utf8', cwd: '/mnt/c' }).includes('msedge') }
const TEMP = WIN ? execFileSync('wslpath', ['-u', execFileSync('cmd.exe', ['/c', 'echo %TEMP%'], { encoding: 'utf8', cwd: '/mnt/c' }).trim()], { encoding: 'utf8' }).trim() : tmpdir()
const profiles = () => readdirSync(TEMP).filter(f => /^team-kit-browser-\d+$/.test(f))
const until = async (f, s, what) => { for (const end = Date.now() + s * 1000; ; await nap(100)) { if (await f()) return; if (Date.now() > end) throw Error(`after ${s} s still not: ${what}`) } }
const gone = async (pid, s = 6) => { await until(async () => !alive(pid) && !profiles().length && !await version(PORT), s, `browser ${pid} gone, profile folder too (${profiles()})`) }
const need = (ok, what) => { if (!ok) throw Error(what) }
// An owner in a process of its own: opens a browser, says its process number, and waits.
const own = join(T, 'own.mjs'); writeFileSync(own, `import { openBrowser } from ${JSON.stringify(join(HERE, 'browser/open.mjs'))}
const b = await openBrowser({ port: +process.env.TK_TEST_PORT || ${PORT}, who: process.argv[2] || 'the test', onStop: (w) => { console.log('STOP ' + w); process.exitCode = 9 } }).catch(e => { console.log('NO ' + e.message); process.exit(4) })
console.log('PID ' + b.pid); process.stdin.on('data', async () => { await b.close(); console.log('CLOSED'); process.exit() }); setTimeout(() => {}, 1e6)`)
const started = []
function start(cmd, args, env = {}) {
  const p = spawn(cmd, args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } }); p.text = ''; started.push(p)
  for (const s of [p.stdout, p.stderr]) s.on('data', d => { p.text += d })
  p.end = new Promise(r => p.on('close', c => { p.code = c; r() })); p.has = (re, s = 15) => until(() => re.test(p.text), s, `${re} in: ${p.text.slice(-300)}`).then(() => re.exec(p.text)); return p
}
const owner = (env, who) => start(process.execPath, [own, who || ''], env)
const shot = (args, env) => start(process.execPath, [join(HERE, 'shot.mjs'), ...args, '--port', String(PORT)], env)
const pidOf = async () => +(await (async () => { const h = await holder(); h?.leave(); return h })())?.pid

const fails = []; let n = 0
const test = async (name, f) => { if (!name.includes(want)) return; const t = Date.now(); n++; let bad = ''; try { await inLine(); await f() } catch (e) { bad = e.message; fails.push(name) } finally { for (const p of started.splice(0)) p.kill('SIGKILL') } console.log(bad ? 'FAIL' : 'ok  ', name, `${((Date.now() - t) / 1000).toFixed(1)}s`, bad) }

await test('close: browser, profile folder and place are gone', async () => { const p = owner(), pid = +(await p.has(/PID (\d+)/))[1]; need(alive(pid) && profiles().length === 1, 'it runs'); p.stdin.write('x'); await p.has(/CLOSED/); need(!await holder(), 'the place is free'); await gone(pid, 1) })
await test('owner killed with -9', async () => { const p = owner(), pid = +(await p.has(/PID (\d+)/))[1]; p.kill('SIGKILL'); await gone(pid) })
await test('its whole process group killed with -9', async () => { const p = owner(), pid = +(await p.has(/PID (\d+)/))[1]; process.kill(-p.pid, 'SIGKILL'); await gone(pid) })
await test('one at a time: the second waits, says for whom, and gets it', async () => { const a = owner({}, 'first one'), pa = +(await a.has(/PID (\d+)/))[1], b = owner({}, 'second one'); await b.has(/waiting in line.*first one/); await nap(1500); need(!/PID/.test(b.text), 'it waited'); a.kill('SIGKILL'); const pb = +(await b.has(/PID (\d+)/))[1]; need(!alive(pa), 'never two'); b.stdin.write('x'); await b.end; await gone(pb) })
await test('too little memory left: not started', async () => { const p = owner({ TK_BROWSER_FREE_MB: '99999999' }); await p.has(/NO memory: .* only \d+ MB/); await p.end; need(!profiles().length && !await holder(), 'nothing left') })
const EAT = join(T, 'eat.js'); writeFileSync(EAT, `(async()=>{window.k=[];for(;;){k.push(new Uint8Array(3e7).fill(7));await new Promise(r=>setTimeout(r,60))}})()`)
writeFileSync(join(T, 'never.js'), 'new Promise(()=>{})')
for (const keep of [[], ['--keep']]) await test(`above the memory limit: the shot fails with the reason ${keep}`, async () => { const p = shot(['data:text/html,x', '-', '--js', EAT, ...keep], { TK_BROWSER_MB: '700' }); await p.end; need(p.code === 1 && /memory: the browser used \d+ MB, the limit is 700 MB/.test(p.text), `exit ${p.code}: ${p.text}`); await until(async () => !await holder(), 6, 'place free'); await gone(0) })
await test('too many pages', async () => { const p = owner({ TK_BROWSER_PAGES: '3' }), pid = +(await p.has(/PID (\d+)/))[1]; for (let i = 0; i < 4; i++) await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' }).catch(() => {}); await p.has(/STOP pages: [45] are open in one test browser, the limit is 3/); p.kill('SIGKILL'); await gone(pid) })
await test('a shot that runs out of time closes its browser', async () => { const p = shot(['data:text/html,x', '-', '--js', join(T, 'never.js'), '--timeout', '3']); await p.end; need(p.code === 1 && /gave up/.test(p.text), p.text); await gone(0) })
await test('the daemon closes its browser when idle', async () => { const p = shot(['data:text/html,x', '-', '--keep'], { SHOT_IDLE_MS: '1500' }); await p.end; need(p.code === 0, p.text); need(await version(PORT), 'it stays a while'); await gone(0, 8) })
await test('the daemon killed with -9', async () => { const p = shot(['data:text/html,x', '-', '--keep']); await p.end; need(p.code === 0, p.text); process.kill(await pidOf(), 'SIGKILL'); await gone(0) })
await test('an idle daemon makes way for another port', async () => { const p = shot(['data:text/html,x', '-', '--keep']); await p.end; const q = start(process.execPath, [join(HERE, 'shot.mjs'), 'data:text/html,y', '-', '--port', '9340']); await q.end; need(q.code === 0 && /waiting in line/.test(q.text), `exit ${q.code}: ${q.text}`); await gone(0) })
await test('a browser from elsewhere on the port: refused', async () => {  // on another port: under WSL the port stays taken for a while
  const s = createServer((q, r) => r.end('{"Browser":"x"}')).listen(9341, '127.0.0.1'); try { await owner({ TK_TEST_PORT: '9341' }).has(/NO port .* not started through/) } finally { s.close(); s.closeAllConnections() } })
rmSync(T, { recursive: true, force: true })
console.log(`${n - fails.length} of ${n} hold`); process.exit(fails.length ? 1 : 0)
