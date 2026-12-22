// node tools/test-start.mjs [plugin dir]   The order in which the page starts; no browser, about 2 s.
// main.js, live.js and agents.js run here with a stand-in for the page, where the test decides when the session list, the
// first picture and the live connection come: what a link or a click opened before them stays open, with what was typed.
// Then a copy of the server: a page says which code it was made from, and code changed while it loads makes it reload.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, utimesSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

const root = resolve(process.argv[2] || join(import.meta.dirname, '..')), T = mkdtempSync(join(tmpdir(), 'tk-start-')), fails = []
const A = 'aaaaaaaa-0000-4000-8000-000000000003', B = 'bbbbbbbb-0000-4000-8000-000000000003'
let n = 0, srv
const need = (ok, what) => { n++; if (!ok) fails.push(what) }
const turn = () => new Promise(r => setTimeout(r, 5)), src = f => readFileSync(join(root, 'static/js', f), 'utf8')
const gate = () => { let go; const p = new Promise(r => { go = r }); return { p, go } }

// One page load. kept: this tab's sessionStorage, which outlives a reload.
function load(query, { kept = new Map(), made = '' } = {}) {
  const el = () => ({ innerHTML: '', dataset: {}, style: {}, content: made, classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, addEventListener() {}, setAttribute() {}, focus() {}, after() {}, remove() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [] })
  const els = new Map(), $ = q => els.get(q) || els.set(q, el()).get(q), sessions = gate(), picture = gate(), lives = [], links = []
  const params = new URLSearchParams(query), store = m => ({ getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) })
  const at = { reloads: 0, settings: 0 }
  const page = vm.createContext({ $, params, URLSearchParams, console, setTimeout: (f, t) => setTimeout(f, t).unref(), clearTimeout, setInterval() {}, addEventListener() {}, dispatchEvent() {}, performance,
    CSS: { escape: s => s }, Event: class {}, esc: s => String(s ?? ''), short: s => s, history: { replaceState() {} }, location: { search: '?' + query, reload: () => at.reloads++ },
    localStorage: store(new Map()), sessionStorage: store(kept), first: async () => undefined, fetch: () => new Promise(() => {}),
    document: { body: el(), activeElement: null, addEventListener() {}, visibilityState: 'hidden', querySelector: q => q.startsWith('meta') ? (made ? el() : null) : el(), createElement: () => { const l = el(); links.push(l); return l } },
    EventSource: class { constructor(u) { this.u = u; this.on = {}; lives.push(this) } addEventListener(k, f) { (this.on[k] ||= []).push(f) } close() {} say(k, data) { for (const f of this.on[k] || []) f({ data }) } } })
  const js = x => vm.runInContext(x, page)
  page.window = page
  js(`var sid = params.get("id"), lastData, viewSeq = null, snapSeq = null, openAgent = null, pane = {}, tl = {}; var paneLayout = () => {}, paneLive = () => {}, sayLive = () => {}, guardHeld = () => {}, netOpen = () => {}, startTimeline = () => picture,
    loadIcons = async () => {}, loadResources = () => {}, loadUsage = () => {}, loadTweaks = () => {}, loadTimeline = () => {}, closeLabel = () => {}, openSetup = () => { at.settings++ }`.replace('=> picture', '=> PICTURE').replace('at.settings++', 'AT.settings++'))
  Object.assign(page, { PICTURE: picture.p, AT: at })
  js(src('agents.js')); js('agLoad = async () => {}')
  js(src('live.js')); js('refresh = () => {}'); page.LIST = sessions.p; js(`loadSessions = async () => { await LIST; sid ||= "${A}" }`)
  js(src('main.js'))
  return { js, at, lives, links, kept, sessions, picture, click: () => $('#agentsbtn').onclick(), write: x => js(`ag.sel = "personal/mine"; ag.edit = "k"; ag.drafts.k = { text: ${JSON.stringify(x)} }`),
    text: () => js('ag.drafts.k?.text'), open: () => js('ag.open'), all: async () => { sessions.go(); await turn(); picture.go(); await turn() }, live: () => lives.at(-1) }
}
const shut = () => new Map([['teamKitAgents:' + A, JSON.stringify({ open: false, sel: null, tab: 'now', edit: null, drafts: {} })]])

