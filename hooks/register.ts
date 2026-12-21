import type { EngineInterface as Engine, Register } from 'claude-code'

// 1. Adds the lead instructions (lead.md) to the end of the main session's system prompt.
// 2. /team-chart starts the org chart page (orgchart.py) for this session and gives its link.
// 3. The show_in_chart tool lets Claude choose what the open page shows.
// 4. Team tweaks: lead.md and <role>.md in ~/.claude/team-kit/ (personal) and
//    <project>/.claude/team-kit/ (project) are added to the lead's system prompt and
//    to each team-kit helper's task (lead: at a session's start; role: at each helper's start).
//    See README "Tweaking the prompts".
// The page server's state: one server per session, ended by the stream's loop.
let chartUrl: string | undefined
let chartStop: (() => void) | undefined
let starting: Promise<string> | undefined

// Starts the page server once; resolves to its URL, or '' when it could not start.
async function ensureChart($: Engine): Promise<string> {
  if (chartUrl) return chartUrl
  if (starting) return starting
  starting = (async () => {
    const env = await $.process.hookEnv()
    const sid = env.CLAUDE_CODE_SESSION_ID ?? ''
    const argv = ['python3', '-I', `${$.plugin.root}/orgchart.py`, ...(sid ? [sid] : []), '--port', '8765']
    return new Promise<string>((resolve) => {
      let said = ''
      let stopped = false
      const server = $.process.spawn({ argv })
      // The loop is the server's life: ending the stream stops the server.
      chartStop = () => { stopped = true; void server.return(undefined as never) }
      void (async () => {
        try {
          for await (const { text } of server) {
            if (stopped) break
            said += text
            const m = said.match(/http:\/\/127\.0\.0\.1:\d+\/\S*/)
            if (m) { chartUrl = m[0]; resolve(m[0]) }
          }
        } catch (err) {
          said += String(err)
        }
        resolve('')
        chartUrl = undefined
        chartStop = undefined
        if (said && !/http:/.test(said)) $.ui.log(`team-chart: ${said.slice(0, 300)}`)
      })()
    })
  })()
  try { return await starting } finally { starting = undefined }
}

// One tweak file: its text without frontmatter, whether it replaces the plugin's text,
// and notes about it the model and the person should see (cut, mode not understood).
type Tweak = { label: string; text: string; replace: boolean; notes: string[] }

// The most of one tweak file that is read; the rest is cut, with a note.
const TWEAK_MAX_BYTES = 20 * 1024

function parseTweak(label: string, raw: string): Tweak | undefined {
  // Leading BOMs, blank lines and spaces before the frontmatter are allowed.
  let text = raw.replace(/^[\s\uFEFF]+/, '')
  let replace = false
  const notes: string[] = []
  const fm = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/)
  if (fm) {
    const m = (fm[1] ?? '').match(/^\s*mode\s*:\s*(.*?)\s*$/im)
    const mode = (m?.[1] ?? '').replace(/^["']|["']$/g, '').trim().toLowerCase()
    if (mode === 'replace') replace = true
    else if (mode && !['add', 'addition', 'append'].includes(mode)) {
      notes.push(`${label}: "mode: ${m?.[1]}" was not understood (use "replace", or leave mode out to add); it was added as an addition.`)
    }
    text = text.slice(fm[0].length)
  }
  text = text.trim()
  if (!text) return undefined
  return { label, text, replace, notes }
}

// The project tweak folder: the nearest `.claude/team-kit/` from the session's root upward,
// stopping at the git root (a folder with `.git`) or before the home folder.
async function projectTweakDir($: Engine, home: string | undefined): Promise<string | undefined> {
  let dir: string
  try { dir = (await $.session.root()).replace(/[\\/]+$/, '') } catch { return undefined }
  const homeDir = home?.replace(/[\\/]+$/, '')
  for (let i = 0; i < 64 && dir; i++) {
    if (dir === homeDir) return undefined
    const tk = `${dir}/.claude/team-kit`
    if ((await $.fs.stat(tk).catch(() => undefined))?.kind === 'dir') return tk
    if (await $.fs.exists(`${dir}/.git`).catch(() => false)) return undefined
    const up = dir.replace(/[\\/][^\\/]*$/, '')
    if (up === dir) return undefined
    dir = up
  }
  return undefined
}

// The tweak folders in the order they apply: personal, then project. `label` names each in the text.
async function tweakDirs($: Engine): Promise<{ dir: string; label: string }[]> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const dirs: { dir: string; label: string }[] = []
  if (home) dirs.push({ dir: `${home}/.claude/team-kit`, label: 'personal, ~/.claude/team-kit' })
  const project = await projectTweakDir($, home)
  if (project && !dirs.some((d) => d.dir === project)) dirs.push({ dir: project, label: `this project, ${project}` })
  return dirs
}

