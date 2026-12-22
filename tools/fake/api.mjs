// node tools/fake/api.mjs <log.jsonl>   A stand-in for the Claude API, for tests of a real interactive session
// without a login or cost. Prints its port. Each request goes to the log, one JSON a line.
// What the last words of the person ask for: "RUN <s>" = a Bash call that takes <s> seconds, then an answer;
// "ASK" = a Bash call that needs the person's permission; "SLOW <s>" = an answer after <s> seconds; else an answer at once.
import http from 'node:http'
import { appendFileSync } from 'node:fs'
const log = process.argv[2]
let n = 0
const srv = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => raw += d)
  req.on('end', async () => {
    let b = {}
    try { b = JSON.parse(raw) } catch { /* no body */ }
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ input_tokens: 10, data: [] }))
    }
    const main = (b.tools ?? []).length > 3
    if (log) appendFileSync(log, JSON.stringify({ t: Date.now(), main, messages: b.messages }) + '\n')
    const last = b.messages?.at(-1), blocks = typeof last?.content === 'string' ? [{ type: 'text', text: last.content }] : last?.content ?? []
    const said = blocks.slice(blocks.findLastIndex((x) => x.type === 'tool_result') + 1).filter((x) => x.type === 'text').map((x) => x.text).join('\n')  // after an interrupted call its result stands before the new words
    const ask = main && /ASK/.test(said), run = ask || (main && /RUN (\d+)/.exec(said)), slow = main && /SLOW (\d+)/.exec(said), id = ++n
    if (slow) await new Promise((r) => setTimeout(r, slow[1] * 1000))
    const block = run ? { type: 'tool_use', id: `toolu_fake${Date.now()}${id}`, name: 'Bash', input: {} } : { type: 'text', text: '' }
    const delta = run ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: ask ? 'touch asked.txt' : `python3 -c "import time; time.sleep(${run[1]})"`, description: 'Work for a while' }) } : { type: 'text_delta', text: `Answer ${id}.` }
    const use = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    const msg = { id: `msg_fake${id}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: use }
    if (!b.stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ ...msg, content: [{ type: 'text', text: `Answer ${id}.` }], stop_reason: 'end_turn' }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const e of [{ type: 'message_start', message: msg }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: run ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  })
})
srv.listen(0, '127.0.0.1', () => console.log(srv.address().port))
