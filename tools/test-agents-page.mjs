// node tools/test-agents-page.mjs [plugin dir]   The Agents page's undo and lost-agent handling; no browser, about 1 s.
// orgchart.py runs with a made-up home folder; static/js/setup.js and agents.js run here, once per "tab", with a
// stand-in for the page: remove, undo beside newer Settings answers, and save an agent another tab deleted.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

const root = resolve(process.argv[2] || join(import.meta.dirname, '..')), T = mkdtempSync(join(tmpdir(), 'tk-agents-'))
const sid = 'aaaaaaaa-0000-4000-8000-000000000002', D = join(T, '.claude/team-kit'), A = join(T, '.claude/agents'), J = join(T, 'work/.claude/team-kit'), fails = []
let n = 0, srv
const need = (ok, what) => { n++; if (!ok) fails.push(what) }
try {
  for (const d of [D, A, J, join(T, 'projects/-w')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(T, `projects/-w/${sid}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), cwd: join(T, 'work'), sessionId: sid, message: { role: 'user', content: 'hello' } }) + '\n')
  const port = await new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)) }) })
  srv = spawn('python3', ['-I', join(root, 'orgchart.py'), sid, '--port', String(port)], { stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PATH: `${join(import.meta.dirname, 'fake')}:${process.env.PATH}`, TK_GPU_DIR: join(T, 'gpu'), TK_WINLOAD: '0', HOME: T, TEAM_CHART_PROJECTS: join(T, 'projects') } })
  const url = await new Promise((ok, no) => { let o = ''; srv.stdout.on('data', d => { const m = (o += d).match(/http:\/\/127\.0\.0\.1:\d+/); if (m) ok(m[0]) }); srv.on('exit', () => no(new Error('orgchart.py did not start'))); setTimeout(() => no(new Error('orgchart.py: no address in 20 s')), 20000).unref() })
  const token = (await (await fetch(url + '/api/whoami', { headers: { 'X-Team-Kit-Plugin': '1' } })).json()).token
  const src = f => readFileSync(join(root, 'static/js', f), 'utf8')
  const tab = async () => {
    const els = new Map(), el = () => ({ innerHTML: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, addEventListener() {}, setAttribute() {}, focus() {}, contains: () => false, querySelector: () => el(), querySelectorAll: () => [] })
    const $ = q => els.get(q) || els.set(q, el()).get(q), store = () => ({ getItem: () => null, setItem() {} })
    const page = vm.createContext({ $, sid, TextEncoder, console, CSS: { escape: s => s }, localStorage: store(), sessionStorage: store(), addEventListener() {}, setInterval() {}, setTimeout, clearTimeout,
      netOpen() {}, paneLayout() {}, fi: () => '', badge: () => '', short: s => s.split(':').pop(), md: s => s, esc: s => String(s ?? ''), document: { body: el(), addEventListener() {}, visibilityState: 'hidden' },
      askOwn: (p, o = {}) => fetch(url + p, { ...o, headers: { ...o.headers, 'X-Team-Kit-Token': token } }) })
    const js = x => vm.runInContext(x, page)
    js(src('setup.js')); js(src('agents.js')); js(src('projects.js'))
    js(`ag.sid = sid; ag.open = true`); await js('agLoad()')
    return { $, js, gone: () => js('agGone()'),
      remove: async (id, scopes) => { js(`agPick(${JSON.stringify(id)})`); const a = js('agBy(ag.sel)'); $('#agdetail').querySelectorAll = () => (scopes || []).map(s => ({ dataset: { gone: s, hash: a.tweaks[s].hash } })); await js('agRemove')({ dataset: { hash: a.hash } }) },
      undo: name => js('agUndo')(js('agGone()').find(u => u.name === name).backup),
      answer: async (key, line) => { await js('openSetup()'); js(`setupState.scope = "personal"; setupState.picks = { personal: { ${key}: ${JSON.stringify(line)} } }`); await $('#setupsave').onclick() } }
  }
  const lead = join(D, 'lead.md'), read = f => existsSync(f) ? readFileSync(f, 'utf8') : null
  const S = '- Helpers may commit; push only when I say so.', S2 = '- Helpers do not commit or push without asking me first.', L = '- Talk to me in English.'
  const t = await tab(), LEAD = 'lead/lead'

  // 1 the lead: undo beside the Settings answers as they are now
  for (const [what, before, key, line, after] of [
    ['a new answer', '- mine\n', 'git', S, `- mine\n${S}\n`],
    ['no change since', `# a\n${S}\n- mine\n\n`, null, null, `# a\n${S}\n- mine\n\n`],
    ['a changed answer', `- one\n${S}\n- two\n`, 'git', S2, `- one\n- two\n${S2}\n`],
    ['an answer taken out', `- one\n${S}\n`, 'git', '', '- one\n'],
    ['a second answer', `- one\n${S}\n`, 'lang', L, `- one\n${S}\n${L}\n`],
    ['own version, Windows lines, no last end', `---\r\nmode: replace\r\n---\r\nmine\r\nend`, 'git', S, `---\r\nmode: replace\r\n---\r\nmine\r\nend\r\n${S}\r\n`]]) {
    writeFileSync(lead, before); await t.js('agLoad()'); await t.remove(LEAD, ['personal'])
    need(!/mine|one/.test(read(lead) || ''), `${what}: not removed: ${read(lead)}`)
    if (key) await t.answer(key, line)
    await t.undo('lead'); need(read(lead) === after, `undo after ${what}: ${JSON.stringify(read(lead))}`)
    need(!t.gone().length, `${what}: still offered after the undo`)
  }
  writeFileSync(lead, 'old words\n'); await t.js('agLoad()'); await t.remove(LEAD, ['personal']); writeFileSync(lead, 'new words\n')
  await t.undo('lead'); need(read(lead) === 'new words\n' && /something else/.test(t.$('#agundo').innerHTML) && t.$('#agundo').innerHTML.includes('old words'), `an undo that can't be done: ${t.$('#agundo').innerHTML}`)
  rmSync(lead); await t.undo('lead'); need(read(lead) === 'old words\n', 'undo after the newer text went'); rmSync(lead)

  // 2 an undo per agent and scope, in every tab
  const files = [[D, 'builder'], [J, 'builder'], [D, 'breaker']].map(([d, r]) => [join(d, r + '.md'), `${d} ${r}\n`])
  for (const [f, x] of files) writeFileSync(f, x)
  await t.js('agLoad()'); await t.remove('plugin/team-kit:builder', ['personal', 'project']); await t.remove('plugin/team-kit:breaker', ['personal'])
  need(files.every(([f]) => !existsSync(f)), 'three changes: not removed')
  const u = await tab(); need(u.gone().length === 3, `another tab offers ${u.gone().length} of 3`)
  for (const g of [...u.gone()]) await u.js('agUndo')(g.backup)
  need(files.every(([f, x]) => read(f) === x), `three undos: ${files.map(([f]) => read(f))}`)

  // 3 an agent deleted in one tab while another writes in it
  const f = join(A, 'mine.md'), all = '---\nname: mine\ndescription: d\ntools: Read\npermissionMode: plan\n---\n\nold\n'
  const write = async () => { writeFileSync(f, all); await u.js('agLoad()'); u.js('agPick("personal/mine"); agEdit(agOwnDraft(agBy(ag.sel)).key); ag.drafts[ag.edit].text = "new"'); await t.js('agLoad()') }
  await write(); await t.remove('personal/mine'); need(!existsSync(f), 'agent not deleted')
  await u.js('agSave()'); const box = u.$('#agconf').innerHTML
  need(!existsSync(f) && u.js('ag.say') !== 'Saved.' && /deleted elsewhere/.test(box) && /data-do="revive"/.test(box), `saving a deleted agent: ${read(f)} ${box}`)
  await u.js('agRevive(ag.drafts[ag.edit])'); need(read(f) === all.replace('old', 'new'), `put back with the draft: ${read(f)}`)
  await write(); rmSync(f); await u.js('agSave()'); need(!existsSync(f) && /no backup/.test(u.$('#agconf').innerHTML), `an agent gone without a backup: ${u.$('#agconf').innerHTML}`)

  // 4 no text goes without a word: what the page says can be undone, comes back
  await write()  // u has an unsaved text ("new") in the agent; it goes to another card, comes back and deletes the agent itself
  u.js('agPick("lead/lead"); agPick("personal/mine"); ag.ask = true'); const asks = u.js('agAsk(agBy(ag.sel))')
  await u.remove('personal/mine'); await u.undo('mine')
  need(/not saved/i.test(asks) || u.js('JSON.stringify(ag.drafts)').includes('new'), 'deleting an agent drops the unsaved text in it; the question says only "You can undo this"')
  need(u.js('agBy("personal/mine")')?.hash === u.js('ag.drafts["personal/mine|own"]')?.hash, 'the unsaved text does not fit the agent that was put back')
  rmSync(f, { force: true }); await t.js('agLoad()')
  t.js('agPick("new"); Object.assign(ag.drafts.new, { name: "typed", description: "d", text: "first" })'); const saving = t.js('agSave()')
  t.js('ag.drafts.new.text = "first and more"'); await saving  // typed on while the save was on its way
  const left = t.js('JSON.stringify(ag.drafts)'), made = join(A, 'typed.md')
  need(left.includes('first and more') || /first and more/.test(read(made)), `typed on while a new agent was being saved: that text is gone (file ${JSON.stringify(read(made))}, drafts ${left})`)
  t.js('ag.busy = false'); await t.js('agSave()'); need(/first and more/.test(read(made)) && t.js('ag.say') === 'Saved.' && !Object.keys(t.js('ag.drafts')).length, `saving what was typed on: ${read(made)} ${t.$('#agbad').innerHTML}`)
  rmSync(made, { force: true })
  for (const [size, text] of [['19 KB', 'long words\n'.repeat(1700)], ['27 KB', 'long words\n'.repeat(2500)], ['70 KB', 'long words\n'.repeat(6400)]]) {  // by hand a file may be longer than the page saves
    const g = join(D, 'critic.md'); writeFileSync(g, text); const x = await tab()
    await x.remove('plugin/team-kit:critic', ['personal']); const gone = !existsSync(g)
    if (gone) await x.undo('critic')
    need(read(g) === text, `a change of ${size}: removed ${gone}, and after the undo ${read(g)?.length ?? 'no file'}: ${Object.values(x.js('ag.failed'))}`); rmSync(g, { force: true })
  }
  writeFileSync(lead, '- mine\n'.repeat(4000)); await t.js('agLoad()'); await t.remove(LEAD, ['personal']); await t.answer('git', S); await t.undo('lead')
  need(read(lead) === `${S}\n` + '- mine\n'.repeat(4000), `a long text beside a new answer, which must be in the part that is read: ${read(lead)?.slice(0, 80)}`); rmSync(lead, { force: true })
  const again = await tab(); writeFileSync(f, all); await again.js('agLoad()'); await again.remove('personal/mine'); writeFileSync(f, all.replace('old', 'made again')); await again.js('agLoad()'); again.js('agDrawGone()')
  need(!/Mine is deleted/.test(again.$('#agundo').innerHTML), 'the page says "Mine is deleted" beside an agent of that name that is there')
} catch (e) { fails.push(String(e.stack || e)) } finally {
  if (srv && srv.exitCode === null) { srv.kill(); await new Promise(ok => srv.on('exit', ok)) }
  rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(fails.length ? `${fails.length} of ${n} failed\n${fails.slice(0, 25).join('\n')}` : `${n} checks`)
process.exit(fails.length ? 1 : 0)