// Reads one tweak file, at most TWEAK_MAX_BYTES of it; undefined when missing or empty.
async function readTweakFile($: Engine, path: string, label: string): Promise<Tweak | undefined> {
  const st = await $.fs.stat(path).catch(() => undefined)
  if (!st || st.kind !== 'file') return undefined
  const cut = st.size > TWEAK_MAX_BYTES
  let raw = await $.fs.read(path, cut ? { length: TWEAK_MAX_BYTES } : {}).catch(() => undefined)
  if (typeof raw !== 'string') return undefined
  if (cut) raw = raw.slice(0, Math.max(raw.lastIndexOf('\n'), 0) || raw.length).replace(/\uFFFD$/, '')
  const t = parseTweak(label, raw)
  if (!t) return undefined
  if (cut) {
    t.notes.push(`${label} is ${Math.round(st.size / 1024)} KB; team-kit read only its first ${TWEAK_MAX_BYTES / 1024} KB and cut the rest.`)
  }
  return t
}

// Reads `<file>` from each tweak folder in order, plus notes about leftovers there.
// A missing or unreadable file is simply no tweak.
async function readTweaks($: Engine, file: string): Promise<{ tweaks: Tweak[]; notes: string[] }> {
  const tweaks: Tweak[] = []
  const notes: string[] = []
  for (const { dir, label } of await tweakDirs($)) {
    const t = await readTweakFile($, `${dir}/${file}`, `${label}/${file}`)
    if (t) { tweaks.push(t); notes.push(...t.notes) }
    // The Explorer role was renamed to Challenger: an old explorer.md is read by nobody.
    if ((file === 'lead.md' || file === 'challenger.md') && (await $.fs.exists(`${dir}/explorer.md`).catch(() => false))) {
      notes.push(`${label}/explorer.md is not read: the Explorer role was renamed to Challenger. Rename the file to challenger.md.`)
    }
  }
  return { tweaks, notes }
}

// The last `mode: replace` file wins as the base; additions after it are kept, earlier ones dropped.
function splitTweaks(tweaks: Tweak[]): { base?: Tweak; additions: Tweak[] } {
  let base: Tweak | undefined
  let additions: Tweak[] = []
  for (const t of tweaks) {
    if (t.replace) { base = t; additions = [] } else additions.push(t)
  }
  return { base, additions }
}

function additionsText(additions: Tweak[]): string {
  return additions.map((t) => `### From ${t.label}\n\n${t.text}`).join('\n\n')
}

function notesText(notes: string[]): string {
  return `## Notes from team-kit about these files\n\nTell the person, they may not know:\n${notes.map((n) => `- ${n}`).join('\n')}`
}

// Shows each tweak note once per session as a toast, so the person sees it too.
const toasted = new Set<string>()
function toastNotes($: Engine, notes: string[]): void {
  for (const n of notes) {
    if (toasted.has(n)) continue
    toasted.add(n)
    try { $.ui.toast(`team-kit: ${n}`, { timeoutMs: 15000 }) } catch { /* no screen */ }
    try { $.ui.log(`team-kit: ${n}`) } catch { /* no log */ }
  }
}

