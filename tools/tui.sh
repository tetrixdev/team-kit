#!/bin/bash
# tools/tui.sh: drive an interactive `claude` in tmux without fixed sleeps.
#   tools/tui.sh start <name> <dir> [claude args...]   start claude in <dir> (e.g. --plugin-dir <plugin>)
#   tools/tui.sh send  <name> <tmux keys...>           e.g. send t "/team-kit:setup" Enter   or   send t 2
#   tools/tui.sh wait  <name> [regex] [max-seconds]    return as soon as claude is idle (no "esc to
#                                                      interrupt", screen unchanged 1.5 s) and regex, if
#                                                      given, is on screen; prints the screen. Exit 1 on timeout.
#   tools/tui.sh stop  <name>
# Instead of `send; sleep 40; capture`, which waits 40 s even when the answer took 8.
set -u
cmd=${1:-}; name=${2:-}
case "$cmd" in
  start)
    dir=$3; shift 3
    tmux new-session -d -s "$name" -x 160 -y 50 -c "$dir" claude "$@" || exit 1
    exec "$0" wait "$name" '' 60 ;;
  send)
    tmux capture-pane -t "$name" -p > "${TMPDIR:-/tmp}/tui-$name.before" 2>/dev/null
    shift 2; for k in "$@"; do tmux send-keys -t "$name" "$k"; sleep 0.3; done ;;
  wait)
    re=${3:-}; max=${4:-180}; t0=$(date +%s); last=; same=0; moved=0
    before=$(cat "${TMPDIR:-/tmp}/tui-$name.before" 2>/dev/null); [ -z "$before" ] && moved=1
    sleep 0.5
    while :; do
      scr=$(tmux capture-pane -t "$name" -p 2>/dev/null) || { echo "tui: no session $name"; exit 1; }
      [ "$scr" != "$before" ] && moved=1
      if [ "$scr" = "$last" ]; then same=$((same + 1)); else same=0; last=$scr; fi
      busy=0; grep -qi 'esc to interrupt' <<<"$scr" && busy=1
      hit=1; [ -n "$re" ] && ! grep -qE "$re" <<<"$scr" && hit=0
      if [ $busy = 0 ] && [ $hit = 1 ] && [ $same -ge 3 ] && [ $moved = 1 ]; then break; fi
      [ $(( $(date +%s) - t0 )) -ge "$max" ] && { grep -v '^\s*$' <<<"$scr" | tail -40; echo "tui: still waiting after ${max}s"; exit 1; }
      sleep 0.5
    done
    grep -v '^\s*$' <<<"$scr" | tail -40; echo "(tui: ready after $(( $(date +%s) - t0 ))s)" ;;
  stop) tmux kill-session -t "$name"; rm -f "${TMPDIR:-/tmp}/tui-$name.before" ;;
  *) sed -n 2,9p "$0"; exit 2 ;;
esac
