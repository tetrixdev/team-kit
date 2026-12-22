// node tools/test-stop.mjs [plugin dir]   The page server's life: hooks/register.ts (session.end, /team-chart stop, a
// continued session) with stand-ins for Claude Code, its store and the network, and the line orgchart.py writes in its
// log each time it starts and stops. Every server here has a home folder of its own, no graphics card and no browser.
// Exit 0 = all pass.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = process.argv[2] ?? dirname(dirname(fileURLToPath(import.meta.url)))
let bad = 0, n = 0
const is = (name, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) } }
const tick = () => new Promise(r => setTimeout(r, 5))

// ---- the hooks: servers is {port: session}, one of them another session's
const { register } = await import(pathToFileURL(root + '/hooks/register.ts'))
const store = new Map(), servers = new Map([[8765, 'other']]), quits = [], starts = []
let sid = 'A', slow = 0
function load() {  // what a new process, or a plugin reload, has: fresh code, the same store and servers
  const on = {}
  register((name, a, b) => { on[name + (b ? ':' + (a.command ?? a.tool) : '')] = b ?? a })
  return on
}
const $ = {
  plugin: { root }, ui: { log() {}, toast() {} },
  store: { get: async k => store.get(k), set: async (k, v) => { store.set(k, v) }, delete: async k => { store.delete(k) } },
  http: { fetch: async (url, o = {}) => {
    const u = new URL(url), port = Number(u.port)
    if (!servers.has(port)) { await new Promise(r => setTimeout(r, slow)); throw new Error('no answer') }  // as a closed port under WSL
    if (u.pathname === '/api/quit') { quits.push([port, JSON.parse(o.body).why]); servers.delete(port); return { ok: true, text: '{}' } }
    return { ok: true, text: JSON.stringify({ app: 'team-kit-orgchart', session: servers.get(port), token: 't' }) }
  } },
  process: { hookEnv: async () => ({ CLAUDE_CODE_SESSION_ID: sid }), spawn: async function* ({ argv }) {
    let port = Number(argv[argv.indexOf('--port') + 1]); starts.push([argv[3], port])
    await tick()
    while (servers.has(port)) port++
    servers.set(port, argv[3])
    yield { text: `Org chart: http://127.0.0.1:${port}/?id=${argv[3]}\n` }
  } },
}
let on = load()
const end = (reason, id = sid) => on['session.end']($, { reason, sessionId: id }, async e => e)
const start = async (source, id = sid) => { await on['classic.SessionStart']($, { source, session_id: id }, async e => e); for (let i = 0; i < 8; i++) await tick() }
const chart = args => on['command.run:team-chart']($, { args })
const mine = () => [...servers].filter(([, s]) => s === sid).map(([p]) => p)

await end('prompt_input_exit'); on = load(); await start('resume')
is('a session that never had the page gets no server', [mine(), starts], [[], []])
await chart(''); servers.set(8767, 'third'); is('the first free port', mine(), [8766])
on = load(); await start('resume'); is('a plugin reload leaves it running, no second one', [mine(), quits], [[8766], []])
await end('unload'); is("this plugin alone turned off ('unload') leaves it running", mine(), [8766])
await end('prompt_input_exit'); is('the end of the session stops it, with the reason', [mine(), quits.pop()], [[], [8766, 'session end: prompt_input_exit']])
on = load(); starts.length = 0
await start('startup', 'B'); await start('resume', 'B'); is('another session gets none', starts, [])
await start('resume'); is('continued: the same session on the same port', [starts, mine()], [[['A', 8766]], [8766]])
await end('other'); on = load(); await start('resume'); await end('resume'); on = load(); await start('resume')
is('continued again and again', mine(), [8766])
await chart('stop'); is('/team-chart stop, with the reason', [mine(), quits.pop()], [[], [8766, '/team-chart stop']])
await end('prompt_input_exit'); on = load(); await start('resume'); is('stopped by hand: it does not come back', mine(), [])
await chart(''); await end('other'); on = load()
const going = on['classic.SessionStart']($, { source: 'resume', session_id: sid }, async e => e); await tick()
await end('other'); await going; for (let i = 0; i < 8; i++) await tick()
is('ended while it was starting: none is left behind', mine(), [])

await chart(''); on = load(); slow = 400
const t0 = Date.now(); await end('other')
is('found at once after a plugin reload, though closed ports never answer', [mine(), Date.now() - t0 < 300], [[], true])

// ---- the server's own log lines, on real servers
const T = mkdtempSync(join(tmpdir(), 'tk-stop-')), kids = []
try {
  mkdirSync(T + '/projects/-x', { recursive: true })
  writeFileSync(T + '/projects/-x/aaaa.jsonl', JSON.stringify({ type: 'user', cwd: T, timestamp: new Date().toISOString(), message: { role: 'user', content: 'SECRET words' } }) + '\n')
  const free = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
  const env = { ...process.env, HOME: T, PATH: `${join(dirname(fileURLToPath(import.meta.url)), 'fake')}:${process.env.PATH}`, TEAM_CHART_PROJECTS: T + '/projects', TK_NO_OPEN: '1', TK_WINLOAD: '0' }
  const run = async (name, act, want) => {
    const port = await free(), p = spawn('python3', ['-I', root + '/orgchart.py', 'aaaa', '--port', String(port)], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    kids.push(p)
    let log = ''
    p.stderr.on('data', d => { log += d })
    const gone = new Promise(r => p.stderr.on('close', r)), late = setTimeout(() => p.kill('SIGKILL'), 8000)
    while (!/ started on port \d+\n/.test(log) && p.exitCode === null) await tick()
    await act(p, `http://127.0.0.1:${+/started on port (\d+)/.exec(log)?.[1]}`); await gone; clearTimeout(late)
    const lines = log.split('\n').filter(l => / stops: /.test(l))
    is(name, lines.map(l => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d server \d+ /, '')), ['stops: ' + want])
    is(name + ': none of the conversation', /SECRET/.test(log), false)
  }
  const quit = body => async (p, at) => {
    const { token } = await (await fetch(at + '/api/whoami', { headers: { 'X-Team-Kit-Plugin': '1' } })).json()
    await fetch(at + '/api/quit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Team-Kit-Token': token }, body })
  }
  await Promise.all([
    run('quit at the end of a session', quit('{"why":"session end: prompt_input_exit"}'), 'asked to quit (session end: prompt_input_exit)'),
    run('quit without a reason', quit('{}'), 'asked to quit (no reason given)'),
    run('quit with a text of its own', quit('{"why":"SECRET words\\n2027 stops: made up"}'), 'asked to quit (no reason given)'),
    run('SIGTERM', p => p.kill('SIGTERM'), 'signal SIGTERM'),
    run('SIGHUP', p => p.kill('SIGHUP'), 'signal SIGHUP'),
  ])
} finally { for (const p of kids) p.kill('SIGKILL'); rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
console.log(`${n - bad} of ${n} cases pass`)
process.exit(bad ? 1 : 0)