export const register: Register = (on) => {
  let lead: string | undefined

  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    // Not for teammates or --bare sessions: they have their own prompt.
    if (e.traits.includes('teammate') || e.traits.includes('bare')) return result
    if (lead === undefined) {
      const raw = await $.fs.read(`${$.plugin.root}/lead.md`)
      lead = (typeof raw === 'string' ? raw : '').split('{{root}}').join($.plugin.root)
    }
    let read: { tweaks: Tweak[]; notes: string[] } = { tweaks: [], notes: [] }
    try { read = await readTweaks($, 'lead.md') } catch { /* no tweaks */ }
    const { base, additions } = splitTweaks(read.tweaks)
    let text = base ? `${base.text}\n\n(These lead instructions come from ${base.label}, which replaces team-kit's own.)` : lead
    if (additions.length) {
      text += `\n\n## Additions from this team\n\nStanding instructions this team added to the lead's own, from their tweak files.\n\n${additionsText(additions)}`
    }
    if (read.notes.length) { text += `\n\n${notesText(read.notes)}`; toastNotes($, read.notes) }
    if (!text) return result
    return {
      sections: [...result.sections, { id: 'team-kit:lead', text, scope: 'session' as const }],
    }
  })

  // Adds the team's tweaks for a role to the task of each team-kit helper it starts.
  on('agent.spawn', async ($, e, next) => {
    const role = e.subagentType.startsWith('team-kit:') ? e.subagentType.slice('team-kit:'.length) : ''
    if (!/^[a-z][a-z0-9-]*$/.test(role) || e.resume || e.fork) return next(e)
    let read: { tweaks: Tweak[]; notes: string[] } = { tweaks: [], notes: [] }
    // A tweak that cannot be read must never stop a helper from starting.
    try { read = await readTweaks($, `${role}.md`) } catch { /* no tweaks */ }
    const { base, additions } = splitTweaks(read.tweaks)
    if (!base && !additions.length && !read.notes.length) return next(e)
    let block = '\n\n---\n\n# Standing instructions from this team\n\n' +
      `These are not part of the task above. They are this team's standing instructions for the ${role} role, ` +
      'added by team-kit from the team\'s own files.'
    if (base) {
      block += ` The first set replaces your role's built-in instructions: where they differ, these take precedence.\n\n` +
        `## Your role's instructions (from ${base.label})\n\n${base.text}`
    } else if (additions.length) {
      block += ' They add to your role\'s built-in instructions.'
    }
    if (additions.length) block += `\n\n## Additions from this team\n\n${additionsText(additions)}`
    if (read.notes.length) { block += `\n\n${notesText(read.notes)}`; toastNotes($, read.notes) }
    return next({ ...e, prompt: e.prompt + block })
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'team-chart',
      description: 'Open the team org chart for this session in your browser (team-chart stop ends it)',
      argumentHint: '[stop]',
      immediate: true,
    })
    await $.tool.register({
      name: 'show_in_chart',
      title: 'Show in org chart',
      description:
        "Choose what the team org chart page in the person's browser shows: 'lead' for the main conversation, " +
        "a role ('builder', 'breaker', ...: its most recent helper), a helper's id or words from its task, " +
        "or 'close' for the chart alone. Starts the page if it is not running and returns its link. " +
        'Use when the person asks to see or look at an agent, a chat or the chart.',
      inputSchema: {
        type: 'object',
        properties: { agent: { type: 'string', description: "'lead', 'close', a role, a helper id, or words from its task" } },
        required: ['agent'],
      },
      isDeferred: false,
      isConcurrencySafe: true,
    })
    await $.tool.register({
      name: 'chart_screenshot',
      title: 'Screenshot the org chart',
      description:
        "Takes a screenshot of the team org chart page as it is in the person's browser right now (the page draws " +
        'itself and sends the picture back) and returns the PNG file path; read that file to see it. For checking ' +
        'or debugging the page. Needs the page open in a browser.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
      isReadOnly: true,
    })
    return next(e)
  })

  on('tool.run', { tool: 'mcp__team-kit__chart_screenshot' }, async ($) => {
    const url = await ensureChart($)
    if (!url) return { deny: 'The org chart could not start (is python3 installed?).' }
    const res = await $.http.fetch(new URL('/api/snap', url).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    let answer: { ok?: boolean; file?: string; size?: string; error?: string } = {}
    try { answer = JSON.parse(res.text) } catch { /* left empty */ }
    if (!answer.ok) return { deny: answer.error ?? `The org chart answered ${res.status}.` }
    return { result: `Screenshot of the org chart (${answer.size ?? '?'} window): ${answer.file}` }
  })

  on('command.run', { command: 'team-chart' }, async ($, e) => {
    if (e.args.trim() === 'stop') {
      if (!chartStop) return { text: 'The org chart is not running.' }
      chartStop()
      chartStop = chartUrl = undefined
      return { text: 'Org chart stopped.' }
    }
    const url = await ensureChart($)
    if (!url) return { text: 'The org chart could not start (is python3 installed?).' }
    return { text: `Org chart: ${url}  (runs while this session is open; /team-chart stop ends it)` }
  })

  on('tool.run', { tool: 'mcp__team-kit__show_in_chart' }, async ($, e) => {
    const agent = String((e as unknown as { agent?: unknown }).agent ?? '')
    const url = await ensureChart($)
    if (!url) return { deny: 'The org chart could not start (is python3 installed?).' }
    const env = await $.process.hookEnv()
    const res = await $.http.fetch(new URL('/api/view', url).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent, session: env.CLAUDE_CODE_SESSION_ID }),
    })
    let answer: { ok?: boolean; showing?: string; error?: string } = {}
    try { answer = JSON.parse(res.text) } catch { /* left empty */ }
    if (!answer.ok) return { deny: answer.error ?? `The org chart answered ${res.status}.` }
    return { result: `The org chart now shows ${answer.showing}. Page: ${url}` }
  })
}