try {
  // 1 a link and a click, before the live connection
  for (const kept of [new Map(), shut()]) {
    const p = load(`id=${A}&panel=agents`, { kept: new Map(kept) }); await p.all()
    need(p.lives.length === 1 && p.open(), 'panel=agents: closed again by the live connection')
    p.js('connect()'); need(p.open(), 'panel=agents: closed by the next live connection')
    const c = load(`id=${A}`, { kept: new Map(kept) }); c.sessions.go(); await turn(); c.click(); c.write('early'); need(!c.lives.length && c.open(), 'a click before the first picture does not open')
    c.picture.go(); await turn(); need(c.lives.length === 1 && c.open() && c.text() === 'early', `a click before the live connection: open ${c.open()}, text ${c.text()}`)
    for (const q of [`id=${A}`, '']) {
      const e = load(q, { kept: new Map(kept) }); e.click(); e.write('earlier'); await e.all()
      need(e.open() && e.text() === 'earlier' && e.js('ag.sid') === A, `a click before the session list (${q ? 'an' : 'no'} id in the address): open ${e.open()}, text ${e.text()}`)
    }
    const s = load(`id=${A}&panel=settings`); await s.all(); need(s.at.settings === 1 && !s.open(), 'panel=settings does not open Settings')
  }
  { const p = load(`id=${A}`); p.sessions.go(); await turn(); p.click(); p.click(); p.picture.go(); await turn(); need(!p.open(), 'opened and closed before the live connection: open') }

  // 2 a reload brings back what was open and being written; another session has its own
  const p = load(`id=${A}`); await p.all(); p.click(); p.write('mine'); p.js('agKeep()')
  const r = load(`id=${A}`, { kept: p.kept }); r.sessions.go(); await turn(); need(r.open() && r.text() === 'mine', `after a reload: open ${r.open()}, text ${r.text()}`)
  r.picture.go(); await turn(); need(r.open() && r.text() === 'mine', 'after a reload and the live connection: lost')
  const f = load(`id=${A}&panel=agents`, { kept: p.kept }); await f.all(); need(f.open() && f.text() === 'mine', 'panel=agents after a reload: the draft is lost')
  r.js(`sid = "${B}"; connect()`); need(!r.open() && !r.text(), "another session shows the first one's Agents page")
  r.js(`sid = "${A}"; connect()`); need(r.open() && r.text() === 'mine', 'back at the first session: lost')

  // 3 the first word of the live connection against what the page was made from
  for (const [made, hello, css, reloads, swaps] of [['-12 34', '-12', '34', 0, 0], ['-12 34', '56', '34', 1, 0], ['-12 34', '-12', '35', 0, 1], ['{{VERSION}}', '56', '34', 0, 0], ['', '56', '34', 0, 0], ['-12 ', '-12', '34', 0, 0]]) {
    const v = load(`id=${A}`, { made }); await v.all(); v.live().say('hello', hello); v.live().say('css', css)
    need(v.at.reloads === reloads && v.links.length === swaps, `made from "${made}", live says ${hello} ${css}: ${v.at.reloads} reloads, ${v.links.length} new stylesheets`)
    if (!reloads) { v.live().say('hello', '78'); need(v.at.reloads === 1, `made from "${made}": a later change does not reload`) }
  }

  // 4 the server: on a copy, so its files can be changed
  const P = join(T, 'plugin'), port = await new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const x = s.address().port; s.close(() => ok(x)) }) })
  mkdirSync(P); mkdirSync(join(T, 'projects/-w'), { recursive: true }); for (const x of ['orgchart.py', 'orgchart.html', 'static']) cpSync(join(root, x), join(P, x), { recursive: true })
  writeFileSync(join(T, `projects/-w/${A}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), cwd: T, sessionId: A, message: { role: 'user', content: 'hello' } }) + '\n')
  srv = spawn('python3', ['-I', join(P, 'orgchart.py'), A, '--port', String(port)], { stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PATH: `${join(import.meta.dirname, 'fake')}:${process.env.PATH}`, TK_GPU_DIR: join(T, 'gpu'), TK_WINLOAD: '0', TK_NO_OPEN: '1', HOME: T, TEAM_CHART_PROJECTS: join(T, 'projects') } })
  const url = await new Promise((ok, no) => { let o = ''; srv.stdout.on('data', d => { const m = (o += d).match(/http:\/\/127\.0\.0\.1:\d+/); if (m) ok(m[0]) }); srv.on('exit', () => no(new Error('orgchart.py did not start'))); setTimeout(() => no(new Error('orgchart.py did not start in 10 s')), 10000).unref() })
  const made = async () => (await (await fetch(url + '/')).text()).match(/<meta name="team-kit-version" content="([^"]*)">/)?.[1]
  const said = async () => { const stop = new AbortController(), rd = (await fetch(`${url}/api/events?id=${A}`, { signal: stop.signal })).body.getReader(); let b = ''
    for (;;) { b += Buffer.from((await rd.read()).value).toString(); const h = b.match(/event: hello\ndata: (.*)\n/), c = b.match(/event: css\ndata: (.*)\n/); if (h && c) { stop.abort(); return `${h[1]} ${c[1]}` } } }
  const touch = x => { const f = join(P, x), t = statSync(f).mtimeMs / 1000 + 5; utimesSync(f, t, t) }
  const m0 = await made(); need(/^-?\d+ \d+$/.test(m0) && m0 === await said(), `the page says "${m0}", the live connection "${await said()}"`)
  touch('static/js/live.js'); const m1 = await said(); need(m1.split(' ')[0] !== m0.split(' ')[0] && m1 === await made(), 'a changed script: the same version')
  touch('static/orgchart.css'); const m2 = await said(); need(m2.split(' ')[0] === m1.split(' ')[0] && m2 !== m1, 'a changed stylesheet: not only its own version')
  touch('orgchart.py'); need(await made() === m2, 'a page made by the old server passes for one of the new code')
  let m3 = m2; for (const end = Date.now() + 8000; m3 === m2 && Date.now() < end; await new Promise(r => setTimeout(r, 100))) m3 = await said().catch(() => m2)
  need(m3.split(' ')[0] !== m2.split(' ')[0] && m3 === await made(), 'changed server code: the same version after its restart')
} catch (e) { fails.push(e.stack.split('\n').slice(0, 3).join(' ')) } finally {
  if (srv && srv.exitCode === null) { const end = new Promise(r => srv.on('exit', r)); srv.kill(); await end }
  rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}
console.log(fails.length ? `${fails.length} of ${n} FAIL: ${fails.join('; ')}` : `${n} checks: a link or a click before the live connection, drafts, reload, code changed while loading`)
process.exit(fails.length ? 1 : 0)
