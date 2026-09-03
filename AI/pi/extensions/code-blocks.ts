/**
 * Copies a fenced code block from the conversation into the tmux paste buffer,
 * so a command in a reply can be run without selecting it with the mouse.
 *
 * Ctrl+Alt+C or /copy opens a copy mode in the spirit of tmux: n and p step
 * through the blocks newest first, the current one is shown in full, and Enter
 * or y copies it and closes. Outside tmux it falls back to
 * scripts/wezterm.py clipboard, the same path AI/claude-assets uses for its
 * notifications.
 *
 * The block is shown in an overlay rather than by scrolling to it: pi gives
 * extensions no way to move the transcript viewport.
 *
 * Pair it with "markdown": { "codeBlockIndent": "" } in settings.json, which
 * drops the two leading spaces pi puts in front of code so a mouse selection
 * copies the code and nothing else.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const FENCE = /```([^\n`]*)\n([\s\S]*?)```/g;
const MAX_BLOCKS = 20;
const PREVIEW_ROWS = 16;
const WEZTERM = join(homedir(), ".config", "scripts", "wezterm.py");

interface Block {
	language: string;
	code: string;
}

/** Fenced blocks from the assistant messages on this branch, newest first. */
function collectBlocks(ctx: ExtensionContext): Block[] {
	const blocks: Block[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const content = (entry.message as unknown as { content?: unknown }).content;
		const parts = typeof content === "string" ? [content] : Array.isArray(content) ? content : [];
		for (const part of parts) {
			const text = typeof part === "string" ? part : (part as { type?: string; text?: string }).text;
			if (typeof text !== "string") continue;
			for (const match of text.matchAll(FENCE)) {
				const code = match[2].replace(/\n+$/, "");
				if (code.trim()) blocks.push({ language: match[1].trim(), code });
			}
		}
	}
	return blocks.reverse().slice(0, MAX_BLOCKS);
}

export default function (pi: ExtensionAPI) {
	/** Into the tmux buffer, and the system clipboard with it. */
	const copy = async (code: string, ctx: ExtensionContext) => {
		const lines = code.split("\n").length;
		if (process.env.TMUX) {
			const file = join(tmpdir(), `pi-code-block-${process.pid}`);
			try {
				writeFileSync(file, code);
				// -w also sends it to the system clipboard through OSC 52.
				const result = await pi.exec("tmux", ["load-buffer", "-w", file], { timeout: 5000 });
				if (result.code !== 0) {
					ctx.ui.notify(`tmux load-buffer failed: ${result.stderr.trim()}`, "error");
					return;
				}
			} finally {
				try {
					unlinkSync(file);
				} catch {
					// A leftover temp file is not worth a message.
				}
			}
			ctx.ui.notify(`Copied ${lines} lines to the tmux buffer`, "info");
			return;
		}
		await pi.exec(WEZTERM, ["clipboard", code], { timeout: 5000 });
		ctx.ui.notify(`Copied ${lines} lines to the clipboard`, "info");
	};

	/** Copy mode: step through the blocks and yank the one on screen. */
	const copyMode = async (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		const blocks = collectBlocks(ctx);
		if (blocks.length === 0) {
			ctx.ui.notify("No code block in this conversation", "warning");
			return;
		}

		await ctx.ui.custom<null>((tui, theme, _keybindings, done) => {
			let index = 0;
			let scroll = 0;
			let cachedLines: string[] | undefined;

			const refresh = () => {
				cachedLines = undefined;
				tui.requestRender();
			};

			const move = (delta: number) => {
				index = (index + delta + blocks.length) % blocks.length;
				scroll = 0;
				refresh();
			};

			const handleInput = (data: string) => {
				if (matchesKey(data, "n") || matchesKey(data, "j")) return move(1);
				if (matchesKey(data, "p") || matchesKey(data, "k")) return move(-1);
				if (matchesKey(data, "g")) {
					index = 0;
					scroll = 0;
					return refresh();
				}
				if (matchesKey(data, "shift+g")) {
					index = blocks.length - 1;
					scroll = 0;
					return refresh();
				}
				if (matchesKey(data, Key.down)) {
					const lines = blocks[index].code.split("\n").length;
					scroll = Math.min(Math.max(0, lines - PREVIEW_ROWS), scroll + 1);
					return refresh();
				}
				if (matchesKey(data, Key.up)) {
					scroll = Math.max(0, scroll - 1);
					return refresh();
				}
				if (matchesKey(data, Key.enter) || matchesKey(data, "y")) {
					// Copy runs after the overlay closes, so its notice is visible.
					const code = blocks[index].code;
					done(null);
					void copy(code, ctx);
					return;
				}
				if (matchesKey(data, Key.escape) || matchesKey(data, "q")) done(null);
			};

			const render = (width: number): string[] => {
				if (cachedLines) return cachedLines;
				const renderWidth = Math.max(20, width);
				const block = blocks[index];
				const codeLines = block.code.split("\n");
				const rule = theme.fg("accent", "─".repeat(renderWidth));
				const lines: string[] = [rule];

				const head = ` copy mode · block ${index + 1}/${blocks.length} · ${block.language || "text"} · ${codeLines.length} lines`;
				lines.push(theme.fg("accent", head));
				lines.push(rule);

				const gutter = String(codeLines.length).length;
				const window = codeLines.slice(scroll, scroll + PREVIEW_ROWS);
				window.forEach((code, offset) => {
					const number = String(scroll + offset + 1).padStart(gutter, " ");
					const room = renderWidth - gutter - 4;
					const shown = code.length > room ? `${code.slice(0, Math.max(1, room - 1))}…` : code;
					lines.push(`${theme.fg("dim", ` ${number} │ `)}${theme.fg("text", shown)}`);
				});
				if (codeLines.length > scroll + PREVIEW_ROWS) {
					lines.push(theme.fg("dim", `     … ${codeLines.length - scroll - PREVIEW_ROWS} more lines, ↓ to scroll`));
				}

				lines.push(rule);
				lines.push(theme.fg("dim", " n/p block · g/G first/last · ↑↓ scroll · Enter copy · Esc quit"));
				lines.push(rule);
				// pi rejects any line wider than the terminal, so clip every one.
				cachedLines = lines.map((line) => truncateToWidth(line, renderWidth));
				return cachedLines;
			};

			return {
				render,
				invalidate: () => {
					cachedLines = undefined;
				},
				handleInput,
			};
		});
	};

	// Not "copy": pi has a built-in /copy and skips a clashing name.
	pi.registerCommand("yank", {
		description: "Step through the code blocks and copy one to the tmux buffer",
		handler: async (_args, ctx) => copyMode(ctx),
	});

	pi.registerShortcut("ctrl+alt+c", {
		description: "Copy mode: step through the code blocks",
		handler: (ctx) => copyMode(ctx),
	});
}
