// Cases for the sleep hook in hooks/register.ts (longLeadingSleep): which Bash commands it refuses.
// The function is cut out of register.ts and run with Node's own TypeScript type stripping.
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = readFileSync(new URL('../hooks/register.ts', import.meta.url), 'utf8')
const m = /^function longLeadingSleep[\s\S]*?^}/m.exec(src)
if (!m) { console.log('FAIL: longLeadingSleep not found in hooks/register.ts'); process.exit(1) }
const longLeadingSleep = new Function(stripTypeScriptTypes(m[0]) + '\nreturn longLeadingSleep')()
const cases = [  // [command, seconds refused or undefined]
  ['sleep 100; cat out', 100], ['sleep 60 && ls', 60], ['sleep 2m; ls', 120], ['sleep 1h', 3600],
  ['cd /x && sleep 30 && ls', 30], ['cd /x; sleep 12\necho done', 12], ['sleep 30 || true', 30],
  ['sleep 5; ls', undefined], ['sleep 9.5 && ls', undefined], ['sleep 30 &', undefined],
  ['sleep 30 & echo started', undefined], ['until test -f x; do sleep 30; done', undefined],
  ['echo "sleep 30; x"', undefined], ['ls; sleep 30', undefined],
  // the whole "sleep && cmd" list runs in the background: nothing waits
  ['sleep 30 && cmd &', undefined], ['sleep 30 && cmd arg | tee log &  ', undefined],
  ['cd /x && sleep 30 && cmd &', undefined], ['sleep 30 || cmd &', undefined],
  // these still wait in front
  ['sleep 30; cmd &', 30], ['sleep 30 && a; b &', 30], ['sleep 30 && a\nb &', 30], ['sleep 30 && a && b', 30],
  ['sleep 30 && a &&', 30],
]
let bad = 0
for (const [cmd, want] of cases) {
  const got = longLeadingSleep(cmd)
  if (got !== want) { bad++; console.log(`FAIL ${JSON.stringify(cmd)}: got ${got}, want ${want}`) }
}
console.log(bad ? `FAIL ${bad} of ${cases.length} sleep cases` : `${cases.length} sleep cases`)
process.exit(bad ? 1 : 0)
