# Working towards a hard goal with a team of AI helpers

Version 1, December 2026. Every rule here comes from something that went right or wrong on a real project; the examples say what. It has been used on several projects.

## The idea in short

1. Say what the result must be, in words a person would use.
2. Make checking it extremely fast, before improving anything else.
3. Give separate helpers separate jobs: one builds, one breaks, one looks, one explores, one works out what is possible at all.
4. Doubt the tests as much as the work.
5. Aim for what the best possible result is, not for a bit better than yesterday.

## When to use it

- The goal is hard, nobody knows the route, and many attempts are needed: a simulation, a game's feel, a planner, a layout engine, a model's prompts, speeding something up a lot.
- A result can be checked by a machine at least partly, in seconds.

Not for: a known job with a clear path (one helper is cheaper), a choice of taste that only one person can make, or work where one attempt costs money or cannot be undone.

## The steps, in order

### 1. Agree on the result first
Talk before building. Write down what the person wants to see or feel, in their words, and what counts as good enough. Settle what it is compared with: a trained person at full effort is a goal, "better" is not.

### 2. Find out what the real world does
Measure the real thing, or find published figures with their source, before setting a target. Where there is no good figure, say so; never invent one.
- *Learned:* of 434 goals inherited from the old version, none came from the real world. They were the old version's own best scores.

**Write down the resources as well,** beside the goal and the tests: every processor, graphics card, memory, AI budget and the person's own time; what each is good at, who uses it now, who goes first. Give different kinds of work different machines where they suit it, so that nobody queues (for example: long solving on the graphics card, short tests on the processor). Look at it again whenever the bottleneck moves.
- Machines exist to be used: with the person's yes, helpers claim what they need and the Flow watcher fills idle processors and graphics cards. Cap each long job instead, so nothing is overrun: thread counts set (e.g. `OMP_NUM_THREADS`, `OPENBLAS_NUM_THREADS`, `MKL_NUM_THREADS`), `nice`, one heavy compile at a time per machine behind a lock, a minimum of free memory kept.

### 3. Make checking extremely fast
This comes before any improvement, because it multiplies everything after it. Aim at a second from change to score. Choose the programming language, the machine and the size of the test set for that.
- *Learned:* a full check went from about two minutes to 0.65 seconds (rewritten in a faster language). After that, an idea could get 50 tries in an hour instead of two.
- Build or compile time is check time. Tens of seconds per change, experiments included, is a bottleneck to fix at once.
- Measure the whole turnaround as well: from a new version to the person (or a blind helper) trying it. Aim for one to two minutes.
- Same input, same result, always. Without that no small gain can be trusted.
- A timing run gets the machine to itself; everything else runs side by side, each job capped.

### 4. Find out what is possible at all
Build something slow that may take minutes for one answer but comes close to the best possible. It tells you how far you are from the ceiling, whether a test asks the impossible, and what the best answer looks like.
- *Learned:* it showed that a result we reached at 1.45 could be reached at about 0.6. Without it we would have kept shaving off hundredths.

### 5. Build tests in layers that are never added up
For example: does it do what is asked, is it physically or logically possible, does it look or feel right. One total hides trades between them: faster by cheating looks like progress.

### 6. Run the loop
Builder improves, breaker attacks, critic looks blind, the teacher shows what is possible, the challenger builds something completely different. The lead passes findings between them, checks claims and keeps the person informed. Repeat until the goal is reached or the layers show why it cannot be.

## The roles

Each role is its own helper with its own context. The point is that no one judges their own work.

