# The team's shared documentation

One known place per project where every helper finds how we work here. It starts at the same path everywhere: **`docs/team.md`**.

## What is where
`docs/team.md` begins with this index. It points to what exists; nothing gets a second home. Why: two copies soon say two things.

| What | Where | Who keeps it |
|-|-|-|
| Goal, parts, tests, scores, paths tried | `docs/goal.md` | Lead |
| Working agreements of this project | `docs/team.md`, below the index | Flow watcher |
| Every idea tried, with its result | `docs/tried.md` | whoever tried it |
| What the person decided, with the date | `docs/decisions.md` (new) | Lead |
| How to run and check things | the project's README or CLAUDE.md, and the tests' README | Builder, Breaker |
| How we work in every project | the plugin: the rules in each role's prompt, and `docs/way-of-working.md` | the person says yes to each change |

**Which wins:** what the person decided, then the project's own instructions and rules (its instructions in the project list, CLAUDE.md, CONTRIBUTING), then this project's working agreements, then the plugin's general text. One exception: a working agreement can never loosen a rule about safety, privacy or checking.

## Reading it
- **Every helper reads the index and the agreements that touch its job before it starts.** Agreements stand under topic headings, so it can skip the rest. A brief points there and doesn't repeat it. Why: a repeated rule goes stale.
- **Read it in the project's shared folder, not in your own copy.** Why: your copy may be from before the last change.
- **At most about 1,500 words of agreements in one file,** a few minutes of reading at most. Longer? Split by topic into `docs/agreements/<topic>.md`, with one line each in the index. Split, never shorten: no rule or reason is dropped to save words.
- **A helper that is already running** hears it from the Flow watcher: one message with the new text, only to those it touches. A helper that is paused on purpose hears it through the lead, because a message wakes it. New helpers read it by themselves.

## An agreement
Any helper may propose one, to the Flow watcher. It has five parts:

- **Rule:** what to do.
- **Why:** the reason.
- **Added by, date.**
- **Evidence:** where it went wrong, with figures.
- **Check:** what should improve, and whether it did.

Made-up example: *Take pictures of the page with the browser that is already open.* Why: starting a new one takes 20 seconds. Added by the Flow watcher, 3 May. Evidence: 14 cold starts by three helpers in one day, 5 minutes in total. Check: cold starts per day; 14 became 1.

## The Flow watcher improves it
1. **See it.** Enough evidence is: the same waste at least three times, by two helpers or on two days, or at least 15 minutes lost in total. One slow case is no reason for a rule. One case that nearly lost work or harmed a machine goes to the lead at once.
2. **Find the cause** in the logs, not by guessing.
3. **Fix the tool or script** where that beats a rule. Why: nobody has to remember a tool that does it right. Then see whether an existing agreement is wrong or unclear, and change that. Only then add a new one.
4. **Tell the helpers it touches.**
5. **Check in the next round** in which the situation came up again, at least three times. Did it help? Write it down. If not, put the old text back and note why. Why: rules that don't help still cost everyone reading time.

## Its limits
- **By itself:** this project's working agreements. Each change is one commit of its own, so it can be undone.
- **Only as a proposal, to the lead and the person:** the roles and shared rules of the plugin, the goal, the tests, rules about safety and privacy, and whatever the person decided.
- **Never:** weaken a check to go faster.
- **Someone else judges it:** the Breaker counts whether its changes helped, from the logs before and after.
- **A lesson that would hold in every project** is proposed for the plugin, through the lead and the Partner, to the project that keeps the process itself, without names or details of this project.
