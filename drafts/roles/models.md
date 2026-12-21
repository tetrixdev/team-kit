# Models and effort

**Every model and effort here is a proposal.** No role has run on another model here yet. Now every role has `model: inherit` and no effort of its own: it runs on the model you picked for the session and, normally, at the session's effort.

## What can be set
- **In a role's file:** `model` is `inherit`, `opus`, `sonnet`, `haiku`, `fable` or a full name such as `claude-opus-5-6`. `effort` is `low`, `medium`, `high`, `xhigh` or `max`.
- **Per start, by the lead:** the same effort levels, and the four short model names. This wins over the role's file. The tool tells the lead to set effort, or a costlier model, only when you or your instructions ask for it. So this table has to be part of the lead's instructions.
- **A fixed model in a role's file wins over the model you picked for the session.** That is why the proposal keeps `inherit` in the files. The effort of a role's first row goes in its file; the lead passes the other rows per start.
- **A role on another model doesn't take over the session's effort.** So always set both.

([Claude Code: helpers](https://code.claude.com/docs/en/sub-agents), read on 22 December 2026.)

## The models now

| Model | Dollars per million tokens, in / out | Effort by default | Anthropic's advice |
|-|-|-|-|
| Fable 5.2 (`fable`) | 8 / 40 | high | the hardest reasoning, or when Opus at higher effort falls short |
| Opus 5.6 (`opus`) | 4 / 20 | medium | the start for most work, long building work |
| Sonnet 5.6 (`sonnet`) | 2 / 10 | medium | well-described jobs: a fix, a targeted change |
| Haiku 5.5 (`haiku`) | from 0.10 / 0.50 | medium | many small, quick jobs; at low effort it more often skips a check |

- **Change effort before you change model:** Anthropic says that often works better.
- **How heavily each model counts towards the weekly limit** is not in the pages I read. They do say that the weekly limit is shared by all models, that there are also separate limits for Opus or Sonnet, and that on some plans Fable is billed outside the plan. The prices are only a hint.

([Models](https://platform.claude.com/docs/en/models/overview), [effort](https://platform.claude.com/docs/en/build-with-claude/effort), [choosing](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model), [costs](https://code.claude.com/docs/en/costs), [settings](https://code.claude.com/docs/en/model-config).)

## What we measured ourselves
- Small changes by Builders at low effort took 21 to 272 seconds, mostly under a minute when the brief named file and change. Low effort and a precise brief were never tested apart, so we don't know which of the two helped.
- In one test of a different kind, Haiku was no faster (16 against 14 seconds) and once changed the brief it was given.

## The trial
1. **Three past jobs per role,** with a known good result, each done on two settings: the proposal and the column "Try against". Same brief, same starting version.
2. **Judged blind,** by the rules of the goal loop. The judge doesn't know the setting.
3. **For a role that judges others,** the jobs contain faults we know. What counts is how many it finds and how many it makes up. It stays at least as strong as what it judges until this shows that a cheaper setting finds the same faults.
4. **Written down per run:** tokens, price, minutes, verdict.
5. **The cheaper setting wins only if** it is no worse in all three jobs. Three jobs can show a clear loss, not a small one, so look again after two weeks of real work.
6. **Start with three roles:** Flow watcher (runs all day), Builder on small changes, and Reference on short questions. That is 18 runs. For the Builder, do the same three jobs on both settings again with a plain brief: 6 more runs, and we know whether the effort or the precise brief helps.
