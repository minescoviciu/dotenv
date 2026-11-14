#!/bin/bash

# Claude Code Statusline - 4-line display, in the layout of the pi statusline
# in AI/pi/extensions/statusline.ts
# Line 1: model effort permission | tokens used/total | %used | last response
# Line 2: pwd git_branch | session tokens in/out and cost
# Line 3: current: <bar> reset | weekly: <bar> reset
# Line 4: session id

# ── Colors (Catppuccin Mocha) ──────────────────────────────────────
TEXT=$'\033[38;2;205;214;244m'
LAVENDER=$'\033[38;2;180;190;254m'
RED=$'\033[38;2;243;139;168m'
PEACH=$'\033[38;2;250;179;135m'
YELLOW=$'\033[38;2;249;226;175m'
GREEN=$'\033[38;2;166;227;161m'
TEAL=$'\033[38;2;148;226;213m'
BLUE=$'\033[38;2;137;180;250m'
MAUVE=$'\033[38;2;203;166;247m'
DIM=$'\033[2m'
RESET=$'\033[0m'

SEP=" ${DIM}|${RESET} "

# ── Read stdin JSON ────────────────────────────────────────────────
input=$(cat)
if [[ -z "$input" ]]; then
    printf "Claude"
    exit 0
fi

# Debug: dump raw JSON for inspection
echo "$input" > /tmp/claude-statusline-debug.json

# Parse fields individually (robust across bash versions)
model=$(echo "$input" | jq -r 'if .model | type == "object" then .model.id // .model.display_name // "" else .model // "" end')
permission_mode=$(echo "$input" | jq -r '.permission_mode // ""')
current_dir=$(echo "$input" | jq -r '.workspace.current_dir // ""')
session_id=$(echo "$input" | jq -r '.session_id // ""')
effort=$(echo "$input" | jq -r '.effort.level // ""')
total_in=$(echo "$input" | jq -r '.context_window.total_input_tokens // 0')
total_out=$(echo "$input" | jq -r '.context_window.total_output_tokens // 0')
cost=$(echo "$input" | jq -r '.cost.total_cost_usd // 0')
ctx_size=$(echo "$input" | jq -r '.context_window.context_window_size // 0')
used_pct=$(echo "$input" | jq -r '.context_window.used_percentage // 0')

# Rate limits come straight from the statusline JSON: percent used plus the
# reset time as an epoch.
IFS=$'\t' read -r five_hour_pct seven_day_pct five_hour_reset seven_day_reset <<< \
    "$(echo "$input" | jq -r '[
        (.rate_limits.five_hour.used_percentage // "" | tostring),
        (.rate_limits.seven_day.used_percentage // "" | tostring),
        (.rate_limits.five_hour.resets_at // "" | tostring),
        (.rate_limits.seven_day.resets_at // "" | tostring)
    ] | @tsv')"

# ── Helpers ────────────────────────────────────────────────────────
format_number() {
    LC_NUMERIC=en_US.UTF-8 printf "%'d" "$1" 2>/dev/null || printf "%d" "$1"
}

format_tokens() {
    local n=$1
    if (( n >= 1000000 )); then
        local whole=$(( n / 1000000 ))
        local frac=$(( (n % 1000000) / 100000 ))
        printf "%d.%dm" "$whole" "$frac"
    elif (( n >= 1000 )); then
        printf "%dk" "$(( n / 1000 ))"
    else
        printf "%d" "$n"
    fi
}

token_color() {
    local pct=$1
    if (( pct > 80 )); then printf "%s" "$RED"
    elif (( pct > 50 )); then printf "%s" "$YELLOW"
    else printf "%s" "$GREEN"; fi
}

bar_color() {
    local pct=$1
    if (( pct >= 90 )); then printf "%s" "$RED"
    elif (( pct >= 70 )); then printf "%s" "$YELLOW"
    elif (( pct >= 50 )); then printf "%s" "$PEACH"
    else printf "%s" "$GREEN"; fi
}

progress_bar() {
    local pct=$1
    (( pct < 0 )) && pct=0
    (( pct > 100 )) && pct=100
    local filled=$(( pct * 10 / 100 ))
    local empty=$(( 10 - filled ))
    local color
    color=$(bar_color "$pct")

    local bar=""
    for (( i=0; i<filled; i++ )); do bar+="●"; done
    local empty_bar=""
    for (( i=0; i<empty; i++ )); do empty_bar+="○"; done

    printf "%s%s%s%s%s %s%d%%%s" "$color" "$bar" "$DIM" "$empty_bar" "$RESET" "$color" "$pct" "$RESET"
}

# GNU date takes -d @EPOCH, BSD date on macOS takes -r EPOCH.
format_epoch() {
    date -d "@$1" "$2" 2>/dev/null || date -r "$1" "$2"
}

format_reset_time() {
    local epoch="$1"
    local style="$2" # "time" or "datetime"
    [[ -z "$epoch" ]] && return

    if [[ "$style" == "time" ]]; then
        format_epoch "$epoch" "+%H:%M"
    else
        format_epoch "$epoch" "+%b %-d, %H:%M" | tr '[:upper:]' '[:lower:]'
    fi
}

# ══════════════════════════════════════════════════════════════════
# BUILD LINE 1: model effort permission | tokens | last response
# ══════════════════════════════════════════════════════════════════
line1=""

# Model
case "$model" in
    *opus*)   line1+="${BLUE}🔮 ${model}${RESET}" ;;
    *sonnet*) line1+="${BLUE}🤖 ${model}${RESET}" ;;
    *haiku*)  line1+="${BLUE}⚡ ${model}${RESET}" ;;
    "")       line1+="${BLUE}Claude${RESET}" ;;
    *)        line1+="${BLUE}🤖 ${model}${RESET}" ;;