| Role | Does | May never |
|-|-|-|
| **Lead** (the main chat) | agrees goals with the person, briefs helpers, passes findings on, checks claims on a saved version, decides what is next, reports | take a helper's number over unchecked; do the work itself: no edits, not even a small one, and no long work either |
| **Builder** | makes the thing better, up to ~50 tries per idea, writes down what was tried and why it stayed or went | change a test, a goal or a limit; open the hidden tests |
| **Breaker** | finds where it fails, forms a hypothesis, says what would disprove it, owns the tests | change the product; write a test for one single failure |
| **Critic** | looks at the result beside the real thing without knowing which is which; names the first thing that gives it away | see scores or the key beforehand; fix anything |
| **Challenger** | builds one radically different approach deep, beside the main line, to beat it | be stopped because the first rounds score lower |
| **Teacher** | slow, thorough solving: the best possible answer and which limit holds it back | share code with whatever checks its answers |
| **Reference** | the researcher: collects how the real world does it, with sources and licences; turns it into ranges; answers open questions | turn a guess or a generated example into a goal |
| **Speed** | makes the check and the program faster with identical results | change what is measured |
| **Flow watcher** (in a company: operations or process improvement) | finds the one thing that holds up the whole team right now and says it plainly: "the bottleneck is X, it costs us Y". Looks in this order: is this work needed at all, can the process be smarter, can the machines be divided better, and only then is more machine needed. Runs at all times while helpers work, a round about every 15 minutes (`pace.py`, the org chart's resources, each helper's current work); fixes what is harmless | make a change with impact without asking the person, through the Lead; loosen a check to go faster |

Small project: Lead, Builder, Breaker and Critic, plus the Flow watcher whenever helpers run. Add Reference at the start, Speed when a check takes over a few seconds, Teacher when nobody knows the ceiling, Challenger when gains dry up.

## Rules that made the difference

### Being ambitious
- **Ask what the best possible is, then ask why we are not there.** A 5% gain is fine as a by-product and never the plan.
- **Aim at 100 times faster, not 10.** Landing short of 100 is fine; aiming at a minor speedup is not. A step of an hour is unacceptable by default: question its method (warm start, a faster language, doing less, a cache), not only the machine.
- **Check first whether it exists already.** A complete solution with a usable licence can make our own work unnecessary.
- **Deep before dropping.** A radically new idea gets about 50 fast rounds before anyone judges it. *Learned:* the idea that won was worse than the old one for its first 20 rounds.
- **Beware of a local high:** a place where every small change makes it worse although something much better exists. Sign: an hour of rounds with no gain. Then stop tuning and send the challenger, or remove a limit.
- **No in-between solutions.** If the better final solution is known, build that.
- **Nothing is sacred:** not the language, the method, the structure, the tests, nor what was built yesterday. If it no longer fits the goal or the speed, scrap it and start again; old work becomes a reference, not a foundation. Only the agreed goal and acceptance tests change with the person alone.
- **Sunk cost:** count the tries spent inside one structure. When it keeps growing patches or off switches, start drastic Challengers that don't reuse it.
- **Big design choices are argued first:** several helpers argue them from different angles, then the Breaker challenges the result, before anyone builds.
- **Let the answer come out by itself.** Prefer real limits (what the material can bear) to rules about the outcome ("the first step always at 45 degrees"). The person's or the AI's own picture of the answer may be wrong.
- **Repair the cause, not the case.** Ten small rules for ten faults do not add up to a good result.

### Doubting the tests
- **A test is a claim that may be wrong.** When test and eye disagree, suspect the test as well. *Learned:* one score said 86% while a blind critic picked out the real thing 16 times out of 16.
- **Big gains get a blind look before they are called a success.** *Learned:* two layers rose from 48 to 70% and from 59 to 85%, and the critic still preferred the old version in 13 of 15 cases: the result had picked up a visible flaw that no test measured.
- **Know what a test does not measure,** and write it beside the score. That gap is where the next cheat appears.
- **If the person sees something the tests do not,** the tests are missing something. Write a family of tests for it, then fix it. *Learned:* a slow change of direction was plainly visible and not tested at all.
- **Families, not cases:** any speed, any angle, any moment. A single case gets solved by accident.
- **Keep a hidden part.** Builders see only its pass rate. If shown and hidden drift apart, the work is learning the test.
- **Let the real thing take the test.** If the real thing does not pass, the test is too strict; 70% was the real-world level in one of ours.
- **Old tests are a comparison, never the bar.** Take the bar from the real world; carry an old test over only after asking where its limit came from.
- **Judge the judge:** make errors on purpose and see that they are caught. After any change to a judge, check it again on a known case before it scores anything.
- **The builder may challenge a test, with proof, but the breaker decides and the lead reads the change,** because the builder gains from it. *Learned:* one challenge was right (ordinary behaviour was counted as a fault).
- **A test change is not progress.** Re-score older versions under the new test, say how much came from the test alone, then freeze the tests for a while.

