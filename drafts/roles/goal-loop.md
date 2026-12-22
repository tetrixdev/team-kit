# The goal loop

How the person and the lead turn a wish into a goal, tests and scores, and what happens when the scores stop rising. Everything is kept in one file, `docs/goal.md` in the project (see `goal-template.md`).

## 1. The lead starts it
- **At the start of every project or larger piece of work the lead starts this loop, without being asked.** Why: people forget to ask for it, and without a goal nobody can say whether the work is good.
- **Each project has its own loop, run by its own lead. The Partner sees to it that no project goes without.** It brings the lead's proposals to the person one at a time and takes the answers back in their exact words. For a long talk about the goal, the person can best talk to the lead directly. Why: a goal gets sharper by talking back and forth, and that goes badly through someone else.
- **Not for** a question or one small change (a value, a text, a style). That goes under the goal that already runs, or needs none.
- **Joining a project, or coming back to one:** the lead first reads the goal, the tests and the scores, and tells the person where it stands. Is there no goal file? Then the lead drafts one from what is there (README, tests, notes, what the person said) and puts it to them.

## 2. From a wish to tests
- **The person describes the goal at a high level, in their own words.** The lead writes it down unchanged. Why: a rewritten goal is already half the lead's goal.
- **The lead splits it into parts and proposes a test for each.** Two to six parts is enough to start. Why: "better" can't be checked, a part can.
- **There are three kinds of test.** *Measured:* a figure, such as minutes or faults. *Blind comparison:* AI judges see our result and the real thing, or an older version, without knowing which is which, and say which they prefer and why. *The person's own eyes:* for taste. Use the first kind that really covers the part. Why: a figure is cheap to repeat, but it often misses what a person sees.
- **Every test names the part of the goal it serves.** A test that serves none is dropped. Why: otherwise the team gets good at something nobody asked for.
- **The lead shows each test with one example that passes and one that fails, and asks whether the person would be happy with the one that passes.** Why: people judge an example better than a definition.
- **Back and forth until the person says yes.** The date goes beside the test. Until then the lead may start research, measure what exists, build the tests and make small throw-away tries to have something to look at. The main building work waits (decision 11). Why: these help the talk; a big build would push the goal towards what was built.

## 3. A fair blind comparison
- **The judge didn't make either one** and has seen no score, name, date or file size. Why: any of these gives the answer away.
- **Each pair is judged twice, with the order swapped.** If the choice flips, it counts as "can't tell". Why: a judge may lean to the first one shown.
- **At least three judges, each starting fresh.** Count pairs, not votes. Why: judges of the same AI model make the same mistakes, so three votes on one pair are not three proofs.
- **Some pairs are the same thing twice, and one has a known fault.** A judge who sees a clear winner between twins, or misses the fault, doesn't count. Why: this shows whether the judge can see at all.
- **Enough different pairs:** about 16 for a real claim. Why: winning 12 or more of 16 happens by pure luck about once in 26 times; winning 3 or more of 4 about once in 3.
- **Now and then the person judges a few of the same pairs, also blind.** If they and the judges disagree, the judges are wrong. Why: the judges stand in for the person.

## 4. Keeping score
- **Each version that is tested adds one line:** date, version, score per test, number of tries so far, who measured. Never the maker. Why: progress only shows over time.
- **Know the noise.** Test the same version three times; a gain no bigger than that spread is no gain. Why: one lucky run proves nothing.

## 5. When progress slows
Agreed at the start and written in `docs/goal.md`, so that anyone can check it. Starting values, to be adjusted per project:

| Project | It is slowing when |
|-|-|
| Fast (a try takes minutes) | an hour of work and at least 10 tries brought no gain above the noise |
| Slow (a try takes hours or days) | 3 tries in a row brought no gain above the noise |
| Both | at the pace of the last 5 tries, the target costs more than the budget that is left |
| Both | about 10 tries went into one structure that keeps needing patches or off switches |

