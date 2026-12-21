// node tools/test-settings.mjs [plugin dir]   Settings never damages the person's own lead.md; no browser, about 1 s.
// orgchart.py runs with a made-up home folder; static/js/setup.js runs here with a stand-in for the page:
// change one answer, Save, and compare the file byte by byte. Also: budgets after their reset, and the
// places of helpers that wait for a column.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, statSync, lstatSync, symlinkSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

const root = resolve(process.argv[2] || join(import.meta.dirname, '..')), T = mkdtempSync(join(tmpdir(), 'tk-settings-'))
const sid = 'aaaaaaaa-0000-4000-8000-000000000001', D = join(T, '.claude/team-kit'), F = join(D, 'lead.md'), fails = []
let n = 0, srv
// Never the real nvidia-smi nor its guard's real state, also when run by hand (check.sh sets the same); nor a PowerShell on Windows
Object.assign(process.env, { PATH: `${join(import.meta.dirname, 'fake')}:${process.env.PATH}`, TK_GPU_DIR: join(T, 'gpu'), TK_WINLOAD: '0' })
const need = (ok, what) => { n++; if (!ok) fails.push(what) }
const src = f => readFileSync(join(root, 'static/js', f), 'utf8')
const calls = join(T, 'calls')
try {
  mkdirSync(D, { recursive: true }); mkdirSync(join(T, 'work')); mkdirSync(join(T, 'projects/-w'), { recursive: true })
  const t = new Date().toISOString()
  writeFileSync(join(T, `projects/-w/${sid}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u1', timestamp: t, cwd: join(T, 'work'), sessionId: sid, message: { role: 'user', content: 'hello' } }) + '\n')
  // a budget that resets 3-4 s after its first check (not after this test's start: on a busy computer the
  // server needs longer than that, and then the reset is past before anything is checked) and is otherwise checked once an hour
  const first = `[ -s ${T}/bud.json ] || echo '{"used": 95, "limit": 100, "unit": "%", "reset": "'$(($(date +%s) + 4))'"}' > ${T}/bud.json`
  writeFileSync(join(D, 'resources.json'), JSON.stringify({ sources: [{ name: 'local', disabled: true }, { name: 'claude', disabled: true }, { name: 'bud', command: `date +%s.%N >> ${calls}; ${first}; cat ${T}/bud.json`, every: 3600 }] }))
  const port = await new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)) }) })  // from a fixed one up there are only 20 to try
  srv = spawn('python3', ['-I', join(root, 'orgchart.py'), sid, '--port', String(port)], { env: { ...process.env, HOME: T, TEAM_CHART_PROJECTS: join(T, 'projects') }, stdio: ['ignore', 'pipe', 'ignore'] })
  const url = await new Promise((ok, no) => { let o = ''; srv.stdout.on('data', d => { const m = (o += d).match(/http:\/\/127\.0\.0\.1:\d+/); if (m) ok(m[0]) }); srv.on('exit', () => no(new Error('orgchart.py did not start'))); setTimeout(() => no(new Error('orgchart.py did not start in 20 s')), 20000).unref() })
  const token = (await (await fetch(url + '/api/whoami', { headers: { 'X-Team-Kit-Plugin': '1' } })).json()).token
  fetch(url + '/api/resources').catch(() => {})  // starts the checks

  const els = new Map(), el = () => ({ innerHTML: '', classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, addEventListener() {}, style: {} })
  const $ = q => els.get(q) || els.set(q, el()).get(q)
  const page = vm.createContext({ $, sid, TextEncoder, console, netOpen() {}, esc: s => String(s), document: { body: el(), addEventListener() {} },
    askOwn: (p, o = {}) => fetch(url + p, { ...o, headers: { ...o.headers, 'X-Team-Kit-Token': token } }) })
  vm.runInContext(src('setup.js'), page)
  const js = x => vm.runInContext(x, page)
  // change one answer and save; gives the panel's status line
  const save = async (key, line) => { await js(`openSetup()`); js(`setupState.scope = "personal"; setupState.picks = { personal: { ${key}: ${JSON.stringify(line)} } }`); await $('#setupsave').onclick(); return $('#setupstatus').innerHTML }
  const put = (b, mode) => { rmSync(F, { force: true }); writeFileSync(F, b); if (mode) chmodSync(F, mode) }
  const N = '- Helpers do not commit or push without asking me first.', C = '- Helpers may commit; push only when I say so.'
  const same = (b, what) => need(readFileSync(F).equals(Buffer.from(b)), `${what}: ${JSON.stringify(readFileSync(F).toString('latin1'))}`)

  // 1 every byte that is not the answer stays
  for (const [name, a, b] of [['LF', `# café\n- mine\n${C}\n\nlast  \n`, `# café\n- mine\n${N}\n\nlast  \n`], ['CRLF', `a\r\n${C}\r\nb`, `a\r\n${N}\r\nb`],
    ['mixed ends, no last newline', 'a\r\nb\nc', `a\r\nb\nc\r\n${N}\r\n`], ['byte order mark', '\uFEFF- mine\n', `\uFEFF- mine\n${N}\n`]]) { put(a); const s = await save('git', N); same(b, name); need(/Saved/.test(s), `${name}: ${s}`) }
  const latin = Buffer.from('# caf\xe9 m\xfcller\n- x\n', 'latin1')
  put(latin); let s = await save('git', N); same(latin, 'Latin-1 file changed'); need(/Not saved.*UTF-8/.test(s), `Latin-1: does not say why: ${s}`)
  need($('#setupsave').disabled && /UTF-8/.test($('#setuppreview').innerHTML), 'Latin-1: the panel offers Save')

  // 2 read-only, mode, links
  put('- mine\n', 0o444); s = await save('git', N); same('- mine\n', 'read-only file changed'); need((statSync(F).mode & 0o777) === 0o444, 'read-only: mode changed'); need(/Not saved.*read-only/.test(s), `read-only: does not say why: ${s}`)
  put('- mine\n', 0o600); await save('git', N); same(`- mine\n${N}\n`, 'mode 600'); need((statSync(F).mode & 0o777) === 0o600, 'mode 600 changed')
  const real = join(T, 'dotfiles.md'); rmSync(F); writeFileSync(real, `${C}\n`); chmodSync(real, 0o640); symlinkSync(real, F)
  s = await save('git', N); need(lstatSync(F).isSymbolicLink(), 'link became a plain file'); need(readFileSync(real, 'utf8') === `${N}\n` && (statSync(real).mode & 0o777) === 0o640, 'link: its target was not written, or its mode changed')
  s = await save('git', ''); need(lstatSync(F, { throwIfNoEntry: false })?.isSymbolicLink() && readFileSync(real, 'utf8') === '', 'link: the last answer taken out')
  rmSync(F, { force: true }); await save('git', N); same(`${N}\n`, 'new file'); await save('git', ''); need(!existsSync(F), 'empty file stays')

  put('- mine\n'); s = await save('updates', '- Length of updates: short \ud83d'); same('- mine\n', 'half an emoji: file changed'); need(/Not saved.*half an emoji/.test(s), `half an emoji: ${s}`)

  // 3 only a line Settings can write is an answer
  const L = '- Talk to me in English.'
  for (const own of ['- Talk to me in Dutch, but keep code comments in English.', '- Talk to me in Dutch and be short.', '- Talk to me in short sentences.', `${L}  `, ` ${L}`]) {
    put(`${own}\n- mine\n`); await js('openSetup()'); need(js(`savedLine(QUESTIONS.find(q => q.key === "lang"), setupFile().text)`) === '', `taken for an answer: ${own}`)
    await save('lang', L); same(`${own}\n- mine\n${L}\n`, 'a line by hand')
  }
  for (const Q of js('QUESTIONS.map(q => q.key)')) for (const w of ['Dutch', 'dutch, but code in English', 'my words.']) {
    const line = js(`ownLine(QUESTIONS.find(q => q.key === "${Q}"), ${JSON.stringify(w)})`)
    put(`a\n${line}\nb\n`); await save(Q, ''); same('a\nb\n', `own words not found again: ${line}`)
  }
  for (const w of ['Dutch', 'Brazilian Portuguese', '日本語']) { put(`- Talk to me in ${w}.\n- mine\n`); await save('lang', L); same(`${L}\n- mine\n`, `an older version's answer: ${w}`) }

  // every choice about commits and pushes: written, found again, and taken out by the default; near misses stay
  const git = js('QUESTIONS.find(q => q.key === "git").opts.map(o => o[1])')
  need(git[0] === '' && git.length === 4 && new Set(git).size === 4, `commit and push: choices ${JSON.stringify([...git])}`)
  // these exact lines are in people's files, written by older versions: they stay the same answers
  for (const [l, says] of [[C, /push only when I say/], ['- Helpers may commit and push on their own.', /push on their own/], [N, /without asking/]]) {
    put(`- mine\n${l}\n`); await js('openSetup()'); js('setupState.scope = "personal"; drawSetupForm()')
    const label = js(`answerLabel(QUESTIONS.find(q => q.key === "git"), savedLine(QUESTIONS.find(q => q.key === "git"), setupFile().text))`)
    need(git.includes(l) && says.test(label), `commit and push: an older version's line reads as "${label}": ${l}`)
  }
  need(/feature branch.*merging into main is up to you/.test(js('answerLabel(QUESTIONS.find(q => q.key === "git"), "")')), 'commit and push: the default does not say what it does')
  for (const l of git.slice(1)) {
    put('- mine\n'); await save('git', l); same(`- mine\n${l}\n`, 'commit and push: not written'); await js('openSetup()')
    need(js('savedLine(QUESTIONS.find(q => q.key === "git"), setupFile().text)') === l, `commit and push: not found again: ${l}`)
    await save('git', ''); same('- mine\n', 'commit and push: default leaves a line')
    put(`${l} Except on Fridays.\n`); await save('git', C); same(`${l} Except on Fridays.\n${C}\n`, 'commit and push: a line by hand')
  }

  // 4 helpers waiting for a column: places of their own, clear of the columns, at every width
  const tls = src('timeline.js'), geo = tls.slice(tls.indexOf('const ARW ='), tls.indexOf('// The lanes with a bar or header card'))
  for (let W = 420; W <= 1900; W += 37) for (const before of [0, 1]) for (let k = 1; k <= 3; k++) {
    const keys = ['lead', ...(before ? ['a'] : []), ...Array.from({ length: k }, (_, i) => 'w' + i), 'z'], wt = new Map([...(before ? [['a', 1]] : []), ['z', 1]])
    const g = vm.runInContext(`${geo};laneGeo()`, vm.createContext({ $: () => ({ clientWidth: W }), resGeo: () => ({ RW: 0, strips: [] }), wideTo: a => a, MAXLW: 110, MAXLW2: 180, MINLW: 62, DMINLW: 14, CG: 14, GUT: 46,
      tl: { keys, nl: keys.length, wt, need: new Set(keys.slice(1)), pk: 3, sx: 0 } }))
    const bars = keys.slice(1).map((_, i) => [g.bx(i + 1), g.bx(i + 1) + g.bwk(i + 1)])
    need(bars[0][0] >= g.lo && bars.every((b, i) => b[1] > b[0] && (!i || b[0] >= bars[i - 1][1])), `width ${W}, ${k} waiting: bars at ${JSON.stringify(bars)}`)
  }

  // 5 a budget past its reset: unknown, and checked at once
  const bud = vm.createContext({ setInterval() {}, k: String })
  vm.runInContext(src('resources.js'), bud)
  const at = left => vm.runInContext(`budOf({ used: 95, limit: 100, resetAt: ${1000 + left}, period: 604800 }, 1000)`, bud)
  need(at(-1).p === null && at(-1).state === 'none', `after the reset: ${at(-1).p}%, ${at(-1).state}`); need(at(60).p === 95 && at(60).state === 'over', 'before the reset')
  const times = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0
  for (const end = Date.now() + 15000; times() < 2 && Date.now() < end;) await new Promise(r => setTimeout(r, 100))
  await new Promise(r => setTimeout(r, 1500)); need(times() === 2, `budget checked ${times()} times around its reset, want 2`)
} catch (e) { fails.push(String(e.stack || e)) } finally {
  if (srv && srv.exitCode === null) { srv.kill(); await new Promise(ok => srv.on('exit', ok)) }  // it may still write in there
  rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(fails.length ? `${fails.length} of ${n} failed\n${fails.slice(0, 25).join('\n')}` : `${n} checks`)
process.exit(fails.length ? 1 : 0)
