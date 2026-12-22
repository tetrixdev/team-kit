#!/bin/bash
# tools/wt.sh: one git worktree per helper, so several Builders work at once without touching
# each other's files, and the shared folder (the one the running plugin and the page on 8765 load
# from) only ever changes by a fast-forward of checked commits.
#
#   tools/wt.sh new <name>          worktree ../team-kit-wt/<name> on branch wt/<name>, from dev,
#                                   and a scratch folder of its own (printed) for probes and pictures;
#                                   it stays after rm, so pictures named in a report still open
#   tools/wt.sh serve <name> [sid]  its own page server for a session (default: the newest), on a
#                                   port of its own (8820-8899); prints the URL; live reload works there
#   tools/wt.sh land <name>         rebase on origin/dev, tools/check.sh, fast-forward dev in the
#                                   shared folder, push. One landing at a time (lock). Exit 0 = landed
#   tools/wt.sh rm <name>           stop its server, remove the worktree and the branch (if landed)
#   tools/wt.sh ls                  worktrees, branches, servers
#   tools/wt.sh release [--yes]     ONLY AFTER THE PERSON'S YES. People install from main; work lands on dev.
#                                   Alone: shows the commits on dev that main does not have, changes nothing.
#                                   --yes: runs the full check on origin/dev, then fast-forwards main to it
#                                   and pushes; refuses if that is no fast-forward or the check fails.
#                                   Leaves the shared folder's checkout (dev) alone
set -u
ROOT=$(cd "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)   # the shared folder
WTROOT=${TK_WT_ROOT:-$(dirname "$ROOT")/team-kit-wt}
DEV=dev; REL=main   # work lands on DEV; REL is what people install and moves only by release --yes
cmd=${1:-ls}; name=${2:-}
die() { echo "wt: $*" >&2; exit 1; }
need() { [ -n "$name" ] || die "usage: tools/wt.sh $cmd <name>"; [[ $name =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "name: a-z, 0-9, -"; }
lock() { exec 9> "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)/team-kit-land.lock"
  flock -w 120 9 || die "another landing holds the lock for 2 min"; }
D=$WTROOT/$name

case $cmd in
new)
  need; [ -e "$D" ] && die "$D exists"
  git -C "$ROOT" fetch -q origin 2>/dev/null
  git -C "$ROOT" worktree add -q "$D" -b "wt/$name" "$DEV" || exit 1
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/team-kit-$name-XXXX")
  echo "$D (branch wt/$name). Edit there; land with: tools/wt.sh land $name"
  echo "scratch folder, yours alone (never the session's shared one): $scratch" ;;
serve)
  need; [ -d "$D" ] || die "no worktree $D"
  sid=${3:-$(ls -t ~/.claude/projects/*/*.jsonl 2>/dev/null | head -1 | xargs -r basename | sed 's/\.jsonl$//')}
  [ -n "$sid" ] || die "no session found"
  answers() { curl -s -o /dev/null -m 1 "$1/api/whoami"; }
  if [ -f "$D/.wt-server" ] && read -r url pid _ < "$D/.wt-server" && kill -0 "$pid" 2>/dev/null; then
    answers "$url" && { echo "$url/?id=$sid"; exit 0; }
    # alive but not answering: stopping (after a SIGTERM, say). Wait for it to go, then start anew.
    for i in $(seq 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    kill -0 "$pid" 2>/dev/null && die "the old server (pid $pid, $url) is still running but does not answer; stop it (kill $pid) and serve again"
  fi
  port=$((8820 + $(printf '%s' "$name" | cksum | cut -d' ' -f1) % 80))
  # reuse this worktree's last port, so an open tab's link survives a restart
  [ -f "$D/.wt-port" ] && read -r last < "$D/.wt-port" && [ "$last" -ge 8820 ] 2>/dev/null && [ "$last" -le 8899 ] && port=$last
  # taken = something listens there; TIME_WAIT leftovers do not count (SO_REUSEADDR, as the server binds)
  free() { python3 -c 'import socket,sys; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(("127.0.0.1",int(sys.argv[1])))' "$1" 2>/dev/null; }
  for i in $(seq 80); do free $port && break; port=$((8820 + (port - 8819) % 80)); done
  log=$D/.wt-server.log
  ( cd "$D" && TK_NO_OPEN=1 exec python3 -I orgchart.py "$sid" --port "$port" ) < /dev/null > "$log" 2>&1 &
  pid=$!
  for i in $(seq 100); do grep -q 'http://127.0.0.1:' "$log" && break; kill -0 $pid 2>/dev/null || break; sleep 0.05; done
  url=$(grep -o 'http://127.0.0.1:[0-9]*' "$log" | head -1)
  [ -n "$url" ] || die "server did not start: $(tail -3 "$log")"
  owner=$(ss -ltnp 2>/dev/null | grep "127.0.0.1:$port " | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  echo "${url##*:}" > "$D/.wt-port"
  echo "$url ${owner:-$pid} $sid" > "$D/.wt-server"   # the process that listens: that is the one rm stops
  for i in $(seq 30); do answers "$url" && break; sleep 0.1; done
  answers "$url" || die "the server on $url started but does not answer within 3 s: $(tail -3 "$log")"
  echo "$url/?id=$sid" ;;
land)
  need; [ -d "$D" ] || die "no worktree $D"
  [ -z "$(git -C "$D" status --porcelain --untracked-files=no)" ] || die "commit first (uncommitted changes in $D)"
  lock
  [ "$(git -C "$ROOT" symbolic-ref -q --short HEAD)" = "$DEV" ] || die "$ROOT is not on $DEV; nothing landed"
  t0=$(date +%s%N); ck=$(mktemp)
  # The full check runs while the fetch goes; it runs again only if the rebase changed the tree.
  # Validate (2 s) only when a file it reads changed: hooks, agents, skills, commands, manifests, lead.md.
  check() {
    local skip="no plugin file changed since $DEV"
    git -C "$D" diff --name-only "$DEV" HEAD | grep -qE '^(hooks/|agents/|skills/|commands/|\.claude-plugin/|lead\.md$)' && skip=
    TK_SKIP_VALIDATE=$skip "$D/tools/check.sh" "$D" > "$ck" 2>&1
  }
  tree=$(git -C "$D" rev-parse 'HEAD^{tree}')
  check & cpid=$!
  git -C "$D" fetch -q origin || { wait $cpid; die "fetch failed"; }
  if ! git -C "$D" rebase -q "origin/$DEV" > /dev/null 2>&1; then
    # Never leave the worktree mid-rebase: its page server would serve files with conflict markers.
    wait $cpid; bad=$(git -C "$D" diff --name-only --diff-filter=U | tr '\n' ' ')
    git -C "$D" rebase --abort 2>/dev/null
    die "rebase on origin/$DEV conflicts in: ${bad:-?}. Rebase undone, nothing landed, $D is as before. Resolve by hand: git -C $D rebase origin/$DEV, fix those files, git rebase --continue, check, then land again"
  fi
  wait $cpid; rc=$?
  if [ "$(git -C "$D" rev-parse 'HEAD^{tree}')" != "$tree" ]; then check; rc=$?; fi
  [ $rc = 0 ] || { grep -v '^ *❯' "$ck" | tail -8; rm -f "$ck"; die "check.sh failed; nothing landed"; }
  grep -q '^  skip  claude plugin validate' "$ck" && echo "(validate skipped: no plugin file changed)"
  rm -f "$ck"
  git -C "$ROOT" merge -q --ff-only "wt/$name" 2>&1 || die "$DEV in $ROOT cannot fast-forward (local commits there or a file in the way); nothing pushed"
  git -C "$ROOT" push -q origin "$DEV" || die "push failed ($DEV in $ROOT is updated)"
  printf 'landed wt/%s on dev as %s in %.1fs\n' "$name" "$(git -C "$ROOT" log --oneline -1 | cut -c1-80)" "$(echo "($(date +%s%N)-$t0)/1000000000" | bc -l)" ;;
rm)
  need
  if [ -f "$D/.wt-server" ]; then read -r _ pid _ < "$D/.wt-server"; kill "$pid" 2>/dev/null; fi
  rm -f "$D/.wt-server" "$D/.wt-server.log"
  git -C "$ROOT" worktree remove "$D" || exit 1
  git -C "$ROOT" branch -d "wt/$name" 2>/dev/null || echo "branch wt/$name kept: not landed (git branch -D to drop it)" ;;
ls)
  git -C "$ROOT" worktree list
  for f in "$WTROOT"/*/.wt-server; do [ -f "$f" ] || continue; read -r url pid sid < "$f"
    kill -0 "$pid" 2>/dev/null && echo "server $(basename "$(dirname "$f")"): $url/?id=$sid (pid $pid)"; done ;;
release)
  [ -z "$name" ] || [ "$name" = --yes ] || die "usage: tools/wt.sh release [--yes]   (only after the person's yes)"
  [ "$name" = --yes ] && lock
  git -C "$ROOT" fetch -q origin || die "fetch failed"
  new=$(git -C "$ROOT" rev-parse -q --verify "refs/remotes/origin/$DEV") || die "no origin/$DEV"
  old=$(git -C "$ROOT" rev-parse -q --verify "refs/remotes/origin/$REL") || die "no origin/$REL"
  git -C "$ROOT" merge-base --is-ancestor "$old" "$new" || die "$REL has commits that $DEV does not: no fast-forward, nothing released"
  # the local main must be able to follow too: checked before the push, so the two never part
  ! git -C "$ROOT" rev-parse -q --verify "refs/heads/$REL" > /dev/null || git -C "$ROOT" merge-base --is-ancestor "refs/heads/$REL" "$new" || die "the local $REL has commits that $DEV does not; nothing released"
  [ "$old" = "$new" ] && { echo "nothing to release: $REL is at $DEV"; exit 0; }
  echo "$DEV to $REL, $(git -C "$ROOT" rev-list --count "$old..$new") commit(s):"
  git -C "$ROOT" --no-pager log --format='  %h %s' "$old..$new" | cut -c1-110
  [ "$name" = --yes ] || { echo "Nothing changed. After the person's yes: tools/wt.sh release --yes"; exit 0; }
  # check exactly what goes out, in a checkout of its own; a skipped validate is not a full check
  tmp=$(mktemp -d); trap 'git -C "$ROOT" worktree remove --force "$tmp/release" 2>/dev/null; rm -rf "$tmp"' EXIT
  git -C "$ROOT" worktree add -q --detach "$tmp/release" "$new" || die "no checkout to check; nothing released"
  if ! env -u TK_SKIP_VALIDATE "$tmp/release/tools/check.sh" "$tmp/release" > "$tmp/out" 2>&1 || grep -q '^  skip  ' "$tmp/out"; then
    grep -v '^ *❯' "$tmp/out" | tail -8; die "the full check did not pass; nothing released"
  fi
  git -C "$ROOT" push -q origin "$new:refs/heads/$REL" || die "push failed; $REL not moved"
  git -C "$ROOT" fetch -q . "$new:refs/heads/$REL" || die "$REL is pushed, but the local $REL did not follow (checked out somewhere?)"
  echo "released: $REL is now $(git -C "$ROOT" log --format='%h %s' -1 "$new" | cut -c1-80)" ;;
*) sed -n 2,20p "$0"; exit 2 ;;
esac