- **The Flow watcher checks this every round; the Builder says it as soon as they see it.** Why: whoever is busy improving something is the last to notice.
- **The lead then calls in Challengers,** two or three side by side (decision 9). The Builder goes on meanwhile. The Reference takes a short look at how others solved it. Why: one Challenger is one guess.
- **Their methods really differ.** The lead writes, for each, which basic assumption of the present path it drops. Two that drop the same one are one method. Why: a variant gets stuck in the same place.
- **There is a limit, set beforehand.** First the cheapest test that could prove the idea wrong, in a fast project within about an hour. What survives gets about 50 fast tries, or 3 slow ones, and a share of the budget named in the brief. Why: new ideas often start worse, but may not run forever.
- **The comparison is on equal terms:** same tests, same number of tries, same time. The Breaker measures, with the hidden part; the Critic compares blind. Outcome: replace, keep apart, or stop.
- **If none wins,** the Teacher works out what is possible at all. Then the person and the lead look at the goal again. Why: perhaps the target can't be reached, and only the person may change it.

## 6. Is it still the right test?
- **Anyone may question a test, with a reason:** it serves no goal, the real thing fails it, or a bad result passes it.
- **Who decides:** the person, for the tests agreed in `docs/goal.md`. The Breaker, for the working tests below those. The Builder never decides. Why: the Builder gains from an easier test.
- **At regular moments the person sees three things side by side: the goal, the scores and the present result** (decision 10). The lead asks whether the score matches what they see.
- **If not, the test is wrong until shown otherwise.** Why: the test stands in for the person, not the other way round. Then, in this order:
1. Find what the person sees that no test measures. Ask them to point at it.
2. The Breaker changes or adds a test, and shows that it catches exactly that.
3. The person says yes.
4. Older versions are scored again with the new test, so the line stays comparable. A higher score from the new test alone is not progress.
5. The change goes in the log: what, why, who agreed, scores before and after.

## 7. Old work: keep it, but don't obey it
- **Nothing is thrown away.** Each path that stops leaves its branch, its result, what was learned and what can be reused. Why: a later path may need it.
- **What was already spent never counts in the choice of what comes next.** Only two things do: what can still be gained, and what it still costs. Reusing old work counts only as far as it makes the rest cheaper. Why: hours already spent are gone on every path.
- **The question the lead asks itself,** at each slowing and each look together: *If we started today, knowing what we know and with everything we have lying here, which path would I choose?* If that isn't the present path, the lead switches, or says why not.

## 8. Claude Code's own /goal
Claude Code has a command with nearly the same name. It doesn't replace this loop: here the person and the lead decide what counts as good. The command can then keep the lead working towards **one agreed, checkable step**.

- **What it does:** you give a condition. After every turn a small, fast model reads the conversation and says: met, not yet, or impossible. At "not yet" Claude goes on by itself. One goal per session.
- **Who starts it:** you, by typing it. The documentation describes no way for Claude to start it, so the lead offers the exact line to paste.
- **What the checker can't do:** it runs nothing and opens no files; it only sees what is said in the chat. So the condition names the proof that has to appear there. While helpers run in the background, it waits with its check.
- **What it costs:** every extra turn, plus the checker's own tokens. So always put a stop limit in the line.
- **Example:** `/goal The Breaker's report in this chat shows test T1 at 5 minutes or less on a saved version, and no test was changed. Or stop after 20 turns.`
- `/goal` alone shows the state and the tokens used; `/goal clear` stops it.

([Claude Code: goal](https://code.claude.com/docs/en/goal), read on 22 December 2026.)

## Who does what

| Role | In the loop |
|-|-|
| The person | describes the goal, agrees on the tests, says whether the score matches what they see |
| Partner | sees to it that every project has a loop, carries questions and answers, plans the looks together |
| Lead | starts the loop, splits the goal, proposes tests, keeps `docs/goal.md`, calls in Challengers, chooses the path |
| Reference | finds the real thing to compare with, and how others solved it |
| Breaker | builds and guards the tests, scores versions, scores old ones again after a change |
| Critic | is the blind judge |
| Builder | improves the result, notes every try with its score |
| Flow watcher | checks each round whether progress is slowing |
| Challenger | tries a really different method within a limit |
| Teacher | works out what is possible at all |
