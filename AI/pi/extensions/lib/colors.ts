/**
 * Catppuccin Mocha, the palette the Claude Code statusline in
 * AI/claude-assets/statusline-command.sh uses. Shared so the footer, the
 * queued prompts and the subagent widget cannot drift apart.
 *
 * Raw escapes rather than theme.fg(): a widget is handed strings, not a theme.
 */
export const TEXT = "\x1b[38;2;205;214;244m";
export const LAVENDER = "\x1b[38;2;180;190;254m";
export const RED = "\x1b[38;2;243;139;168m";
export const YELLOW = "\x1b[38;2;249;226;175m";
export const GREEN = "\x1b[38;2;166;227;161m";
export const TEAL = "\x1b[38;2;148;226;213m";
export const MAUVE = "\x1b[38;2;203;166;247m";
export const BLUE = "\x1b[38;2;137;180;250m";
export const DIM = "\x1b[2m";
export const RESET = "\x1b[0m";
