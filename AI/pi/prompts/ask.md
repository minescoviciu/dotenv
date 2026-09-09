---
description: Settle the open questions with ask_user before the work starts
argument-hint: "[topic]"
---
Do not start the work yet.

Topic: ${@:-the task we are on}.

Read what the repository already answers. Then call `ask_user` with what is
still open, open requirements included, not only crisp choices.

For each question:
- Give two to four concrete options and say what each one costs.
- Mark the one you would pick and say why in its description.
- Leave out what the code, the docs or a plain default already settles.

When the answers come back, state the plan in a few lines and wait for a
go-ahead.
