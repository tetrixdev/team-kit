# team-kit

A lead and eight helper roles for Claude Code, as a plugin.

- `lead.md`: the lead's instructions, added to the end of the main session's **system prompt** (a `prompt.compose` hook in `hooks/register.ts`). Not a CLAUDE.md.
- `agents/`: builder, breaker, critic, explorer, teacher, reference, speed, flow-watcher (show as `team-kit:<role>`).
- `docs/way-of-working.md`: the why, the steps and the lessons.
- `pace.py`: per helper, share of the last hour spent waiting on tools.
- `/team-chart`: opens a live org chart of the session in your browser (`orgchart.py`, `orgchart.html`): the lead, a column per role with each running helper under it, and every conversation a click away. `/team-chart stop` ends it. Needs `python3`; reads only Claude Code's own logs and serves on 127.0.0.1.

Edit `lead.md` to change the lead; new conversations pick it up.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install team-kit --marketplace tetrixdev/team-kit
```

Answer `y` to add the marketplace, then pick a scope (user scope makes it active in every session).

From a shell:

```
claude plugin install team-kit --marketplace tetrixdev/team-kit
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `tetrixdev/team-kit`, then Add plugin.
