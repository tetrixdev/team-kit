#!/bin/bash
# tools/check.sh [plugin-dir] [--page|--quick]   Fast checks of the plugin, in seconds. Exit 0 = all pass.
#  TK_SKIP_VALIDATE=<reason> skips 3 (tools/wt.sh land sets it when no plugin file changed).
#  --quick: only 1, 2, the sleep hook, tools/test-call.py, tools/test-written.py and tools/test-open.py (about 0.5 s), for after each save of the page; tools/wt.sh land runs the full one.
#  1 orgchart.py compiles          2 every inline <script> in orgchart.html parses (node --check)
#  3 claude plugin validate (manifests, agents, skills, hooks/register.ts types); fails on TS errors
#    and on 'not type-checked' too (validate itself exits 0 on both). It runs on a copy without the
#    gitignored .claude-plugin/types/ that plugin-authoring generates: its claude-code-mcp holds every
#    connected MCP tool's input type, and with it TypeScript ran out of memory on register.ts after
#    7-14 s and the type check was silently skipped. Started first, in the background.
#  4 orgchart.py serves a frozen copy of a real session: every endpoint answers, and the
#    numbers agree with the files (helpers = meta files, timeline rows = helpers + lead, ...)
#    beside it tools/test-gpu.py (the nvidia-smi guard, with a fake one), tools/test-winload.py (the same for the Windows counters) and tools/test-pane.py: the side window (show_page): actions, reload, restart, sandbox
#    and tools/test-say.py: writing to Claude on the page: who may, at most once, restarts, what arrived
#    and tools/test-net.py: the speed test, against a local stand-in for the service
#    and tools/test-agents.py: agent types: what the page shows is what the hook gives; writes only from the page
#    and tools/test-projects.py: projects: which one a folder belongs to, the page against the hook, writes and undo
#    and tools/test-agents-page.mjs: undo per agent and scope, and saving an agent that another tab deleted
#    and tools/test-start.mjs: what a link or a click opens before the live connection stays open; code changed while loading
#    and tools/test-settings.mjs: Settings keeps every byte of the person's own lead.md
#  5 --page: the side window's reader in a browser (tools/test-pane.py --browser), and a screenshot of the page (the timeline) via tools/shot.mjs; fails on page errors or if
#    the page does not draw one lane header card per agent
# Fixture: $TK_FIXTURE (a folder shaped like ~/.claude/projects) or, made once, a copy of
# the local session with the most helpers, at ${TMPDIR:-/tmp}/team-kit-fixture. Delete it to refresh.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
PAGE=0; QUICK=0; ARG=; for a in "$@"; do if [ "$a" = --page ]; then PAGE=1; elif [ "$a" = --quick ]; then QUICK=1; else ARG=$a; fi; done
DIR=$(cd "${ARG:-$HERE/..}" 2>/dev/null && pwd) || { echo "no such plugin dir: $ARG"; exit 2; }
T0=$(date +%s%N); FAIL=0; W=$(mktemp -d)
ok()   { printf '  ok    %s\n' "$1"; }
bad()  { printf '  FAIL  %s\n' "$1"; FAIL=1; }
cleanup() { [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null; rm -rf "$W"; }
trap cleanup EXIT
# Never the real nvidia-smi in a check, nor its guard's real state: with a hung driver each one started stays forever.
# Nor a real PowerShell on Windows (TK_WINLOAD=0).
# Nor a real `claude -p /usage` per test server (fake/claude passes everything else on).
export PATH="$HERE/fake:$PATH" TK_GPU_DIR="$W/gpu" TK_WINLOAD=0
export TK_NO_OPEN=1   # never a tab in the person's browser

# 3 starts now, in the background (about 1.3 s), and is read after 2
VRC=skip
if [ $QUICK = 0 ] && [ -z "${TK_SKIP_VALIDATE:-}" ] && claude --version >/dev/null 2>&1; then
  mkdir "$W/p" && tar -C "$DIR" --exclude=./.git --exclude=./.claude-plugin/types -cf - . | tar -C "$W/p" -xf -
  ( cd "$W" && timeout 120 claude plugin validate "$W/p" > "$W/validate.out" 2>&1; echo $? > "$W/validate.rc" ) & VAL=$!
fi

# 1
if out=$(python3 -c 'import sys; compile(open(sys.argv[1]).read(), sys.argv[1], "exec")' "$DIR/orgchart.py" 2>&1); then ok "orgchart.py compiles"; else bad "orgchart.py: $out"; fi
# 2
python3 - "$DIR/orgchart.html" "$W" <<'PY'
import re, sys
html = open(sys.argv[1], encoding="utf-8").read()
for i, m in enumerate(re.finditer(r"<script(?![^>]*\bsrc=)([^>]*)>(.*?)</script>", html, re.S)):
    ext = ".mjs" if 'type="module"' in m.group(1) else ".js"
    # pad with newlines so node's line numbers match the html file
    open(f"{sys.argv[2]}/s{i}{ext}", "w").write("\n" * html[:m.start(2)].count("\n") + m.group(2))
PY
# One node for all of them (a node start per file cost 0.1-0.15 s each): classic scripts compile with
# vm.Script, which fails on the same errors as node --check (a let/const declared twice included);
# module blocks (.mjs) still go through node --check.
JS=$(grep -o '<script src="/static/js/[a-z]*\.js"' "$DIR/orgchart.html" | sed 's#.*"/##; s#"$##')
ARGS=(); n=0
for f in "$W"/s*.*js; do [ -e "$f" ] || continue; n=$((n+1)); ARGS+=("orgchart.html script (line numbers = html lines)=$f"); done
for f in $JS; do n=$((n+1)); [ -f "$DIR/$f" ] || { bad "orgchart.html loads $f, which does not exist"; continue; }; ARGS+=("$f=$DIR/$f"); done
if [ -n "$JS" ]; then (cd "$DIR" && cat $JS) > "$W/all.js"; ARGS+=("static/js together=$W/all.js"); fi
if [ ${#ARGS[@]} -gt 0 ]; then
  out=$(timeout 20 node - "${ARGS[@]}" 2>&1 <<'JSEOF'
const vm = require('node:vm'), fs = require('node:fs'), { execFileSync } = require('node:child_process')
for (const a of process.argv.slice(2)) {
  const i = a.lastIndexOf('='), label = a.slice(0, i), file = a.slice(i + 1)
  try {
    if (file.endsWith('.mjs')) execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
    else new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file })
  } catch (e) {
    const msg = e.stderr ? String(e.stderr) : `${file}:${(e.stack || '').match(/:(\d+)/)?.[1] ?? '?'}\n${e.name}: ${e.message}`
    console.log(`FAIL\t${label}\t${msg.split('\n').slice(0, 5).join(' | ')}`)
  }
}
JSEOF
)
  while IFS=$'\t' read -r tag label msg; do [ "$tag" = FAIL ] && bad "$label: $msg"; done <<<"$out"
fi
[ $n -gt 0 ] && [ $FAIL = 0 ] && ok "page scripts parse ($n: inline blocks and static/js)"
out=$(timeout 20 node "$HERE/test-sleep.mjs" 2>&1) && ok "sleep hook: $out" || bad "sleep hook: $(tr '\n' ' ' <<<"$out")"
out=$(timeout 10 python3 "$HERE/test-call.py" 2>&1) && ok "voice call: $out" || bad "voice call: $(tr '\n' ' ' <<<"$out")"
out=$(timeout 10 python3 "$HERE/test-written.py" 2>&1) && ok "thinking popup: $out" || bad "thinking popup: $(tr '\n' ' ' <<<"$out")"
out=$(timeout 10 python3 "$HERE/test-open.py" 2>&1) && ok "browser: $out" || bad "browser: $(tr '\n' ' ' <<<"$out")"
if [ $QUICK = 1 ]; then printf '%s in %.1fs (quick: no validate, no server)\n' "$([ $FAIL = 0 ] && echo PASS || echo FAIL)" "$(echo "($(date +%s%N)-$T0)/1000000000" | bc -l)"; exit $FAIL; fi
# the fixture, and the side window's test on it: it runs beside 3 and 4 and is read at the end
FX=${TK_FIXTURE:-${TMPDIR:-/tmp}/team-kit-fixture}
if [ ! -d "$FX" ]; then
  src=$(ls ~/.claude/projects/*/*/subagents/agent-*.meta.json 2>/dev/null | xargs -r -n1 dirname | uniq -c | sort -rn | awk 'NR==1{print $2"/x"}')
  [ -n "$src" ] || { bad "no fixture: set TK_FIXTURE or run a session with helpers first"; exit 1; }
  sd=$(dirname "$(dirname "$src")"); proj=$(basename "$(dirname "$sd")")
  mkdir -p "$FX/$proj/$(basename "$sd")" && cp "$sd.jsonl" "$FX/$proj/" && cp -r "$sd/subagents" "$FX/$proj/$(basename "$sd")/"
  echo "  note  fixture made: frozen copy of session $(basename "$sd") in $FX"
fi
timeout 180 python3 "$HERE/test-gpu.py" "$DIR" > "$W/gpu.out" 2>&1 & GPUT=$!
timeout 30 node "$HERE/test-settings.mjs" "$DIR" > "$W/set.out" 2>&1 & SETT=$!
timeout 30 node "$HERE/test-stop.mjs" "$DIR" > "$W/stop.out" 2>&1 & STOPT=$!
timeout 30 python3 "$DIR/tools/test-winload.py" > "$W/win.out" 2>&1 & WINT=$!
timeout 40 python3 "$HERE/test-pane.py" "$FX" "$DIR" > "$W/pane.out" 2>/dev/null & PANE=$!
timeout 40 python3 "$HERE/test-say.py" "$DIR" > "$W/say.out" 2>&1 & SAYT=$!
timeout 40 python3 "$HERE/test-net.py" "$FX" "$DIR" > "$W/net.out" 2>&1 & NET=$!
timeout 40 python3 "$HERE/test-agents.py" "$DIR" > "$W/agents.out" 2>&1 & AGT=$!
timeout 60 python3 "$HERE/test-projects.py" "$DIR" > "$W/projects.out" 2>&1 & PRJ=$!
timeout 30 node "$HERE/test-agents-page.mjs" "$DIR" > "$W/agp.out" 2>&1 & AGP=$!
timeout 30 node "$HERE/test-start.mjs" "$DIR" > "$W/start.out" 2>&1 & STARTT=$!
# 3
if [ -n "${VAL:-}" ]; then
  wait $VAL; rc=$(cat "$W/validate.rc"); out=$(sed "s#$W/p#$DIR#g" "$W/validate.out")
  if [ "$rc" = 0 ] && grep -q '✔ Validation passed' <<<"$out" && ! grep -qE 'error TS[0-9]+|not type-checked' <<<"$out"; then ok "claude plugin validate"
    # name each agent/skill/command file that has warnings (validate passes with them)
    awk '/^Validating (agent|skill|command)/{f=$NF} /^⚠ Found/{if(f)print "  warn  " f ": " $0} /^Validating/{if($0!~/agent|skill|command/)f=""}' <<<"$out"
  else bad "claude plugin validate (rc $rc):"; grep -E '✘ Valid|error|TS[0-9]|not type-checked|❯' <<<"$out" | grep -v LICENSE | head -15 | sed 's/^/        /'; fi
elif [ -n "${TK_SKIP_VALIDATE:-}" ]; then echo "  skip  claude plugin validate ($TK_SKIP_VALIDATE)"
else echo "  skip  claude plugin validate (claude not on PATH)"; fi
# 4
SJ=$(ls -t "$FX"/*/*.jsonl | head -1); SID=$(basename "$SJ" .jsonl)
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
TEAM_CHART_PROJECTS="$FX" python3 -I "$DIR/orgchart.py" "$SID" --port "$PORT" > "$W/srv.log" 2>&1 & SRV=$!
for i in $(seq 100); do grep -q 'http://127.0.0.1:' "$W/srv.log" && break; kill -0 $SRV 2>/dev/null || break; sleep 0.05; done
URL=$(grep -o 'http://127.0.0.1:[0-9]*' "$W/srv.log" | head -1)
if [ -z "$URL" ]; then bad "orgchart.py did not start: $(tail -5 "$W/srv.log")"; else
  if out=$(python3 - "$URL" "$SID" "$(dirname "$SJ")/$SID/subagents" "$DIR" 2>&1 <<'PY'
import json, sys, glob, os, urllib.request
base, sid, sub = sys.argv[1:4]
def get(p, raw=False):
    with urllib.request.urlopen(f"{base}{p}", timeout=20) as r:
        b = r.read(); return b if raw else json.loads(b)
errs = []
def need(c, m):
    if not c: errs.append(m)
page = get("/", True).decode()
need("<script" in page and "</html>" in page.lower(), "/ is not the page")
import re
src = re.findall(r'<script src="/static/js/([a-z]+\.js)">', open(os.path.join(sys.argv[4], "orgchart.html")).read())
need(src and [m for m in re.findall(r"//# sourceURL=/static/js/([a-z]+\.js)\n</script>", page)] == src and '<style id="pagecss">' in page and "/static/orgchart.css\"" not in page.split("<body>")[0], "/ does not carry all its scripts and its stylesheet")
need(len(re.findall(r"<script\b", page, re.I)) == len(src) == len(re.findall(r"</script", page, re.I)), "/: a script's own text opens or closes a script element")
part = {d["part"]: d["data"] for d in map(json.loads, get(f"/api/first?id={sid}&window=3600", True).splitlines())}
need(sorted(part) == sorted("sessions icons session timeline conversation usage resources strips".split()), f"/api/first: parts {sorted(part)}")
now = get(f"/api/timeline?id={sid}&window=3600")
need([a["id"] for a in part["timeline"]["agents"]] == [a["id"] for a in now["agents"]] and len(part["session"]["helpers"]) == len(now["agents"]) - 1, "/api/first: not what /api/timeline and /api/session say")
need([d["part"] for d in map(json.loads, get("/api/first?id=none&window=3600", True).splitlines())] == ["sessions", "icons", "resources", "session", "timeline"], "/api/first of an unknown session: only what there is to say")
need(any(s["id"] == sid for s in get("/api/sessions")), "/api/sessions misses the fixture session")
s = get(f"/api/session?id={sid}")
metas = glob.glob(os.path.join(sub, "agent-*.meta.json"))
need(len(s.get("helpers", [])) == len(metas), f"/api/session: {len(s.get('helpers', []))} helpers, {len(metas)} meta files")
need(s.get("lead", {}).get("steps", 0) > 0, "/api/session: lead has no steps")
need(len(s.get("roles", [])) > 0, "/api/session: no roles")
t = get(f"/api/timeline?id={sid}&window=0")
need(len(t.get("agents", [])) == len(metas) + 1, f"/api/timeline window=0: {len(t.get('agents', []))} rows, want {len(metas) + 1}")
t = get(f"/api/timeline?id={sid}&window=3600")  # rows depend on the clock: only check it answers
need(len(t.get("agents", [])) <= len(metas) + 1, "/api/timeline window=3600: more rows than agents")
from concurrent.futures import ThreadPoolExecutor  # the server is threaded: ask side by side
agents = ["lead"] + [h["id"] for h in s.get("helpers", [])]
roles = ["lead"] + [r["name"] for r in s.get("roles", [])]
with ThreadPoolExecutor(8) as ex:
    convs = list(ex.map(lambda a: get(f"/api/conversation?id={sid}&agent={a}"), agents))
    prompts = list(ex.map(lambda r: get(f"/api/prompt?id={sid}&role={r}"), roles))
for a, c in zip(agents, convs):
    need(isinstance(c, dict) and c.get("items"), f"/api/conversation agent={a}: no items")
for r, p in zip(roles, prompts):
    need(isinstance(p, dict) and p.get("text"), f"/api/prompt role={r}: no text")
ev = urllib.request.urlopen(f"{base}/api/events?id={sid}", timeout=10)
first = ev.read1(200).decode(); ev.close()
need(first.startswith("event: "), f"/api/events: starts {first[:40]!r}")
print(f"{len(metas)} helpers, {len(s.get('roles', []))} roles")
if errs:
    print("\n".join(errs), file=sys.stderr); sys.exit(1)
PY
  ); then ok "orgchart.py serves the fixture: $out"; else bad "endpoints:"; sed 's/^/        /' <<<"$out" | tail -15; fi
  grep -i 'traceback\|error' "$W/srv.log" | head -5 | sed 's/^/        server: /'
  grep -qi traceback "$W/srv.log" && bad "server printed a traceback"
  if wait $PANE; then ok "side window: $(cat "$W/pane.out")"; else bad "side window (tools/test-pane.py):"; sed 's/^/        /' "$W/pane.out" | head -15; fi
  if wait $SAYT; then ok "writing to Claude: $(cat "$W/say.out")"; else bad "writing to Claude (tools/test-say.py):"; sed 's/^/        /' "$W/say.out" | tail -15; fi
  if wait $NET; then ok "speed test: $(cat "$W/net.out")"; else bad "speed test (tools/test-net.py):"; sed 's/^/        /' "$W/net.out" | tail -15; fi
  # 5
  if [ $PAGE = 1 ]; then
    if out=$(timeout 90 python3 "$HERE/test-pane.py" "$FX" "$DIR" --browser 2>/dev/null); then ok "side window in a browser: $out"; else bad "side window in a browser (tools/test-pane.py --browser):"; sed 's/^/        /' <<<"$out" | head -30; fi
    NH=$(ls "$(dirname "$SJ")/$SID/subagents/"agent-*.meta.json | wc -l); WANT=$((NH + 1))
    for v in timeline; do
      X="document.querySelectorAll('#tllabels > *').length === $WANT"
      out=$(timeout 60 node "$HERE/shot.mjs" "$URL/?id=$SID&win=0" "${TMPDIR:-/tmp}/team-kit-check-$v.png" --expect "$X" 2>&1); rc=$?
      if [ $rc = 0 ] && ! grep -q 'page error' <<<"$out"; then ok "page $v ($WANT agents drawn): $out"; else bad "page $v, want $WANT agents drawn: $out"; fi
    done
  fi
fi
if wait $GPUT; then ok "nvidia-smi guard: $(cat "$W/gpu.out")"; else bad "nvidia-smi guard (tools/test-gpu.py):"; sed 's/^/        /' "$W/gpu.out" | tail -15; fi
if wait $AGT; then ok "agent types: $(cat "$W/agents.out")"; else bad "agent types (tools/test-agents.py):"; cut -c1-400 "$W/agents.out" | sed 's/^/        /' | tail -15; fi
if wait $PRJ; then ok "projects: $(cat "$W/projects.out")"; else bad "projects (tools/test-projects.py):"; cut -c1-400 "$W/projects.out" | sed 's/^/        /' | tail -15; fi
if wait $AGP; then ok "agents page: $(cat "$W/agp.out")"; else bad "agents page (tools/test-agents-page.mjs):"; sed 's/^/        /' "$W/agp.out" | head -15; fi
if wait $STARTT; then ok "page start: $(cat "$W/start.out")"; else bad "page start (tools/test-start.mjs):"; sed 's/^/        /' "$W/start.out" | head -15; fi
if wait $SETT; then ok "settings: $(cat "$W/set.out")"; else bad "settings (tools/test-settings.mjs):"; sed 's/^/        /' "$W/set.out" | head -15; fi
if wait $STOPT; then ok "server stop and start: $(cat "$W/stop.out")"; else bad "server stop and start (tools/test-stop.mjs):"; sed "s/^/        /" "$W/stop.out" | head -15; fi
if wait $WINT; then ok "winload guard: $(cat "$W/win.out")"; else bad "winload guard (tools/test-winload.py):"; sed 's/^/        /' "$W/win.out" | tail -15; fi
printf '%s in %.1fs\n' "$([ $FAIL = 0 ] && echo PASS || echo FAIL)" "$(echo "($(date +%s%N)-$T0)/1000000000" | bc -l)"
exit $FAIL