esac

# Effort level
[[ -n "$effort" ]] && line1+=" ${YELLOW}${effort}${RESET}"

# Permission mode
case "$permission_mode" in
    plan)        line1+=" ${YELLOW}⏸plan${RESET}" ;;
    auto-accept) line1+=" ${YELLOW}⏵⏵auto${RESET}" ;;
esac

# Token usage
if (( ctx_size > 0 )); then
    pct_used=$used_pct
    used=$(( ctx_size * pct_used / 100 ))

    tc=$(token_color "$pct_used")

    line1+="${SEP}${TEXT}$(format_tokens $used)/$(format_tokens $ctx_size)${RESET}"
    line1+="${SEP}${tc}${pct_used}%${RESET} ${DIM}($(format_number $used))${RESET} ${TEXT}used${RESET}"
fi

# Time of the last response, stamped by the Stop hook (last-response-hook.sh)
if [[ -n "$session_id" && -r "/tmp/claude-last-response-${session_id}" ]]; then
    last_response=$(<"/tmp/claude-last-response-${session_id}")
    [[ -n "$last_response" ]] && line1+="${SEP}${LAVENDER}last ${last_response}${RESET}"
fi

# ══════════════════════════════════════════════════════════════════
# BUILD LINE 2: pwd git branch | session tokens and cost
# ══════════════════════════════════════════════════════════════════
# PWD (replace $HOME with ~)
dir=$current_dir
[[ "$dir" == "$HOME"* ]] && dir="~${dir#"$HOME"}"
line2="${TEAL}${dir}${RESET}"

# Git branch
if cd "$current_dir" 2>/dev/null; then
    branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null)
    if [[ -n "$branch" ]]; then
        [[ "$branch" == "HEAD" ]] && branch="detached*"
        line2+="${MAUVE}  ${branch}${RESET}"
    fi
fi

# Session tokens in/out and cost
if (( total_in > 0 || total_out > 0 )); then
    line2+="${SEP}${DIM}↑$(format_tokens $total_in) ↓$(format_tokens $total_out)"
    line2+=" \$$(printf "%.3f" "$cost")${RESET}"
fi

# ══════════════════════════════════════════════════════════════════
# BUILD LINE 3: current bar reset | weekly bar reset
# ══════════════════════════════════════════════════════════════════
line3=""
if [[ -n "$five_hour_pct" || -n "$seven_day_pct" ]]; then
    line3+="${TEXT}current:${RESET} $(progress_bar "${five_hour_pct:-0}")"
    [[ -n "$five_hour_reset" ]] && line3+=" ${LAVENDER}$(format_reset_time "$five_hour_reset" time)${RESET}"
    line3+="${SEP}${TEXT}weekly:${RESET} $(progress_bar "${seven_day_pct:-0}")"
    [[ -n "$seven_day_reset" ]] && line3+=" ${LAVENDER}$(format_reset_time "$seven_day_reset" datetime)${RESET}"
else
    line3+="${DIM}usage: unavailable${RESET}"
fi

# ══════════════════════════════════════════════════════════════════
# BUILD LINE 4: session id
# ══════════════════════════════════════════════════════════════════
line4="${DIM}session${RESET} ${MAUVE}${session_id:-unknown}${RESET}"

# ── Output ─────────────────────────────────────────────────────────
# Skip empty lines so a missing block leaves no blank row.
out=""
for line in "$line1" "$line2" "$line3" "$line4"; do
    [[ -z "$line" ]] && continue
    [[ -n "$out" ]] && out+=$'\n'
    out+="$line"
done
printf "%s" "$out"
