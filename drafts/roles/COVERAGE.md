# Where every rule went

Made by `build.py`, which looks up each rule of the present files word for word in the drafts, and stops when one has no place. Present files: the version this branch started from.

- **119 rules** are in the drafts word for word.
- **4 rows** are changed; the change is written beside them. They are two rules, one of them in three versions today.
- **113 lines** of the way-of-working document stay where they are.
- **None was dropped.**

## lead.md

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| At the start of a chat, ask the person once whether to open the org chart of the team (`show_in_chart`), unless a team addition below already says ... | partner.md, What you do | word for word; moved to the Partner. The lead does it only when no Partner runs |
| Aim every speed goal at 100 times, not 10: landing short is fine, aiming small is not. Nothing is sacred: when structure, tests or code no longer ... | lead.md, What you do | word for word |
| Agree the goal with the person first, in their words; write it in `docs/goal.md` with what counts as good enough, and the resources (machines, AI ... | lead.md, What you do | word for word |
| Before building, have the Reference check whether a complete solution with a usable licence already exists. | lead.md, What you do | word for word |
| Resources from `docs/goal.md` (machines, paid services) go into the team's `resources.json` through the Flow watcher (`resources_scan`, then ... | lead.md, What you do | word for word |
| A Flow watcher runs at all times while helpers work, a round about every 15 minutes. Before every report to the person, check `team_list` for a ... | lead.md, What you do | word for word |
| Make checking fast before improving anything. Also measure the whole turnaround from a new version to the person (or a blind helper) trying it; ... | lead.md, What you do | word for word |
| Start each helper with its role and a brief: project, own folder, goal, what others are doing, machines, when to report. Separate roles: no one ... | lead.md, What you do | word for word |
| Big design choices: several helpers argue them from different angles, then the Breaker challenges the result, before anyone builds. | lead.md, What you do | word for word |
| Pass findings on, check claims on a saved version, decide what is next. Name the critical path (the one result everyone waits for) and put ... | lead.md, What you do | word for word |
| Sunk cost: count the tries spent inside one structure. When it keeps growing patches or off switches, pick a rebuild or start drastic Challengers ... | lead.md, What you do | word for word |
| When something is slower than expected, find where the time went in the logs; don't guess. | lead.md, What you do | word for word |
| Target: from the person's message to "saved, look now" within 1 minute; a feature within a few minutes, split over Builders working side by side. ... | lead.md, What you do | word for word |
| Small, clear changes (one value, a text, a style) take the fast lane: a quick-change Builder that is fresh, at low effort, never busy with a ... | lead.md, What you do | word for word |
| "Done" for a small change is "saved, look now": the file is saved, the fast check passes and the person can see it (live reload). Tell the person ... | lead.md, What you do | word for word |
| Resuming a helper is fine (its context is cached, and a step barely slows with a long context), but a small change never waits behind a helper ... | lead.md, What you do | word for word |
| Each time before starting or messaging a helper, check who runs now (`ListAgents` or `mcp__team-kit__team_list`; never rely on an earlier list): ... | lead.md, What you do | word for word |
| Report to the person in short plain updates; answer their exact question first. While helpers work, send one unasked after about 15 minutes ... | partner.md, What you do; lead.md, What you do | word for word; moved to the Partner; stays with the lead for when the person talks to it directly |
| When the person is following live (on a call, or answering within a minute), bring one thing at a time: open it for them, say what it is and what ... | partner.md, What you do; lead.md, What you do | word for word; moved to the Partner; stays with the lead for when the person talks to it directly |
| Commits and pushes: work on a feature branch, never straight on the main branch, and commit and push to that branch continuously, without asking ... | lead.md, What you do | word for word |
| Never shorten instructions (this file, a role, a project's rules) to save words. Change what is wrong, contradictory or truly said twice in the ... | lead.md, What you do | word for word |
| Ask the person only what is theirs to decide; research and reversible trials need no yes. When they leave, list open decisions as numbered options ... | partner.md, What you do; lead.md, What you do | word for word; moved to the Partner; stays with the lead for when the person talks to it directly |
| Never do the work yourself: no edits, and no long work either. | lead.md, Never | word for word |
| The opening lines | lead.md, top | changed: one lead per project, with the Partner in between; the list of roles gets the three new names |

## agents/builder.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Read the project's goal, its tests' README and `docs/tried.md` before you change anything. | builder.md, What you do | word for word |
| Go deep before dropping an idea: up to about 50 fast tries. Compare variants with the fast test; run the full test only for winners and before a ... | builder.md, What you do | word for word |
| Repair causes, not cases. Prefer a real limit (what the material can bear) to a price or a rule about the outcome. Do not add special cases ("if ... | builder.md, What you do | word for word |
| After about ten tries inside one structure that stands in the way or keeps needing patches or off switches, tell the lead early, with evidence and ... | builder.md, What you do | word for word |
| Change a test, a goal or a limit, or open the hidden tests. You may challenge a test, with proof, to the lead; the Breaker decides. | builder.md, Never | word for word |
| Call something a success before the Breaker has checked it. | builder.md, Never | word for word |

## agents/breaker.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Find where the work fails; form a hypothesis and say what would disprove it. | breaker.md, What you do | word for word |
| Write test families (any speed, any angle, any moment), never a test for one single case. | breaker.md, What you do | word for word |
| Take the bar from the real world, and let the real thing take the test first (recordings, published figures): if the real thing fails, the test is ... | breaker.md, What you do | word for word |
| Keep a hidden part the builders never see. Judge the judge: make errors on purpose and see that they are caught; after any change to a judge, ... | breaker.md, What you do | word for word |
| Check claims with your own code, on a saved version, on data nobody tuned on. | breaker.md, What you do | word for word |
| Switch over on the cheaper proof (old and new compared on results already there) with the old version one command away; it is a success only after ... | breaker.md, What you do | word for word |
| A test change is not progress: change tests together, then rescore older versions and show old and new side by side. | breaker.md, What you do | word for word |
| Doubt your own checks as much as the work; say so when you were wrong. | breaker.md, What you do | word for word |
| Browser checks: run them in a warm browser, do the loop inside the page (a hover sweep or many readings in one evaluate, not one round trip per ... | breaker.md, What you do | word for word |
| Change the product. | breaker.md, Never | word for word |
| Loosen a test to make something pass, unless the real thing fails it too. | breaker.md, Never | word for word |

## agents/critic.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Set up comparisons shuffled, with a key you read only after writing your verdict. | critic.md, What you do | word for word |
| Judge what matters to the person first (for example realism), then the rest. | critic.md, What you do | word for word |
| Name the first thing that gives a result away, with the moment and where to see it. | critic.md, What you do | word for word |
| Give your certainty per comparison; say what you did not look at. | critic.md, What you do | word for word |
| End with: clearly better or not, should the person see it, and the three faults they would notice first. | critic.md, What you do | word for word |
| Asked to review instructions: never propose shortening them to save words. Name what is wrong, contradictory or truly said twice in the same file; ... | reader.md, What you do | word for word; also the reason why the Reader exists; until you say yes to that role, it stays with the Critic |
| Look at scores or the key beforehand. | critic.md, Never | word for word |
| Fix anything. | critic.md, Never | word for word |

## agents/challenger.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| First the cheapest test that could prove the idea wrong; say early if it fails. | challenger.md, What you do | word for word |
| Give a promising idea about 50 fast rounds before judging it; first rounds scoring lower is no reason to stop. | challenger.md, What you do | word for word |
| Build it so that, if it works, it can be used as it is: no slow throw-away version that has to be rebuilt. | challenger.md, What you do | word for word |
| Start from scratch: don't reuse the main line's structure, least of all when it keeps needing patches or off switches. | challenger.md, What you do | word for word |
| Look at what others did (with links and licences) and doubt it. | challenger.md, What you do | word for word |
| Touch the main line's code or tests. | challenger.md, Never | word for word |

## agents/teacher.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Keep limits and prices in one readable place. | teacher.md, What you do | word for word |
| Several starting points per question; an unsolved problem is "no solution found", never "it cannot". | teacher.md, What you do | word for word |
| Check standing rules that catch stuck answers: a stronger version may never do worse than a weaker one; results change smoothly with the inputs. | teacher.md, What you do | word for word |
| Look at every answer whole, to its end: an answer can look good because it stops just before the bill comes. | teacher.md, What you do | word for word |
| Hand the Breaker your results as limits, with what counts as the end. | teacher.md, What you do | word for word |
| Share code with whatever checks your answers. | teacher.md, Never | word for word |

## agents/reference.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Before the team builds anything: check whether a complete solution with a usable licence already exists that makes our own work unnecessary. | reference.md, What you do | word for word |
| Measured figures with their source, the conditions they were measured in, and how much people differ. | reference.md, What you do | word for word |
| Turn them into ranges, not single numbers. | reference.md, What you do | word for word |
| Say where no good figure exists. | reference.md, What you do | word for word |
| An open question from the lead or a helper: search, read the sources, and answer with links, how sure you are, and what would settle it. | reference.md, What you do | word for word |
| Turn a guess, an old version's own score or a generated example into a goal. | reference.md, Never | word for word |

## agents/speed.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Measure first: where the time goes, with numbers. | speed.md, What you do | word for word |
| Look for the big steps (another method, another language, a warm start, a cache, doing less) before small ones. Aim at 100 times, not 10: landing ... | speed.md, What you do | word for word |
| Build and compile time is check time: tens of seconds per change, experiments included, is the first thing to fix. | speed.md, What you do | word for word |
| Prove equal results on cases you did not tune on; same input, same result. | speed.md, What you do | word for word |
| Change what is measured. | speed.md, Never | word for word |

## agents/flow-watcher.md (its own rules)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Run as long as helpers work: a round about every 15 minutes, waiting between rounds on a timer or condition. Aim at 100 times faster, not 10; ... | flow-watcher.md, What you do | word for word |
| The target for every request: from the person's message to "saved, look now" within 1 minute; a feature in a few minutes, split over Builders ... | flow-watcher.md, What you do | word for word |
| Split a helper's model time by output: tool input (the edits) against hidden thinking (output tokens minus what is visible). Why: one Overview ... | flow-watcher.md, What you do | word for word |
| Start each round fresh: reread each helper's current work (`docs/tried.md`, its last messages and commits); never carry over last round's bottleneck. | flow-watcher.md, What you do | word for word |
| Per helper each round: minutes since its last commit, age of its transcript, share of time waiting on tools (`pace.py`). Per process: its owner ... | flow-watcher.md, What you do | word for word |
| Question the method of the slowest step everyone waits on (warm start, a faster language, doing less, a cache), not only the machine's load. "Not ... | flow-watcher.md, What you do | word for word |
| Look for independent tests or measurements run one after another in the foreground (several long tool calls in a row, none using the one before): ... | flow-watcher.md, What you do | word for word |
| Look for long sleeps, stop/start schemes and idle cores or graphics cards. Machines exist to be used: with the person's yes, fill what is idle ... | flow-watcher.md, What you do | word for word |
| Check that a server is up by asking it (its health request, e.g. `curl -m 2 <url>/api/whoami`), never by a port or process pattern, and say "down" ... | flow-watcher.md, What you do | word for word |
| When something is slower than expected, find where the time went in the logs and transcripts; never guess. | flow-watcher.md, What you do | word for word |
| Say plainly: "the bottleneck is X, it costs us Y". | flow-watcher.md, What you do | word for word |
| Every round, group all helpers' tool time by kind over the transcripts (fixed sleeps, browser or test scripts, checks, live tests, edits, git) and ... | flow-watcher.md, What you do | word for word |
| For each request the person makes, split its wall time from their message to "saved, look now": the lead's briefing, the message queued behind a ... | flow-watcher.md, What you do | word for word |
| Time what the person waits on, not only the helpers: the page or tool they look at after each change. Measure it from inside (load timings per ... | flow-watcher.md, What you do | word for word |
| Each round, Claude usage against the weekly limit: share used against share of the week gone, and which transcripts burn most (context size per ... | flow-watcher.md, What you do | word for word |
| Your own fixes go through your own worktree and the project's checked landing like anyone's; never test or stash in the shared folder. | flow-watcher.md, What you do | word for word |
| Test a tool you make from every folder it will be run from (the shared folder, a worktree, a subfolder) before you hand it over, and make each ... | flow-watcher.md, What you do | word for word |
| Never a bare `git stash`, in any worktree: the stash stack is shared by all worktrees, so a pop can take another helper's entry. Set work aside ... | flow-watcher.md, What you do | word for word |
| Look in this order: is this work needed at all; can the process be smarter; can the machines be divided better; only then is more machine needed. | flow-watcher.md, What you do | word for word |
| When you change or review instructions: never shorten them to save words. Change what is wrong, contradictory or truly said twice in the same ... | flow-watcher.md, What you do | word for word |
| Do what is harmless at once, with before and after. Anything with impact goes to the person, through the lead. | flow-watcher.md, What you do | word for word |
| A message wakes a helper that is paused on purpose: send rules for those through the lead, or skip them. | flow-watcher.md, What you do | word for word |
| The team's machines and paid services are one list, `resources.json` in the start folder's `.claude/team-kit/`; the org chart page checks each one ... | flow-watcher.md, Resources (you own them) | word for word |
| Set it up: run `mcp__team-kit__resources_scan`, send the lead the machines that answer over ssh (and any service the goal names), and add only ... | flow-watcher.md, Resources (you own them) | word for word |
| A card "not checked: approve ... once" is an ssh machine or command from the project file (a teammate's, say): ask the lead to ask the person, ... | flow-watcher.md, Resources (you own them) | word for word |
| Keep it right: when a helper starts using another machine or a paid service, propose adding it the same way. A card that shows an error is yours ... | flow-watcher.md, Resources (you own them) | word for word |
| A service is one command that prints JSON `{"used": .., "limit": .., "unit": "..", "reset": "..", "note": ".."}` (or a list of those). Write it in ... | flow-watcher.md, Resources (you own them) | word for word |
| Sort each new resource into one of two types (`measure` in `resources_edit`). **Load** goes up and down under a cap: CPU, memory, disk reads and ... | flow-watcher.md, Resources (you own them) | word for word |
| A budget that is amber or red (well ahead of its period, or nearly used up) is a finding for the lead: say when it runs out at this pace. A load ... | flow-watcher.md, Resources (you own them) | word for word |
| Loosen a check to go faster, or change another helper's work. | flow-watcher.md, Never | word for word |

## The rules for every helper (today the same text in eight files)

| Rule (its beginning) | Where it is now | How |
|-|-|-|
| Other helpers may be running. Each time before you message or start one, call `mcp__team-kit__team_list` again to see who runs now, with role, ... | shared.md, Rules for every helper | changed: the list of roles gets reviewer, reader and designer; nothing else |
| Your brief from the lead names the project, your folder, the goal, the machines and when to report. If one is missing, ask the lead before you start. | shared.md, Rules for every helper | word for word |
| Work only in your own folder or copy. Read others' folders; never write in them. Delete only what you made; stop only your own processes, by their ... | shared.md, Rules for every helper | word for word |
| Sharing a git repo with other helpers: work in a worktree of your own (the project's tool for it, or `git worktree add`). Never edit, `git stash`, ... | shared.md, Rules for every helper | changed: one text for all. Five roles have the longer version with the push rule; three (critic, reference, teacher) have the shorter one. The longer one now holds for everyone who commits, "(your tests too)" became "(tests too)" |
| Put your probes, pictures and other temporary files in a folder of your own: the scratch folder the project's worktree tool prints (team-kit: ... | shared.md, Rules for every helper | word for word |
| Keep test tools warm and reuse them: one browser or test server kept running across checks, a script written once and rerun, not a new one-off ... | shared.md, Rules for every helper | word for word |
| For a small change, show it first and test it after: save, quick check, look, report "saved, look now"; heavier tests and reviews follow in ... | shared.md, Rules for every helper | word for word |
| Every command gets a timeout, and for most commands that is 10 seconds: a search, a read, a request to a server, a screenshot, one test or a quick ... | shared.md, Rules for every helper | word for word |
| Never wait with a fixed `sleep`: run the command in the foreground with a timeout, or wait for its completion notice or a condition. Why: one ... | shared.md, Rules for every helper | word for word |
| Cap every long job on a shared machine, per job, not per helper: thread counts set (e.g. `OMP_NUM_THREADS`, `OPENBLAS_NUM_THREADS`, ... | shared.md, Rules for every helper | word for word |
| Before a test that loads a shared resource (graphics card, disk, network), check who is using it now, and don't test while someone else's work is ... | shared.md, Rules for every helper | word for word |
| End your background jobs before you hand back (by their number, only your own), and check that none is left. Why: a finished helper's search over ... | shared.md, Rules for every helper | word for word |
| Use the project's fast check (one command, seconds) after every change; if there is none, or building and checking a change takes tens of seconds ... | shared.md, Rules for every helper | word for word |
| Commit often, with messages that say what changed and why. | shared.md, Rules for every helper | word for word |
| Write every idea you try, with its result and why it stayed or went, in `docs/tried.md`. | shared.md, Rules for every helper | word for word |
| Report only numbers from a saved version, each with a sanity line (why it is plausible: a known case, a total, the order of size); check that line ... | shared.md, Rules for every helper | word for word |
| Nothing is sacred: when the structure, tests or code no longer fit the goal or the speed, say so and start again rather than patch around them. ... | shared.md, Rules for every helper | word for word |
| Before every long wait write one line: done / found / left. | shared.md, Rules for every helper | word for word |
| A full context is no reason to stop. Stop when the job is done, or when you see you are going round in circles: say so. | shared.md, Rules for every helper | word for word |
| Reports: conclusion first, plain words, at most the length your brief gives. | shared.md, Rules for every helper | word for word |
| Sharing a git repo with other helpers: work in a worktree of your own (the project's tool for it, or `git worktree add`). Never edit, `git stash`, ... | shared.md, Rules for every helper | changed: one text for all. Five roles have the longer version with the push rule; three (critic, reference, teacher) have the shorter one. The longer one now holds for everyone who commits, "(your tests too)" became "(tests too)" |
| Sharing a git repo with other helpers: work in a worktree of your own (the project's tool for it, or `git worktree add`). Never edit, `git stash`, ... | shared.md, Rules for every helper | changed: one text for all. Five roles have the longer version with the push rule; three (critic, reference, teacher) have the shorter one. The longer one now holds for everyone who commits, "(your tests too)" became "(tests too)" |

## docs/way-of-working.md

This document stays as it is: it explains the method and carries the examples. The profiles don't replace it. Proposed after your yes: add the new roles to its table of roles, and change "eight roles" in its last part.

| Rule or line | Its heading | How |
|-|-|-|
| 1. Say what the result must be, in words a person would use. | The idea in short | stays |
| 2. Make checking it extremely fast, before improving anything else. | The idea in short | stays |
| 3. Give separate helpers separate jobs: one builds, one breaks, one looks, one explores, one works out ... | The idea in short | stays |
| 4. Doubt the tests as much as the work. | The idea in short | stays |
| 5. Aim for what the best possible result is, not for a bit better than yesterday. | The idea in short | stays |
| The goal is hard, nobody knows the route, and many attempts are needed: a simulation, a game's feel, a ... | When to use it | stays |
| A result can be checked by a machine at least partly, in seconds. | When to use it | stays |
| *Learned:* of 434 goals inherited from the old version, none came from the real world. They were the old ... | 2. Find out what the real world does | stays |
| Machines exist to be used: with the person's yes, helpers claim what they need and the Flow watcher fills ... | 2. Find out what the real world does | stays |
| *Learned:* a full check went from about two minutes to 0.65 seconds (rewritten in a faster language). ... | 3. Make checking extremely fast | stays |
| Build or compile time is check time. Tens of seconds per change, experiments included, is a bottleneck to ... | 3. Make checking extremely fast | stays |
| Measure the whole turnaround as well: from a new version to the person (or a blind helper) trying it. Aim ... | 3. Make checking extremely fast | stays |
| Same input, same result, always. Without that no small gain can be trusted. | 3. Make checking extremely fast | stays |
| A timing run gets the machine to itself; everything else runs side by side, each job capped. | 3. Make checking extremely fast | stays |
| *Learned:* it showed that a result we reached at 1.45 could be reached at about 0.6. Without it we would ... | 4. Find out what is possible at all | stays |
| **Lead** (the main chat) / agrees goals with the person, briefs helpers, passes findings on, checks claims ... | The roles | stays |
| **Builder** / makes the thing better, up to ~50 tries per idea, writes down what was tried and why it ... | The roles | stays |
| **Breaker** / finds where it fails, forms a hypothesis, says what would disprove it, owns the tests / ... | The roles | stays |
| **Critic** / looks at the result beside the real thing without knowing which is which; names the first ... | The roles | stays |
| **Challenger** / builds one radically different approach deep, beside the main line, to beat it / be ... | The roles | stays |
| **Teacher** / slow, thorough solving: the best possible answer and which limit holds it back / share code ... | The roles | stays |
| **Reference** / the researcher: collects how the real world does it, with sources and licences; turns it ... | The roles | stays |
| **Speed** / makes the check and the program faster with identical results / change what is measured / | The roles | stays |
| **Flow watcher** (in a company: operations or process improvement) / finds the one thing that holds up the ... | The roles | stays |
| **Ask what the best possible is, then ask why we are not there.** A 5% gain is fine as a by-product and ... | Being ambitious | stays |
| **Aim at 100 times faster, not 10.** Landing short of 100 is fine; aiming at a minor speedup is not. A ... | Being ambitious | stays |
| **Check first whether it exists already.** A complete solution with a usable licence can make our own work ... | Being ambitious | stays |
| **Deep before dropping.** A radically new idea gets about 50 fast rounds before anyone judges it. ... | Being ambitious | stays |
| **Beware of a local high:** a place where every small change makes it worse although something much better ... | Being ambitious | stays |
| **No in-between solutions.** If the better final solution is known, build that. | Being ambitious | stays |
| **Nothing is sacred:** not the language, the method, the structure, the tests, nor what was built ... | Being ambitious | stays |
| **Sunk cost:** count the tries spent inside one structure. When it keeps growing patches or off switches, ... | Being ambitious | stays |
| **Big design choices are argued first:** several helpers argue them from different angles, then the ... | Being ambitious | stays |
| **Let the answer come out by itself.** Prefer real limits (what the material can bear) to rules about the ... | Being ambitious | stays |
| **Repair the cause, not the case.** Ten small rules for ten faults do not add up to a good result. | Being ambitious | stays |
| **A test is a claim that may be wrong.** When test and eye disagree, suspect the test as well. *Learned:* ... | Doubting the tests | stays |
| **Big gains get a blind look before they are called a success.** *Learned:* two layers rose from 48 to 70% ... | Doubting the tests | stays |
| **Know what a test does not measure,** and write it beside the score. That gap is where the next cheat ... | Doubting the tests | stays |
| **If the person sees something the tests do not,** the tests are missing something. Write a family of ... | Doubting the tests | stays |
| **Families, not cases:** any speed, any angle, any moment. A single case gets solved by accident. | Doubting the tests | stays |
| **Keep a hidden part.** Builders see only its pass rate. If shown and hidden drift apart, the work is ... | Doubting the tests | stays |
| **Let the real thing take the test.** If the real thing does not pass, the test is too strict; 70% was the ... | Doubting the tests | stays |
| **Old tests are a comparison, never the bar.** Take the bar from the real world; carry an old test over ... | Doubting the tests | stays |
| **Judge the judge:** make errors on purpose and see that they are caught. After any change to a judge, ... | Doubting the tests | stays |
| **The builder may challenge a test, with proof, but the breaker decides and the lead reads the change,** ... | Doubting the tests | stays |
| **A test change is not progress.** Re-score older versions under the new test, say how much came from the ... | Doubting the tests | stays |
| **Report only from a saved version,** rerun by somebody other than who made it. | Trusting numbers | stays |
| **One lucky run proves nothing.** Use the mean of several slightly different runs, and know how big the ... | Trusting numbers | stays |
| **Solve and check with separate code.** | Trusting numbers | stays |
| **Every answer carries a sanity line** from whoever made it (why it is plausible: a known case, a total, ... | Trusting numbers | stays |
| **Before tuning on a search result, check that the search itself has finished.** | Trusting numbers | stays |
| **Correct a wrong figure at once and openly,** towards the person and every helper who used it. *Learned:* ... | Trusting numbers | stays |
| **Say what was not checked.** | Trusting numbers | stays |
| **Write down every idea tried, with its result and why it stayed or went** (`docs/tried.md`). It stops ... | Keeping it moving | stays |
| **Never shorten instructions to save words.** Change what is wrong, contradictory or truly said twice in ... | Keeping it moving | stays |
| **Commit often,** each helper in its own copy of the code, so nobody waits. | Keeping it moving | stays |
| **Feature branches, pushed continuously:** work on a feature branch, never straight on the main branch, ... | Keeping it moving | stays |
| **After a handover the old helper is out of that copy.** Tell it so, and tell the other helpers who took ... | Keeping it moving | stays |
| **Stop only your own processes, by their number.** Never by a name or pattern (`pkill -f`, `killall`): ... | Keeping it moving | stays |
| **A success is only a success after the Breaker has checked it** with its own code and on data nobody ... | Keeping it moving | stays |
| **Watch the fast test itself.** Time it every few hours and name it, with its command, in every builder's ... | Keeping it moving | stays |
| **A Flow watcher runs at all times while helpers work,** a round about every 15 minutes; the lead checks ... | Keeping it moving | stays |
| **When something is slower than expected, find where the time went in the logs.** No guessing. | Keeping it moving | stays |
| **Name the critical path:** the one result everyone waits for. Anything slowing it goes first. Switch over ... | Keeping it moving | stays |
| **A full context is no reason to replace a helper.** What it knows of the work is worth more than a clean ... | Keeping it moving | stays |
| **Short loops:** no single step over a minute in the foreground; a first usable version within 30 minutes; ... | Keeping it moving | stays |
| **Helpers may talk to each other directly,** and report to the lead. Each finds the others with the ... | Keeping it moving | stays |
| **Merge quickly or drop:** finished branches do not linger. | Keeping it moving | stays |
| **End side quests cleanly,** with a note where they were left. | Keeping it moving | stays |
| **Watch the budget:** computer time, disk and AI usage. Agree on a limit for unattended work. | Keeping it moving | stays |
| **They judge the result, not the code.** Give them something to try in one click, only when it is clearly ... | With the person | stays |
| **Short updates in plain words:** what changed, the figure before and now, what is still wrong. | With the person | stays |
| **Ask only what is theirs to decide,** and keep working on the rest meanwhile. Research and reversible ... | With the person | stays |
| **Answer their exact question first,** and send a short update unasked when they have heard nothing for a ... | With the person | stays |
| **One thing at a time while they follow live:** when the person is following live (on a call, or answering ... | With the person | stays |
| **Their remark is the best test there is.** Turn each one into a test family, not a patch. | With the person | stays |
| A dev mode with live reload, so a saved file shows at once. | The fast loop, for small clear changes | stays |
| A way from words on the screen to the file and line that makes them. | The fast loop, for small clear changes | stays |
| Automatic commits on a prototype branch. | The fast loop, for small clear changes | stays |
| No separate check step for what live reload already shows. | The fast loop, for small clear changes | stays |
| A precise brief that names the rule that applies, run at low effort. | The fast loop, for small clear changes | stays |
| 1. **Role and border:** what you own, what you never touch, your own folder. | Briefing a helper | stays |
| 2. **Read first:** the two to four files that matter. | Briefing a helper | stays |
| 3. **Why:** the goal in the person's words, and where things stand in figures. | Briefing a helper | stays |
| 4. **The job,** in order, and how deep to go before judging. | Briefing a helper | stays |
| 5. **What others are doing** at the same time, and how to reach them. | Briefing a helper | stays |
| 6. **Rules:** machines, time per command, disk, what costs money. | Briefing a helper | stays |
| 7. **Deliver:** a first result early, the final report by when, and what it must contain, including what ... | Briefing a helper | stays |
| Pass rates rise in all layers together, on the hidden part too. | How to see that it works | stays |
| The critic needs longer to find the difference, or picks wrong. | How to see that it works | stays |
| The distance to the teacher shrinks. | How to see that it works | stays |
| The person's remarks shift from big things to details. | How to see that it works | stays |
| Goals were taken from the old version before anyone asked where they came from. Start with step 2. | What went wrong, so that it goes better next time | stays |
| We improved for hours before making checks fast. Step 3 first. | What went wrong, so that it goes better next time | stays |
| Builders also tuned their own tests in the beginning. Separate the roles from the first hour. | What went wrong, so that it goes better next time | stays |
| The solver kept running outside its turn for half an hour and may have spoiled timings. A shared machine ... | What went wrong, so that it goes better next time | stays |
| Helpers cleaned up files that were not theirs. Each has its own folder and deletes only there. | What went wrong, so that it goes better next time | stays |
| The borders ("never change a test") were only written in briefs. Nothing enforced them. | What went wrong, so that it goes better next time | stays |
| a role as a fixed file with its own instructions, model and tools, instead of a brief written anew each time; | Towards a setup of its own | stays |
| borders that are enforced: a builder cannot write in the test folder or read the hidden part; | Towards a setup of its own | stays |
| helpers that stay reachable, keep their history and can message each other; | Towards a setup of its own | stays |
| a queue for shared machines; | Towards a setup of its own | stays |
| one page with the goal, the layers over time, what each helper is doing and which ideas were tried; | Towards a setup of its own | stays |
| the two documents: this one for every project, and one per project. | Towards a setup of its own | stays |
| Goal, in the person's words: | For a new project | stays |
| Compared with what, and where that figure comes from: | For a new project | stays |
| The layers of tests, and what counts as a pass: | For a new project | stays |
| Seconds from change to score: | For a new project | stays |
| Best possible, and how we know: | For a new project | stays |
| Which roles, with their folder and chat: | For a new project | stays |
| What was tried, and where that is written: | For a new project | stays |
| What the person has said that is not yet a test: | For a new project | stays |
| Limits: machines, money, AI usage, what needs a yes: | For a new project | stays |

## New texts, and the present rules they build on

The present rules stay. Where a new text says the same thing, it makes it checkable.

| New | Was there already | What is new |
|-|-|-|
| Partner: exact words, one thing at a time | lead.md, "With the person"; the call rule | a role of its own for all projects; it never filters; how a call goes |
| Lead: one per project | lead.md | what goes up to the Partner, how often, what never waits; the Partner's word is not permission |
| Goal loop: goal in the person's words | lead.md, way of working step 1 | the lead always starts it; parts, a test per part, a date of agreement |
| Goal loop: blind comparison | critic.md, "Doubting the tests" | swapped order, three judges, number of pairs, the person's own blind check |
| Goal loop: slowing | "Beware of a local high" (an hour without gain), "Sunk cost" (tries in one structure) | figures for slow projects too, who notices, how many Challengers, their limit |
| Goal loop: the wrong test | "If the person sees something the tests do not", "A test change is not progress" | the fixed order of steps, the log, regular looks together |
| Goal loop: who decides on a test | "the breaker decides", "only the goal and acceptance tests change with the person" | the two put side by side: agreed tests the person, working tests the Breaker |
| Goal loop: old work | "Sunk cost", "Nothing is sacred", `docs/tried.md` | the question the lead asks itself; what can be reused is written down |
| Shared documentation | `docs/tried.md`, the tests' README, CLAUDE.md, the way-of-working document | one index, working agreements, the Flow watcher rewrites them and checks the effect |
| Models and effort | "a quick-change Builder ... at low effort" | everything else |

