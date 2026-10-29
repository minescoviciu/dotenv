#!/bin/bash

BASE="\033[38;2;30;30;46m"       # base
MANTLE="\033[38;2;24;24;37m"     # mantle
SURFACE0="\033[38;2;49;50;68m"   # surface0
SURFACE1="\033[38;2;69;71;90m"   # surface1
SURFACE2="\033[38;2;88;91;112m"  # surface2
TEXT="\033[38;2;205;214;244m"    # text
ROSEWATER="\033[38;2;245;224;220m" # rosewater
LAVENDER="\033[38;2;180;190;254m" # lavender
RED="\033[38;2;243;139;168m"     # red
PEACH="\033[38;2;250;179;135m"   # peach
YELLOW="\033[38;2;249;226;175m"  # yellow
GREEN="\033[38;2;166;227;161m"   # green
TEAL="\033[38;2;148;226;213m"    # teal
BLUE="\033[38;2;137;180;250m"    # blue
MAUVE="\033[38;2;203;166;247m"   # mauve
FLAMINGO="\033[38;2;242;205;205m" # flamingo
RESET="\033[0m"                  # Reset to default color
BLINK="\033[5m"
ARROW=$'\uf061'
START_PROMPT="\033]133;A\007"
STOP_PROMPT="\033]133;B\007"

