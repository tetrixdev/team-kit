#!/bin/bash
# tools/check.sh [plugin-dir] [--page|--quick]   Fast checks of the plugin, in seconds. Exit 0 = all pass.
#  --quick: only 1 and 2 (about 0.5 s), for after each save of the page; tools/wt.sh land runs the full one.
#  1 orgchart.py compiles          2 every inline <script> in orgchart.html parses (node --check)
#  3 claude plugin validate (manifests, agents, skills, hooks/register.ts types); fails on TS errors
#    and on 'not type-checked' too (validate itself exits 0 on both). It runs on a copy without the
#    gitignored .claude-plugin/types/ that plugin-authoring generates: its claude-code-mcp holds every
#    connected MCP tool's input type, and with it TypeScript ran out of memory on register.ts after
#    7-14 s and the type check was silently skipped. Started first, in the background.
#  4 orgchart.py serves a frozen copy of a real session: every endpoint answers, and the
#    numbers agree with the files (helpers = meta files, timeline rows = helpers + lead, ...)
#  5 --page: screenshots of chart and timeline via tools/shot.mjs; fails on page errors or if
#    the page does not draw one card / one timeline row per agent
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

# 3 starts now, in the background (about 1.3 s), and is read after 2
VRC=skip
if [ $QUICK = 0 ] && command -v claude >/dev/null; then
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
n=0; for f in "$W"/s*.*js; do [ -e "$f" ] || continue; n=$((n+1)); if out=$(timeout 20 node --check "$f" 2>&1); then :; else bad "orgchart.html script (line numbers = html lines): $(echo "$out" | head -5)"; fi; done
# The page's scripts (static/js, classic scripts sharing one scope): each parses, and so do all of
# them together in the order orgchart.html loads them (a name declared twice fails there).
JS=$(grep -o '<script src="/static/js/[a-z]*\.js"' "$DIR/orgchart.html" | sed 's#.*"/##; s#"$##')
for f in $JS; do n=$((n+1)); [ -f "$DIR/$f" ] || { bad "orgchart.html loads $f, which does not exist"; continue; }
  if ! out=$(timeout 20 node --check "$DIR/$f" 2>&1); then bad "$f: $(echo "$out" | head -5)"; fi; done
if [ -n "$JS" ]; then (cd "$DIR" && cat $JS) > "$W/all.js"; if ! out=$(timeout 20 node --check "$W/all.js" 2>&1); then bad "static/js together: $(echo "$out" | head -5)"; fi; fi
[ $n -gt 0 ] && [ $FAIL = 0 ] && ok "page scripts parse ($n: inline blocks and static/js)"
if [ $QUICK = 1 ]; then printf '%s in %.1fs (quick: no validate, no server)\n' "$([ $FAIL = 0 ] && echo PASS || echo FAIL)" "$(echo "($(date +%s%N)-$T0)/1000000000" | bc -l)"; exit $FAIL; fi
# 3
if [ -n "${VAL:-}" ]; then
  wait $VAL; rc=$(cat "$W/validate.rc"); out=$(sed "s#$W/p#$DIR#g" "$W/validate.out")
  if [ "$rc" = 0 ] && grep -q '✔ Validation passed' <<<"$out" && ! grep -qE 'error TS[0-9]+|not type-checked' <<<"$out"; then ok "claude plugin validate"
    # name each agent/skill/command file that has warnings (validate passes with them)
    awk '/^Validating (agent|skill|command)/{f=$NF} /^⚠ Found/{if(f)print "  warn  " f ": " $0} /^Validating/{if($0!~/agent|skill|command/)f=""}' <<<"$out"
  else bad "claude plugin validate (rc $rc):"; grep -E '✘ Valid|error|TS[0-9]|not type-checked|❯' <<<"$out" | grep -v LICENSE | head -15 | sed 's/^/        /'; fi
