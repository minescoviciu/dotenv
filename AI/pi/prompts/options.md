---
description: Lay out several solutions with the trade-offs, then ask which one to build
argument-hint: "<problem>"
---
Problem: ${@:-the task we are on}.

Write no code yet. Find at least two ways to do this, three when they exist.

For each one:
- What it changes, file by file.
- What it costs: new dependencies, files touched, work left for later.
- Where it breaks first.

Say which one you would pick and why. Then call `ask_user` with the decision,
one option per approach.
