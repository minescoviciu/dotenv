#!/bin/bash

# Re-announce the focused pane's AWS account to WezTerm.
#
# Bound as:
#     set-hook -g pane-focus-in 'run-shell -b "~/.config/scripts/aws-portal-focus.sh ..."'
#
# WezTerm applies hyperlink_rules overrides per window, so two panes on different
# profiles fight over one window. Focus events reach tmux rather than the shell,
# so this reads what the pane recorded when it last announced (aws-console.py
# --publish) instead of asking the shell.
#
# A pane with no record - nvim, a plain ssh session, a pane that never reached a
# bash prompt - leaves the rules alone rather than clearing them.
#
# Kept in shell rather than folded into aws-console.py on purpose: pane-focus-in
# fires on every pane switch and every client attach, where python3 startup costs
# about 16ms against 3ms for this.
#
# The sequence goes straight to the outer client tty, unwrapped, so it does not
# depend on tmux forwarding passthrough. Same approach as aws-sso.py.

set -u

PANE="${1:-}"
TTY="${2:-}"
SERVER_PID="${3:-}"

[ -n "$PANE" ] && [ -n "$TTY" ] && [ -n "$SERVER_PID" ] || exit 0

# Scoped by uid so a second user on the box is not shut out of a 0700 directory
# owned by the first, and keyed by tmux server because pane ids restart at %0
# with every new server. Must match state_dir() and pane_key() in aws-console.py.
state_dir="/tmp/wezterm-aws-portal-$(id -u)"
state="$state_dir/${SERVER_PID}-${PANE#%}"

# Refuse a directory that is a symlink or that anyone else could write to: its
# contents become the prefix of every AWS link in this window.
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ -O "$state_dir" ] || exit 0
[ -f "$state" ] && [ ! -L "$state" ] && [ -r "$state" ] || exit 0

announcement=$(cat "$state") || exit 0
case "$announcement" in
    https://*) ;;
    *) exit 0 ;;
esac

encoded=$(printf '%s' "$announcement" | base64 | tr -d '\n')
printf '\033]1337;SetUserVar=aws-portal=%s\007' "$encoded" > "$TTY" 2>/dev/null || exit 0