else echo "  skip  claude plugin validate (claude not on PATH)"; fi
# 4
FX=${TK_FIXTURE:-${TMPDIR:-/tmp}/team-kit-fixture}
if [ ! -d "$FX" ]; then
  src=$(ls ~/.claude/projects/*/*/subagents/agent-*.meta.json 2>/dev/null | xargs -r -n1 dirname | uniq -c | sort -rn | awk 'NR==1{print $2"/x"}')
  [ -n "$src" ] || { bad "no fixture: set TK_FIXTURE or run a session with helpers first"; exit 1; }
  sd=$(dirname "$(dirname "$src")"); proj=$(basename "$(dirname "$sd")")
  mkdir -p "$FX/$proj/$(basename "$sd")" && cp "$sd.jsonl" "$FX/$proj/" && cp -r "$sd/subagents" "$FX/$proj/$(basename "$sd")/"
  echo "  note  fixture made: frozen copy of session $(basename "$sd") in $FX"
fi
SJ=$(ls -t "$FX"/*/*.jsonl | head -1); SID=$(basename "$SJ" .jsonl)
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
TEAM_CHART_PROJECTS="$FX" python3 -I "$DIR/orgchart.py" "$SID" --port "$PORT" > "$W/srv.log" 2>&1 & SRV=$!
for i in $(seq 100); do grep -q 'http://127.0.0.1:' "$W/srv.log" && break; kill -0 $SRV 2>/dev/null || break; sleep 0.05; done
URL=$(grep -o 'http://127.0.0.1:[0-9]*' "$W/srv.log" | head -1)
if [ -z "$URL" ]; then bad "orgchart.py did not start: $(tail -5 "$W/srv.log")"; else
  if out=$(python3 - "$URL" "$SID" "$(dirname "$SJ")/$SID/subagents" <<'PY'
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
for a in ["lead"] + [h["id"] for h in s.get("helpers", [])]:
    c = get(f"/api/conversation?id={sid}&agent={a}")
    need(isinstance(c, dict) and c.get("items"), f"/api/conversation agent={a}: no items")
for r in ["lead"] + [r["name"] for r in s.get("roles", [])]:
    p = get(f"/api/prompt?id={sid}&role={r}")
    need(isinstance(p, dict) and p.get("text"), f"/api/prompt role={r}: no text")
ev = urllib.request.urlopen(f"{base}/api/events?id={sid}", timeout=10)
first = ev.read1(200).decode(); ev.close()
need(first.startswith("event: "), f"/api/events: starts {first[:40]!r}")
print(f"{len(metas)} helpers, {len(s.get('roles', []))} roles")
if errs:
    print("\n".join(errs), file=sys.stderr); sys.exit(1)
PY
  2>&1); then ok "orgchart.py serves the fixture: $out"; else bad "endpoints:"; sed 's/^/        /' <<<"$out" | tail -15; fi
  grep -i 'traceback\|error' "$W/srv.log" | head -5 | sed 's/^/        server: /'
  grep -qi traceback "$W/srv.log" && bad "server printed a traceback"
  # 5
  if [ $PAGE = 1 ]; then
    NH=$(ls "$(dirname "$SJ")/$SID/subagents/"agent-*.meta.json | wc -l); WANT=$((NH + 1))
    for v in chart timeline; do
      if [ $v = chart ]; then X="document.querySelectorAll('#chart .card[data-agent]').length === $WANT"; else X="document.querySelectorAll('#tllabels > *').length === $WANT"; fi
      out=$(timeout 60 node "$HERE/shot.mjs" "$URL/?id=$SID&view=$v&win=0" "${TMPDIR:-/tmp}/team-kit-check-$v.png" --expect "$X" 2>&1); rc=$?
      if [ $rc = 0 ] && ! grep -q 'page error' <<<"$out"; then ok "page $v ($WANT agents drawn): $out"; else bad "page $v, want $WANT agents drawn: $out"; fi
    done
  fi
fi
printf '%s in %.1fs\n' "$([ $FAIL = 0 ] && echo PASS || echo FAIL)" "$(echo "($(date +%s%N)-$T0)/1000000000" | bc -l)"
exit $FAIL
