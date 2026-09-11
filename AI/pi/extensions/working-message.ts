/**
 * A different line while the agent works, instead of "Working...", with the
 * time the run has taken so far.
 *
 * The clock starts at agent_start and stops when the run settles, so it counts
 * the whole response -- tool calls, retries and queued follow-ups included --
 * not the current turn. The line changes on every turn, which is also a sign
 * that the run is still moving.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const LINES = [
	"Rolling for initiative",
	"Doing God's work",
	"Farming the tokens",
	"Praying to the compiler",
	"Sacrificing a few tokens",
	"Taming the wild pointer",
	"Buffering the vibes",
	"Rubbing the lucky rubber duck",
];

/** 9s, then 1m 09s. */
function sinceStart(startedAt: number): string {
	const seconds = Math.floor((Date.now() - startedAt) / 1000);
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export default function (pi: ExtensionAPI) {
	let last = -1;
	let startedAt: number | undefined;
	let line = "";
	let timer: NodeJS.Timeout | undefined;
	let ctxRef: ExtensionContext | undefined;

	/** Random, but never the same line twice in a row. */
	const pick = (): string => {
		if (LINES.length < 2) return LINES[0];
		let index = last;
		while (index === last) index = Math.floor(Math.random() * LINES.length);
		last = index;
		return LINES[index];
	};

	const paint = () => {
		const ctx = ctxRef;
		if (!ctx || startedAt === undefined) return;
		ctx.ui.setWorkingMessage(`${line} ${sinceStart(startedAt)}`);
	};

	const stop = () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		startedAt = undefined;
		// No argument restores pi's own working message.
		ctxRef?.ui.setWorkingMessage();
	};

	pi.on("agent_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctxRef = ctx;
		startedAt = Date.now();
		line = pick();
		paint();
		timer ??= setInterval(paint, 1000);
	});

	// A new line each turn, on the clock the run started.
	pi.on("turn_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctxRef = ctx;
		startedAt ??= Date.now();
		line = pick();
		paint();
		timer ??= setInterval(paint, 1000);
	});

	pi.on("agent_settled", (_event, ctx) => {
		ctxRef = ctx;
		stop();
	});

	// A session switch replaces the context the timer paints through.
	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		stop();
	});

	pi.on("session_shutdown", () => {
		if (timer) clearInterval(timer);
		timer = undefined;
	});
}
