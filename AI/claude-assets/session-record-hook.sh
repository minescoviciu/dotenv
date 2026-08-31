#!/bin/bash

# Claude Code SessionStart hook
# Records which Claude session runs in which tmux pane, for
# scripts/tmux-resurrect-agents.sh to read when tmux-resurrect saves.
#
# The pane id is the key because that is what identifies the pane while it
# lives. It is not stable across a tmux restart, which is why the map is read
# at save time and never at restore time.
#
# Only the agent that owns the pane may claim it. A nested headless run --
# permission-evaluator.sh calls `claude -p` on every tool call -- inherits
# TMUX_PANE and would otherwise overwrite the entry with a session that lasts
# one prompt. The owner is the claude process the pane's shell started, so walk
# up to the nearest claude ancestor and check its parent.

[[ -z "$TMUX_PANE" ]] && exit 0

pane_pid=$(tmux display -p -t "$TMUX_PANE" '#{pane_pid}' 2>/dev/null)
[[ -z "$pane_pid" ]] && exit 0

pid=$PPID
while [[ "$pid" -gt 1 ]]; do
    read -r _ comm _ ppid _ < "/proc/$pid/stat" 2>/dev/null || exit 0
    if [[ "$comm" == "(claude)" ]]; then
        [[ "$ppid" == "$pane_pid" ]] || exit 0
        break
    fi
    pid=$ppid
done
[[ "$pid" -gt 1 ]] || exit 0

session=$(jq -r '.session_id // empty' 2>/dev/null)
[[ -z "$session" ]] && exit 0

echo "$session" > "/tmp/tmux-agent-session-${TMUX_PANE#%}"
