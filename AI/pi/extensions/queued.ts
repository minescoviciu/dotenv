/**
 * Shows the messages you queued while the agent works, right above the input
 * line, and ticks each one when the model has read it.
 *
 * pi tells extensions only whether something is queued, not what, so the text
 * is mirrored from the input event. A queued message reaches the model as a
 * user message in the session branch, which is what marks it read.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const WIDGET_KEY = "queued";
const MAX_ROWS = 6;

// Catppuccin Mocha, same palette as the statusline.
const GREEN = "\x1b[38;2;166;227;161m";
const YELLOW = "\x1b[38;2;249;226;175m";
const TEXT = "\x1b[38;2;205;214;244m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

interface Queued {
	text: string;
	behavior: "steer" | "followUp";
	readAt?: string;
}

/** One line, short enough to sit above the editor without wrapping. */
function oneLine(text: string, room: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > room ? `${flat.slice(0, Math.max(1, room - 1))}…` : flat;
}

/** Widgets are handed no width, so the terminal is the only source. */
function textRoom(): number {
	const columns = process.stdout.columns ?? 80;
	// Room left after the mark, the label and the spaces around them.
	return Math.max(16, columns - 24);
}

/** The text of every user message on the current branch. */
function userMessages(ctx: ExtensionContext): string[] {
	const texts: string[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		const content = (entry.message as unknown as { content?: unknown }).content;
		if (typeof content === "string") {
			texts.push(content);
			continue;
		}
		if (!Array.isArray(content)) continue;
		for (const block of content) {
			const part = block as { type?: string; text?: string };
			if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
		}
	}
	return texts;
}

export default function (pi: ExtensionAPI) {
	let queue: Queued[] = [];

	const render = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		if (queue.length === 0) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const shown = queue.slice(0, MAX_ROWS);
		const room = textRoom();
		const lines = shown.map((item) => {
			const text = oneLine(item.text, room);
			if (item.readAt) return `${GREEN}✓${RESET} ${DIM}read ${item.readAt}${RESET} ${TEXT}${text}${RESET}`;
			const mark = item.behavior === "steer" ? "→" : "⇥";
			return `${YELLOW}${mark}${RESET} ${DIM}${item.behavior}${RESET} ${TEXT}${text}${RESET}`;
		});
		if (queue.length > shown.length) {
			lines.push(`${DIM}  +${queue.length - shown.length} more queued${RESET}`);
		}
		ctx.ui.setWidget(WIDGET_KEY, lines, { placement: "aboveEditor" });
	};

	/** Tick every queued message the model has since read. */
	const reconcile = (ctx: ExtensionContext) => {
		if (queue.length === 0) return;
		const delivered = userMessages(ctx).map((text) => text.trim());
		let changed = false;
		for (const item of queue) {
			if (item.readAt) continue;
			if (!delivered.includes(item.text.trim())) continue;
			item.readAt = new Date().toTimeString().slice(0, 8);
			changed = true;
		}
		if (changed) render(ctx);
	};

	pi.on("input", (event, ctx) => {
		// streamingBehavior is set only while the agent runs, which is the queue.
		if (!event.streamingBehavior || !event.text.trim()) return;
		queue.push({ text: event.text, behavior: event.streamingBehavior });
		render(ctx);
	});

	pi.on("turn_start", (_event, ctx) => reconcile(ctx));
	pi.on("message_start", (_event, ctx) => reconcile(ctx));
	pi.on("turn_end", (_event, ctx) => reconcile(ctx));
	pi.on("agent_end", (_event, ctx) => reconcile(ctx));

	// Nothing is queued once the run settles: it was read, or it went back to
	// the editor when you aborted.
	pi.on("agent_settled", (_event, ctx) => {
		if (queue.length === 0) return;
		queue = [];
		render(ctx);
	});

	pi.on("session_start", (_event, ctx) => {
		queue = [];
		render(ctx);
	});
}
