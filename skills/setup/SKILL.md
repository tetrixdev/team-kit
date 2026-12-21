---
name: setup
description: Setup wizard for team-kit. Opens the Setup panel of the org chart page, where the person reads what the lead and the eight helper roles do, answers a few questions about how they like to work and saves the result as a personal or project tweak file. Use when the person runs /team-kit:setup or asks to set up or configure team-kit.
---

# team-kit setup

The setup wizard lives in the org chart page. Call the `show_in_chart` tool with agent `setup`: it starts the page if needed, opens its Setup panel and returns the link.

Then tell the person in two lines: the page explains the lead and the eight roles and asks a few questions; it shows the exact file it would write and writes nothing until they press Save. Give the link.

If the tool is missing or the page cannot start (it needs `python3`), say so in one line, and that they can instead put plain Markdown lines for the lead in `~/.claude/team-kit/lead.md` (README.md in `${CLAUDE_PLUGIN_ROOT}`, "Tweaking the prompts"). Never install anything yourself.
