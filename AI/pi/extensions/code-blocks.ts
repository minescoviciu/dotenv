/**
 * Copies a fenced code block from the conversation into the tmux paste buffer,
 * so a command in a reply can be run without selecting it with the mouse.
 *
 * Ctrl+Alt+C or /copy. One block copies straight away, several open a picker,
 * newest first. Outside tmux it falls back to scripts/wezterm.py clipboard,
 * the same path AI/claude-assets uses for its notifications.
 *
 * Pair it with "markdown": { "codeBlockIndent": "" } in settings.json, which
 * drops the two leading spaces pi puts in front of code so a mouse selection
 * copies the code and nothing else.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const FENCE = /```([^\n`]*)\n([\s\S]*?)```/g;
const MAX_BLOCKS = 20;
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

/** One line describing a block, for the picker. */
function describe(block: Block, index: number): string {
	const lines = block.code.split("\n");
	const first = lines[0].length > 60 ? `${lines[0].slice(0, 59)}…` : lines[0];
	const count = lines.length === 1 ? "1 line" : `${lines.length} lines`;
	return `${index + 1}. ${block.language || "text"} · ${count} · ${first}`;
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

	const pickAndCopy = async (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		const blocks = collectBlocks(ctx);
		if (blocks.length === 0) {
			ctx.ui.notify("No code block in this conversation", "warning");
			return;
		}
		if (blocks.length === 1) {
			await copy(blocks[0].code, ctx);
			return;
		}
		const labels = blocks.map(describe);
		const picked = await ctx.ui.select("Copy which code block?", labels);
		if (picked === undefined) return;
		const index = labels.indexOf(picked);
		if (index >= 0) await copy(blocks[index].code, ctx);
	};

	pi.registerCommand("copy", {
		description: "Copy a code block from the conversation to the tmux buffer",
		handler: async (_args, ctx) => pickAndCopy(ctx),
	});

	pi.registerShortcut("ctrl+alt+c", {
		description: "Copy a code block to the tmux buffer",
		handler: (ctx) => pickAndCopy(ctx),
	});
}