update_git_info() {
    local git_info
    git_info=$(git rev-parse --absolute-git-dir --show-toplevel 2>/dev/null) || :
    prompt_git_dir=${git_info%%$'\n'*}
    prompt_git_root=""
    if [[ "$git_info" == *$'\n'* ]]; then
        prompt_git_root=${git_info#*$'\n'}
    fi
}

find_git_branch() {
  # Based on: http://stackoverflow.com/a/13003854/170413
  local branch
  if [[ -n "$prompt_git_dir" ]] && branch=$(git rev-parse --abbrev-ref HEAD 2> /dev/null); then
    if [[ "$branch" == "HEAD" ]]; then
      branch='detached*'
    fi
    git_branch=$'\ue725'"($branch)"
  else
    git_branch=""
  fi
}

find_git_dirty() {
  local status=""
  if [[ -n "$prompt_git_root" ]]; then
    status=$(git status --porcelain 2> /dev/null)
  fi
  if [[ "$status" != "" ]]; then
    git_dirty=$'\uf192'
  else
    git_dirty=''
  fi
}

git_operation_status() {
    local git_dir="$prompt_git_dir"
    git_state=""
    
    if [ -d "$git_dir" ]; then
        # Check for rebase
        if [ -d "$git_dir/rebase-merge" ]; then
            local step=$(cat "$git_dir/rebase-merge/msgnum" 2>/dev/null)
            local total=$(cat "$git_dir/rebase-merge/end" 2>/dev/null)
            if [ -n "$step" ] && [ -n "$total" ]; then
                git_state="[REBASE $step/$total]"
            else
                git_state="[REBASE]"
            fi
        elif [ -d "$git_dir/rebase-apply" ]; then
            local step=$(cat "$git_dir/rebase-apply/next" 2>/dev/null)
            local total=$(cat "$git_dir/rebase-apply/last" 2>/dev/null)
            if [ -n "$step" ] && [ -n "$total" ]; then
                git_state="[REBASE $step/$total]"
            else
                git_state="[REBASE]"
            fi
        # Check for cherry-pick
        elif [ -f "$git_dir/CHERRY_PICK_HEAD" ]; then
            git_state="[CHERRY-PICK]"
        elif [ -f "$git_dir/MERGE_HEAD" ]; then
            git_state="[MERGE]"
        elif [ -f "$git_dir/REVERT_HEAD" ]; then
            git_state="[REVERT]"
        elif [ -f "$git_dir/BISECT_LOG" ]; then
            local bisect_count=$(grep -c "^git bisect" "$git_dir/BISECT_LOG" 2>/dev/null)
            if [ -n "$bisect_count" ]; then
                git_state="[BISECT $bisect_count]"
            else
                git_state="[BISECT]"
            fi
        fi
    fi
}

check_disk_space() {
    # Refresh once a minute, or when the directory or threshold changes.
    local threshold=${DISK_THRESHOLD:-80}
    if [[ -n "${__prompt_disk_checked_at+x}" &&
          "$PWD" == "$__prompt_disk_pwd" &&
          "$threshold" == "$__prompt_disk_threshold" ]] &&
       (( SECONDS - __prompt_disk_checked_at < 60 )); then
        return
    fi
    local capacity=$(df -Pk . | awk 'NR==2 {print $5}')
    __prompt_disk_checked_at=$SECONDS
    __prompt_disk_pwd=$PWD
    __prompt_disk_threshold=$threshold
    disk_full=''
    # Check if capacity is a number with % (valid filesystem)
    if [[ "$capacity" =~ ^[0-9]+%$ ]]; then
        # Remove the % sign and convert to number
        local current_usage=${capacity/\%/}
        if [ "$current_usage" -gt "$threshold" ]; then
            disk_full=" "$'\uf0c7'" "
        fi
    fi
}

format_pwd() {
    local dir="$PWD"

    if [[ -n "$prompt_git_root" &&
          ( "$dir" == "$prompt_git_root" || "$dir" == "$prompt_git_root/"* ) ]]; then
        local repo_name=${prompt_git_root##*/}
        dir="${repo_name}${dir#$prompt_git_root}"
    fi

    # Replace home directory with ~
    if [[ "$dir" == "$HOME" || "$dir" == "$HOME/"* ]]; then
        dir="~${dir#$HOME}"
    fi
    
    # Keep the last four components of long paths without spawning commands.
    local slashes=${dir//[^\/]/}
    if (( ${#slashes} > 4 )); then
        local parent="$dir" tail=${dir##*/} i
        for ((i = 1; i < 4; i++)); do
            parent=${parent%/*}
            tail="${parent##*/}/$tail"
        done
        dir=".../$tail"
    fi

    formated_pwd="$dir"
}

# Show the hostname when not on the main machine
host_prompt=""
if [[ "$(hostname -s)" != "MacBookPro" ]]; then
    host_prompt="\[${PEACH}\]\h\[${RESET}\] "
fi

if [[ "$TERM_PROGRAM" == "vscode" ]]; then
    # Do not use PROMPT_COMMAND as it conflicts with Cursor's run in terminal mode
    # It doesn't even like to define it here...
    PS1="${host_prompt}\[${TEAL}\]\w\[${RESET}\]\[${GREEN}\]${ARROW}\[${RESET}\] "
else
    # The announce_* hooks live in bashrc.sh. They are added here, not there:
    # ~/.bashrc sources prompt.sh again after bashrc.sh, and that would drop them.
    PROMPT_COMMAND="update_git_info; find_git_branch; find_git_dirty; check_disk_space; format_pwd; git_operation_status; announce_aws_portal; announce_github_repo;"

    # PS1="\[${FLAMINGO}\]\${git_dirty}\[${RESET}\] \[${BLUE}\]\${formated_pwd}\[${RESET}\] \[${LAVENDER}\]\${git_branch}\[${RESET}\] \[${RED}\]\${disk_full}\[${RESET}\] > "
    PS1="\[$START_PROMPT\]${host_prompt}\[${TEAL}\]\${formated_pwd}\[${RESET}\] \[${MAUVE}\]\${git_branch}\[${RESET}\]\[${YELLOW}\]\${git_state}\[${RESET}\]\[${PEACH}\]\${git_dirty}\[${RESET}\]\[${BLINK}${RED}\]\${disk_full}\[${RESET}\]\[${GREEN}\]${ARROW}\[${RESET}\]\[$STOP_PROMPT\] "
fi

