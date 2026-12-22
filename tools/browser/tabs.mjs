// node tools/browser/tabs.mjs   Tabs that stay open, driven by JSON lines, for a test in any language. shot.mjs drops a tab after a probe.
// {"tab": "a", "url": "..."} opens it; {"tab": "a", "js": "..."} runs the body of an async function and answers its value;
// {"tab": "a", "reload": true}; {"tab": "a", "text": "...", "enter": true}: real typing;
// {"tab": "a", "click": [x, y]}, "move": [x, y], "keys": "...", "pace": ms between keys: real mouse and keys. One line back for each: {"value"} or {"error"}.
// Uses the warm browser of shot.mjs (started when it isn't there). A tab opened again under the same name replaces the old one;
// {"tab": "a", "close": true} closes it; all close when standard input ends. A stopped browser answers {"error": why} and ends this.
import { createInterface } from 'node:readline'
import { warm } from './open.mjs'
const ws = await warm({ gone: (why) => { console.log(JSON.stringify({ error: why })); process.exit(1) } })
let id = 0; const waits = new Map(), tabs = new Map(), contexts = new Map()
const close = async (name) => { const c = contexts.get(name); tabs.delete(name); contexts.delete(name); if (c) await send('Target.disposeBrowserContext', { browserContextId: c }) }
ws.onmessage = (m) => { const d = JSON.parse(m.data), w = d.id && waits.get(d.id); if (w) { waits.delete(d.id); d.error ? w[1](Error(d.error.message)) : w[0](d.result) } }
const send = (method, params = {}, sessionId) => new Promise((a, b) => { waits.set(++id, [a, b]); ws.send(JSON.stringify({ id, method, params, sessionId })) })
const run = async (s, js) => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}\n})()`, awaitPromise: true, returnByValue: true }, s)
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value }
const ready = async (s) => { for (let i = 0; i < 200; i++) { try { if (await run(s, 'return document.readyState === "complete" && !window.__old')) return } catch { /* between two pages */ } await new Promise((r) => setTimeout(r, 40)) } throw Error('the page did not load') }
for await (const line of createInterface({ input: process.stdin })) {
  let out
  try {
    const q = JSON.parse(line)
    if (q.url || q.close) await close(q.tab)
    if (q.url) {
      const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true }); contexts.set(q.tab, browserContextId)
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }); tabs.set(q.tab, sessionId)
      await send('Emulation.setDeviceMetricsOverride', { width: q.width ?? 1270, height: q.height ?? 1000, deviceScaleFactor: 1, mobile: false }, sessionId)
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId)
      await send('Page.navigate', { url: q.url }, sessionId); await run(sessionId, 'return 1').catch(() => {})
      await new Promise((r) => setTimeout(r, 200)); await ready(sessionId)
    }
    const s = tabs.get(q.tab)
    if (q.reload) { await run(s, 'window.__old = 1'); await send('Page.reload', {}, s); await ready(s) }
    if (q.move) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.move[0], y: q.move[1] }, s)
    if (q.click) for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: q.click[0], y: q.click[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, s)
    for (const c of q.keys ?? '') { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: c, text: type === 'keyDown' ? c : undefined }, s); await new Promise((r) => setTimeout(r, q.pace ?? 100)) }
    if (q.text) await send('Input.insertText', { text: q.text }, s)
    if (q.enter) for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', text: type === 'keyDown' ? '\r' : undefined, windowsVirtualKeyCode: 13 }, s)
    out = { value: q.js ? await run(s, q.js) ?? null : null }
  } catch (e) { out = { error: String(e).slice(0, 400) } }
  console.log(JSON.stringify(out))
}
ws.close()
