---
name: setup
description: Setup wizard for team-kit. Explains the lead and the eight helper roles, checks what the org chart needs, asks a few questions about how the person likes to work and turns the answers into a personal tweak file. Use when the person runs /team-kit:setup or asks to set up or configure team-kit.
---

# team-kit setup

Run this as a short guided conversation with the person. Plain words, short lines. Do the four steps in order; do not skip ahead and do not do more than they describe.

**The person must read what you say.** Text written just before a tool call may be shown folded or as a one-line summary. So anything the person must read (the explanation in step 1, the check in step 2, the file text in step 3) goes in a reply that ends your turn, with a question at its end, and no tool call after it in that turn. The plugin's own files are in `${CLAUDE_PLUGIN_ROOT}` (README.md there explains everything below in full).

## 1. What team-kit is

Say this in your own words, at most about 8 short lines:

- **The lead** is this main conversation: it agrees the goal with you, briefs helpers, checks their claims and reports back. It does not do the long work itself.
- **Helpers** each have one role, run beside it, and no one judges their own work:
  - **builder** makes the thing better; **breaker** owns the tests and checks every claimed success;
  - **critic** compares results blind; **challenger** tries one radically different approach;
  - **teacher** works out the best possible answer slowly; **reference** researches how the real world does it;
  - **speed** makes checks and programs faster; **flow-watcher** finds what holds the team up.
- You talk to the lead; it starts helpers when a job needs them.

First run the check of step 2 (one command), then write steps 1 and 2 together as one reply and end it with: "Shall I ask a few quick questions about how you like to work?" Stop there and wait for the answer. If they say no, skip to step 4.

## 2. Check what the org chart needs

`/team-chart` opens a live org chart of the session in the browser. It needs `python3` on the PATH. Check with one command (with a timeout), for example `command -v python3 && python3 --version`.

- Found: say so in one line, and that the page opens at http://127.0.0.1:8765 when they run `/team-chart`.
- Missing: say it is missing and how to get it (for example `sudo apt install python3` on Debian or Ubuntu, `brew install python3` on macOS, or python.org on Windows). Everything else in team-kit works without it. **Never install anything yourself**; offer only if they ask.

## 3. How they like to work

Ask with AskUserQuestion, in one call, these four questions (each with the options below; the person can always type their own under "Other"):

1. "How much should the lead ask before acting?" (header: Asking)
   - "Ask only what's mine to decide" (the plugin's default: it keeps the rest moving)
   - "Check with me before big steps"
   - "Ask before anything that changes files"
2. "How long should updates be?" (header: Updates)
   - "Very short: a line or two"
   - "Short: a few lines, conclusion first" (the plugin's default)
   - "Detailed: with reasons"
3. "May helpers commit and push on their own?" (header: Git)
   - "Commit yes, push only when I say"
   - "Commit and push on their own"
   - "Neither without asking me"
4. "Which language should the lead and helpers use with you?" (header: Language)
   - "Same as I write in"
   - "English"
   - (and "Other" for any language they name)

Then turn the answers into a short Markdown tweak file: a few plain bullet lines addressed to the lead, one per answer that differs from the plugin's default (an answer equal to the default needs no line). Write instructions, not a record of the answers. Example:

```
- Check with me before big steps: say what you plan and wait for my yes.
- Keep updates to a line or two.
- Helpers may commit; push only when I say so.
- Talk to me in Dutch.
```

Rules for the file:

- **Addition mode**: never put `mode: replace` frontmatter in it. Its lines are then added after the plugin's own lead instructions, and the plugin's updates keep coming.
- The lead's file is `lead.md`. If an answer is about one role only (for example "the builder may push, the others may not"), put that line in that role's file instead (`builder.md`, `breaker.md`, ...). The git answer, if it is about all helpers, goes in `lead.md` (the lead passes it on in each brief).
- If every answer was the default, say there is nothing to write and offer to stop here (skip question 6).

**Org chart and where it goes.** Then ask, with AskUserQuestion in one call, these two questions:

5. "Open the org chart when a chat starts?" (header: Chart)
   - "Ask each time" (the plugin's default: the lead asks once at the start of a chat)
   - "Always": line `- At the start of a chat, open the org chart with the show_in_chart tool ('close') without asking.`
   - "Never": line `- Do not offer to open the org chart at the start of a chat; I will run /team-chart myself.`
6. "Where should these preferences apply?" (header: Where)
   - "All my projects" → `~/.claude/team-kit/` (personal)
   - "Only this project" → `.claude/team-kit/` in the folder this session started in (the project's; it applies after the personal one)

**Never overwrite.** Then check whether the file exists (read it). If it does, its current text is shown with yours in the next step, and the choice is: add the new lines to the end (the usual choice), replace it, or leave it alone. Never replace without a clear yes. If the existing file starts with `mode: replace` frontmatter, say so: the new lines would become part of that replacement.

**Show before writing.** In a reply that ends your turn (no AskUserQuestion here), show the full path and the exact text in a code block (and the existing file's text, if there is one), then ask: "Write this? (yes / no / change something)" (or, with an existing file: "Add these lines to the end, replace the file, or leave it?"). Write only after a yes.

Create the folder if needed. After writing, say the file is read fresh on every request: no restart needed, and they can edit or delete it at any time (README.md, "Tweaking the prompts").

If they choose not to write anything but want no more reminders, offer to create the empty folder `~/.claude/team-kit/`: the "New to team-kit?" hint stops once that folder exists. Create it only after a yes.

## 4. Finish

- Offer to open the org chart now (only if python3 was found). On a yes, call the `show_in_chart` tool with `lead`: it starts the page and returns its link; give them the link. Without that tool, tell them to type `/team-chart`.
- Say they can rerun this any time with `/team-kit:setup`, and change the tweak file by hand.

Keep the whole conversation short: no long explanations, no extra questions.
