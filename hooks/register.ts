import type { Engine, Register } from 'claude-code'

// 1. Adds the lead instructions (lead.md) to the end of the main session's system prompt.
// 2. /team-chart starts the org chart page (orgchart.py) for this session and gives its link.
// 3. The show_in_chart tool lets Claude choose what the open page shows.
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
    if (!lead) return result
    return {
      sections: [...result.sections, { id: 'team-kit:lead', text: lead, scope: 'session' as const }],
    }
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
