#!/bin/bash

# tmux-resurrect post-save-layout hook.
#
# Rewrites the command recorded for AI agent panes so that a restore resumes
# the conversation instead of starting a new one. Same idea as resurrect's nvim
# strategy, which turns `nvim` into `nvim -S` when a session file is there.
#
# It runs at save time, not at restore time, because a restore strategy script
# gets only the command and the directory -- never the pane -- and pane ids are
# all new after a tmux server restart. The pane to session map only means
# something while the panes are alive.
#
#   claude  ->  claude --resume <id>  id from /tmp/tmux-agent-session-<pane>,
#                                     written by the SessionStart hook in
#                                     AI/claude-assets/session-record-hook.sh
#   codex   ->  codex resume <id>     id of the newest session recorded for that
#                                     directory in ~/.codex/sessions
#   pi      ->  pi --session <id>     id from the same map file, written by the
#                                     extension in AI/pi/extensions/tmux-session.ts
#
# A command that already resumes something is left alone, so an id the user
# typed is never traded for a guess. With no id at all the pane falls back to
# `claude --continue`, `codex resume --last` or `pi --continue`.

set -u

resurrect_file="${1:-}"
[[ -f "$resurrect_file" ]] || exit 0

# The command line of the program running in the pane, the way resurrect reads
# it, but matching the parent pid exactly instead of by prefix.
pane_argv() {
    ps -ao 'ppid=,args=' | awk -v pid="$1" '$1 == pid { $1 = ""; sub(/^ +/, ""); print; exit }'
}

already_resumes() {
    [[ "$1" =~ (^|[[:space:]])(-r|--resume|-c|--continue|resume|--session)([[:space:]]|$) ]]
}

# Session recorded for this pane, if its transcript is still there and was
# written from this directory. Empty means leave the pane alone.
claude_command() {
    local pane_id="$1" dir="$2" argv="$3"
    local map_file="/tmp/tmux-agent-session-${pane_id#%}" session="" transcript

    [[ -r "$map_file" ]] && read -r session < "$map_file"

    if [[ -n "$session" ]]; then
        transcript=$(compgen -G "$HOME/.claude/projects/*/${session}.jsonl" | head -1)
        if [[ -n "$transcript" ]] && grep -qF "\"cwd\":\"$dir\"" "$transcript"; then
            echo "claude --resume $session"
            return
        fi
    fi

    already_resumes "$argv" || echo "claude --continue"
}

# Same map file as claude, written by the pi extension. pi stores its sessions
# in a directory named after the cwd, so the path itself proves the session
# belongs to this directory and no transcript needs reading.
pi_command() {
    local pane_id="$1" dir="$2" argv="$3"
    local map_file="/tmp/tmux-agent-session-${pane_id#%}" session="" key transcript

    [[ -r "$map_file" ]] && read -r session < "$map_file"

    if [[ -n "$session" ]]; then
        key="--${dir#/}--"
        key="${key//\//-}"
        transcript=$(compgen -G "$HOME/.pi/agent/sessions/$key/*_${session}.jsonl" | head -1)
        if [[ -n "$transcript" ]]; then
            echo "pi --session $session"
            return
        fi
    fi

    already_resumes "$argv" || echo "pi --continue"
}

# Codex records the session id and the directory in the first line of the
# rollout file, so it needs no hook. The paths sort by start time, newest first.
codex_command() {
    local dir="$1" argv="$2" file line count=0

    already_resumes "$argv" && return

    while IFS= read -r file; do
        (( ++count > 200 )) && break
        IFS= read -r line < "$file" || continue
        if [[ "$line" == *"\"cwd\":\"$dir\""* ]] &&
           [[ "$line" =~ \"session_id\":\"([^\"]+)\" ]]; then
            echo "codex resume ${BASH_REMATCH[1]}"
            return
        fi
    done < <(find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' 2>/dev/null | sort -r)

    echo "codex resume --last"
}

commands=$(mktemp)
rewritten=$(mktemp)
trap 'rm -f "$commands" "$rewritten"' EXIT

while IFS=$'\t' read -r session window pane pane_id pane_pid command dir; do
    case "$command" in
        claude) command=$(claude_command "$pane_id" "$dir" "$(pane_argv "$pane_pid")") ;;
        codex)  command=$(codex_command "$dir" "$(pane_argv "$pane_pid")") ;;
        pi)     command=$(pi_command "$pane_id" "$dir" "$(pane_argv "$pane_pid")") ;;
        *)      continue ;;
    esac
    [[ -n "$command" ]] || continue
    printf '%s\t%s\t%s\t%s\n' "$session" "$window" "$pane" "$command" >> "$commands"
done < <(tmux list-panes -a -F $'#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_id}\t#{pane_pid}\t#{pane_current_command}\t#{pane_current_path}')

[[ -s "$commands" ]] || exit 0

# A pane line is: pane, session, window index, window active, window flags,
# pane index, title, dir, pane active, command, and the full command last.
awk -F'\t' -v OFS='\t' '
    NR == FNR { command[$1 FS $2 FS $3] = $4; next }
    $1 == "pane" {
        key = $2 FS $3 FS $6
        if (key in command) $NF = ":" command[key]
    }
    { print }
' "$commands" "$resurrect_file" > "$rewritten" || exit 0

cat "$rewritten" > "$resurrect_file"
