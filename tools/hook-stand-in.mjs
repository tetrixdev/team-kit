// node tools/hook-stand-in.mjs <plugin dir>   Runs the real hooks/register.ts outside Claude Code, for the tests.
// One JSON line in, one out. {home, cwd, role, original}: the lead's text (role "lead"), or the task a new helper of
// that type gets, or {deny} when it is refused (role "builder" is team-kit:builder; with type, that type as it is). {home, cwd, members: true}: the agent
// types it registers at a session's start. toasts: true: {got, toasts} instead of got.
import { createInterface } from 'node:readline'
import { realpathSync, statSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const root = process.argv[2], on = {}
const kind = s => s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other'
for await (const line of createInterface({ input: process.stdin })) {
  const { home, cwd, role, type, original, members, toasts, fresh, resume, fork } = JSON.parse(line), told = [], agents = []
  if (fresh || !on['agent.spawn']) {  // what it says is said once per load
    const { register } = await import(pathToFileURL(root + '/hooks/register.ts') + '?' + Math.random())
    register((name, f) => { on[name] = f })
  }
  const nothing = { register: async () => ({}) }
  const $ = {
    plugin: { root }, session: { root: async () => cwd }, env: { get: async k => k === 'HOME' ? home : undefined }, ui: { toast: t => told.push(t), log() {} },
    agent: { register: async a => { agents.push(a); return { agent: 'team-kit:' + a.name } } }, command: nothing, tool: nothing,
    fs: {
      stat: async (p, o = {}) => { const s = statSync(p); return { kind: kind(s), size: s.size, ...(o.resolve ? { realPath: realpathSync(p) } : {}) } },
      list: async p => readdirSync(p, { withFileTypes: true }).map(e => ({ name: e.name, kind: kind(e), isLink: e.isSymbolicLink() })),
      read: async (p, o = {}) => readFileSync(p).subarray(0, o.length ?? Infinity).toString('utf8'), exists: async p => existsSync(p) },
  }
  let got
  if (members) { await on['session.start']($, {}, async e => e).catch(() => {}); got = agents }
  else if (role === 'lead') got = (await on['prompt.compose']($, { traits: [] }, async () => ({ sections: [] }))).sections[0].text
  else {
    const r = await on['agent.spawn']($, { subagentType: type ?? 'team-kit:' + role, prompt: original, resume, fork }, async e => e)
    got = r.deny === undefined ? r.prompt : { deny: r.deny }
  }
  console.log(JSON.stringify(toasts ? { got, toasts: told } : got))
}
