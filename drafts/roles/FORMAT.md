# The function profile: one format for every role

One file per role. The top part is the role's prompt. The bottom part is for whoever judges the work. You can review the top part and the measures in about two minutes; the long working rules are folded shut on the review page.

## The parts, in this order

| Part | What it answers | Who reads it |
|-|-|-|
| Name and description | How the lead picks this role | lead, helper |
| Purpose | Why does this role exist? One sentence. | lead, helper |
| When to use, when not | Is this the right role for the job? | lead, helper |
| Model and effort | The default, other settings per kind of job, when to go a step up or down. All proposals. Taken out of the helper's prompt and collected in one table for the lead | lead |
| Primary goal | The one thing that must come out right | helper, judge |
| Secondary goals | In order, and what wins when they conflict | helper, judge |
| What you do | The working rules, each with its reason | helper |
| What you own, may decide, must ask | Where the borders are | helper, lead |
| Minimum requirements | A yes/no list for every piece of work. Someone else can tick it. | helper, judge |
| What you are judged on | The names of the measures, one line each | helper |
| What you hand over | What, and to whom | helper, lead |
| Never | Hard borders | helper |
| **For the judge** | Each measure in full | judge only |
| **For your review** | What is new, and the evidence. Dropped after your yes. | you only |

## A measure (KPI)

Three per role (the Partner has four, the lead five), plus two that hold for every helper, in `shared.md`. Each one says:

- **Measured:** `now` (it can be read from the logs we have), `small tool` (a short script is needed first) or `rubric` (someone judges).
- **How**, then **Poor / Good / Excellent** with a concrete example.
- **Judge:** never the helper itself, nor someone who gains from the score.
- **Evidence:** where the judge looks.
- **Gaming:** how a helper could get a good score without good work, and what prevents it.
- **Known so far:** a measured figure with its source, or "nothing yet". A target we have no figure for stays open for you.

Minimum requirements are not measures. A piece of work that misses one goes back; it gets no score.

## What the helper sees

The helper sees everything above the line `<!-- JUDGE -->`: its goals, the requirements and the *names* of the measures. It does not see the scoring, the thresholds, the examples or the notes on gaming.

Why: a helper needs to know what good work is, or it can't aim for it. But a helper that knows the exact yardstick may work for the yardstick. We saw a mild form of that on a simulation project: results that passed every check were rejected by the person at first sight. Research on models trained against scoring lists describes the same risk ([one paper](https://arxiv.org/pdf/2608.11669), [another](https://huggingface.co/papers/2606.04923.md); read in summary only). I found no study that directly compares helpers with and without sight of their KPIs, so this is a judgement, and decision 2 on the review page.

This hides the scoring, it does not lock it away: a helper can read files. The folder with the judge's parts must not be named in briefs, and the judge's sample is chosen afterwards.

## Shared or own

- `shared.md` holds what is the same for every helper: the working rules, ten requirements and two measures. It is written once.
- A role's file holds only what is its own.
- The helper's prompt is: role file above the line, then `shared.md` above its line, then your own additions, as now. `build.py --prompts <folder>` puts the first two together.
- The Partner and the lead do not get `shared.md`: they are conversations of their own, not helpers. Their own files are complete. The lead's own file is complete, plus the table of models and effort for all roles.
- Three texts belong to all roles together: `goal-loop.md` (with `goal-template.md`), `team-docs.md` and `models.md`. After your yes they go into the plugin's `docs` folder.

## Where this comes from

Job profiles work best when they name results, not tasks, and keep the list short: [a public-sector guide](https://rdb.psc.nsw.gov.au/b72c7b0f-8624-479d-ac11-9bdff79a47f6/KeyAccountabilities) allows at most 8, [a university guide](https://www.utep.edu/human-resources/services/compensation/job-descriptions/job%20description%20writing%20guide.html) 3 to 5. For AI helpers, [Anthropic's own report](https://www.anthropic.com/engineering/multi-agent-research-system) asks for a goal, an output form, guidance on tools and clear borders. (All three read as search summaries.)
