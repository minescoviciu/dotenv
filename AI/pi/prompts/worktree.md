---
description: Do the work in a new git worktree, leaving this checkout untouched
argument-hint: "<task>"
---
Task: ${@:-the task we are on}.

Do this work in a new git worktree, not in this checkout. Nothing here changes:
no edits, no branch switch, no stash.

Set it up first:

1. `git rev-parse --show-toplevel` for the repository root, and
   `git branch --show-current` for the branch you are on.
2. Pick a short branch name for the task, in the style the repository already
   uses for its branches.
3. `git worktree add <root>/../<repo>-<branch> -b <branch>` -- a sibling of the
   repository root, named after the repository and the branch.
4. Report the path and the branch before you start the work.

Then work only in that path. Every tool call names it: `cd <worktree> && ...`
for a command, and the full path for a read or an edit. A relative path lands in
this checkout, which is the mistake this prompt exists to avoid.

Two things to check in the new worktree before you rely on them:

- `ls .githooks` -- `core.hooksPath` is a relative path, so a worktree whose
  commit predates the hooks directory has no hooks and no push protection.
- The build or test command you plan to use. A fresh worktree has no
  `node_modules`, no `.venv`, no build output.

When you finish, report the worktree path, the branch, and what is committed
there. Leave the worktree in place: removing it is the user's call, with
`git worktree remove <path>`.