### Trusting numbers
- **Report only from a saved version,** rerun by somebody other than who made it.
- **One lucky run proves nothing.** Use the mean of several slightly different runs, and know how big the noise is. *Learned:* a proud 57.2% was 54.1% as a mean of 12.
- **Solve and check with separate code.**
- **Every answer carries a sanity line** from whoever made it (why it is plausible: a known case, a total, the order of size), and whoever uses it checks that line.
- **Before tuning on a search result, check that the search itself has finished.**
- **Correct a wrong figure at once and openly,** towards the person and every helper who used it. *Learned:* the teacher withdrew a figure that had already become a test limit, and within minutes the limit was corrected.
- **Say what was not checked.**

### Keeping it moving
- **Write down every idea tried, with its result and why it stayed or went** (`docs/tried.md`). It stops helpers from repeating each other and is the memory of the project.
- **Never shorten instructions to save words.** Change what is wrong, contradictory or truly said twice in the same file; keep every rule with its reason. Why: a few hundred words cost almost nothing, and a dropped rule changes behaviour unnoticed.
- **Commit often,** each helper in its own copy of the code, so nobody waits.
- **Feature branches, pushed continuously:** work on a feature branch, never straight on the main branch, and commit and push to that branch continuously, without asking each time. Why: no work gets lost, and main stays as it was until the person wants the change in. Merging into main (or the project's release branch) is the person's decision: ask as soon as a branch is ready, or follow what they or the project's own rules (CLAUDE.md, CONTRIBUTING) already say. A project's own rules win over this default. No remote, or no right to push: commit only, and say so. Always: before each push look through what goes out for keys and for personal or project names, above all in a public repo, and still ask before a force push, rewriting history or changing repository settings. Why: what was pushed to a public place can't be taken back.
- **After a handover the old helper is out of that copy.** Tell it so, and tell the other helpers who took over: a message can wake it, and it then commits over its successor's unfinished work. The same holds for any helper paused on purpose: send rules to those through the lead, or skip them. Commit named files, never everything (`git commit -a`).
- **Stop only your own processes, by their number.** Never by a name or pattern (`pkill -f`, `killall`): that once stopped another project's service on the same machine. Put this in every helper's brief.
- **A success is only a success after the Breaker has checked it** with its own code and on data nobody tuned on. Until then it is "suspected", to the person as well. (A formula that matched the real data was announced, then withdrawn within the hour: it was tuned on cases that cannot happen in reality.)
- **Watch the fast test itself.** Time it every few hours and name it, with its command, in every builder's brief. (Once it had been broken for hours without anyone saying so; everybody quietly used the slow way.) Short tests go before long calculations.
- **A Flow watcher runs at all times while helpers work,** a round about every 15 minutes; the lead checks it is alive and restarts it after a pause or a usage limit. Each round it rereads every helper's current work instead of carrying over last round's bottleneck, and looks at minutes since each helper's last commit, what they wait for (`pace.py name=transcript ...`: share of the last hour spent in tools), each process's owner, wall time, CPU, threads and memory, long sleeps and machines left idle. Over half waiting is a warning: the machine or the queue is the limit, not the thinking. (Once it was 89% for the builder and nobody had noticed.) Tests pause long calculations instead of queueing behind them.
- **When something is slower than expected, find where the time went in the logs.** No guessing.
- **Name the critical path:** the one result everyone waits for. Anything slowing it goes first. Switch over on the cheaper proof (old and new compared on results already there) with the old version one command away; it is a success only after the Breaker's full check.
- **A full context is no reason to replace a helper.** What it knows of the work is worth more than a clean start. Replace it when its work gets worse (repeating tries, forgetting agreements) or the job really is another one.
- **Short loops:** no single step over a minute in the foreground; a first usable version within 30 minutes; a report after about 60.
- **Helpers may talk to each other directly,** and report to the lead. Each finds the others with the plugin's `team_list` tool (or by asking the lead) when it needs them (a list in a brief is stale as soon as the next helper starts), and messages one in the right role before starting a new one.
- **Merge quickly or drop:** finished branches do not linger.
- **End side quests cleanly,** with a note where they were left.
- **Watch the budget:** computer time, disk and AI usage. Agree on a limit for unattended work.

### With the person
- **They judge the result, not the code.** Give them something to try in one click, only when it is clearly different from the last one.
- **Short updates in plain words:** what changed, the figure before and now, what is still wrong.
- **Ask only what is theirs to decide,** and keep working on the rest meanwhile. Research and reversible trials need no yes. When they leave, list open decisions as numbered options with a recommendation (answerable as "1.1 A").
- **Answer their exact question first,** and send a short update unasked when they have heard nothing for a while.
- **One thing at a time while they follow live:** when the person is following live (on a call, or answering within a minute), bring one thing at a time: open it for them, say what it is and what to look for, and wait for their reaction before the next. Queue finished work in the order they asked for it, and hold back helper reports that need nothing from them. Keep previews few, and show new things on the page they already have open where possible. Why: several previews and reports at once left a person not knowing where to look.
- **Their remark is the best test there is.** Turn each one into a test family, not a patch.

## The fast loop, for small clear changes

Not every change needs the whole team. For a small change whose result is plain to see (a wording, a colour, a layout):

- A dev mode with live reload, so a saved file shows at once.
- A way from words on the screen to the file and line that makes them.
- Automatic commits on a prototype branch.
- No separate check step for what live reload already shows.
- A precise brief that names the rule that applies, run at low effort.

## Briefing a helper

A helper knows only its brief. Every brief that worked had these parts:

1. **Role and border:** what you own, what you never touch, your own folder.
2. **Read first:** the two to four files that matter.
3. **Why:** the goal in the person's words, and where things stand in figures.
4. **The job,** in order, and how deep to go before judging.
5. **What others are doing** at the same time, and how to reach them.
6. **Rules:** machines, time per command, disk, what costs money.
7. **Deliver:** a first result early, the final report by when, and what it must contain, including what is not proven.

Give the goal and the borders; leave the method to the helper.

## How to see that it works

- Pass rates rise in all layers together, on the hidden part too.
- The critic needs longer to find the difference, or picks wrong.
- The distance to the teacher shrinks.
- The person's remarks shift from big things to details.

If none of these moves for an hour, change the approach, not the numbers.

## What went wrong, so that it goes better next time

- Goals were taken from the old version before anyone asked where they came from. Start with step 2.
- We improved for hours before making checks fast. Step 3 first.
- Builders also tuned their own tests in the beginning. Separate the roles from the first hour.
- The solver kept running outside its turn for half an hour and may have spoiled timings. A shared machine needs a real lock, with a clock that stops whoever overruns.
- Helpers cleaned up files that were not theirs. Each has its own folder and deletes only there.
- The borders ("never change a test") were only written in briefs. Nothing enforced them.

## Towards a setup of its own

Not decided; a starting point. What this way of working needs from a tool:

- a role as a fixed file with its own instructions, model and tools, instead of a brief written anew each time;
- borders that are enforced: a builder cannot write in the test folder or read the hidden part;
- helpers that stay reachable, keep their history and can message each other;
- a queue for shared machines;
- one page with the goal, the layers over time, what each helper is doing and which ideas were tried;
- the two documents: this one for every project, and one per project.

Claude Code already has the first (agent files in `.claude/agents/`) and can do part of the second with permissions and hooks. The smallest next step is to put the eight roles in such files and use them on the next project, then build only what is still missing.

## For a new project

Copy this list into the project's own document and fill it in.

- Goal, in the person's words:
- Compared with what, and where that figure comes from:
- The layers of tests, and what counts as a pass:
- Seconds from change to score:
- Best possible, and how we know:
- Which roles, with their folder and chat:
- What was tried, and where that is written:
- What the person has said that is not yet a test:
- Limits: machines, money, AI usage, what needs a yes:
