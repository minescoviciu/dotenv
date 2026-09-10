#!/bin/bash
#
# Open a pane to write the next prompt in, beside the pane running pi.
#
# The transcript pane is often busy or in copy mode, which is exactly when a
# thought arrives. This pane takes the thought instead: save the buffer and
# AI/pi/extensions/side-input.ts stages the text in pi's editor, where it waits
# for you to press Enter. Nothing is sent for you.
#
# Bound to prefix + P in tmux.conf. Runs itself again inside the new pane with
# --editor, so the loop and the placement live in one file.
#
# Which side: to the right only when both panes keep a usable width, otherwise
# below. Comparing the shape alone is not enough -- a 140x68 pane looks wide but
# splitting it sideways leaves two 70-column panes, too narrow to read a
# transcript or write a prompt in.

set -u

SIZE=40
MIN_EDIT_COLS=60
MIN_MAIN_COLS=100
ROOT="${TMPDIR:-/tmp}/pi-side-input"

# ── The pane the notes are written in ──────────────────────────────────────
if [ "${1:-}" = "--editor" ]; then
    drop="$2"
    editor="${EDITOR:-${VISUAL:-nvim}}"
    note=$(mktemp "${TMPDIR:-/tmp}/pi-note-XXXXXX.md")
    trap 'rm -f "$note"' EXIT

    printf '\033[2mWrite the prompt. Quitting the editor stages it in pi and closes this pane.\033[0m\n'
    $editor "$note"
    # An empty file stages nothing, which is how you cancel.
    if [ -s "$note" ]; then
        stamp=$(date +%s%N)
        cp "$note" "$drop/note-$stamp.tmp" && mv "$drop/note-$stamp.tmp" "$drop/note-$stamp.md"
    fi
    exit 0
fi

# ── The keybinding ─────────────────────────────────────────────────────────
pressed_in="${1:-$(tmux display -p '#{pane_id}')}"

# The pane running pi: the one the key was pressed in, else the first in this
# session. Panes are listed newest window first so the current one wins ties.
target=""
if [ "$(tmux display -p -t "$pressed_in" '#{pane_current_command}')" = "pi" ]; then
    target="$pressed_in"
else
    target=$(tmux list-panes -s -F '#{pane_current_command} #{pane_id}' |
        awk '$1 == "pi" { print $2; exit }')
fi

if [ -z "$target" ]; then
    tmux display-message "No pane is running pi"
    exit 0
fi

# The session id the pi in that pane records, written by the extension in
# AI/pi/extensions/tmux-session.ts.
map="/tmp/tmux-agent-session-${target#%}"
if [ ! -r "$map" ]; then
    tmux display-message "No session recorded for pane $target"
    exit 0
fi
read -r session < "$map"
[ -n "$session" ] || exit 0

drop="$ROOT/$session"
mkdir -p "$drop"

# One writing pane per pi pane. A second press moves to the pane already open.
existing=$(tmux list-panes -s -F '#{pane_id} #{pane_start_command}' |
    awk -v d="$drop" '$0 ~ d { print $1; exit }')
if [ -n "$existing" ]; then
    tmux select-pane -t "$existing"
    exit 0
fi

read -r width height < <(tmux display -p -t "$target" '#{pane_width} #{pane_height}')
edit_cols=$(( width * SIZE / 100 ))
main_cols=$(( width - edit_cols ))
if [ "$edit_cols" -ge "$MIN_EDIT_COLS" ] && [ "$main_cols" -ge "$MIN_MAIN_COLS" ]; then
    direction=-h      # both panes stay wide enough: write on the right
else
    direction=-v      # too narrow to divide sideways: write below
fi

tmux split-window "$direction" -l "$SIZE%" -t "$target" \
    "$HOME/.config/scripts/pi-side-input.sh --editor '$drop'"
