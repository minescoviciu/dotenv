/**
 * A different line while the agent works, instead of "Working...", with the
 * time the run has taken so far, and what it came to once it settles.
 *
 * The clock starts at agent_start and stops when the run settles, so it counts
 * the whole response -- tool calls, retries and queued follow-ups included --
 * not the current turn. The line changes on every turn, which is also a sign
 * that the run is still moving.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DIM, GREEN, RESET, TEXT } from "./lib/colors.ts";
import { duration } from "./lib/format.ts";

const WIDGET_KEY = "run-total";

/** Whole statements, for the row left behind when a run settles. */
const DONE = ["Nat 20 rolled.", "Logic cooked.", "Tokens sacrificed.", "Bug exorcised.", "XP gained."];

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
		ctx.ui.setWorkingMessage(`${line} ${duration(Date.now() - startedAt)}`);
	};

	const stop = () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		startedAt = undefined;
		// No argument restores pi's own working message.
		ctxRef?.ui.setWorkingMessage();
	};

	/** What the run came to, above the input, until the next one starts. */
	const total = (ctx: ExtensionContext, took: string) => {
		if (ctx.mode !== "tui") return;
		const said = DONE[Math.floor(Math.random() * DONE.length)];
		const at = new Date().toTimeString().slice(0, 5);
		ctx.ui.setWidget(WIDGET_KEY, [`${GREEN}✓${RESET} ${TEXT}${said}${RESET} ${DIM}${took}, done at ${at}${RESET}`], {
			placement: "aboveEditor",
		});
	};

	const clearTotal = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setWidget(WIDGET_KEY, undefined);
	};

	pi.on("agent_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctxRef = ctx;
		clearTotal(ctx);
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
		const took = startedAt === undefined ? undefined : duration(Date.now() - startedAt);
		stop();
		if (took) total(ctx, took);
	});

	// A session switch replaces the context the timer paints through.
	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		stop();
		clearTotal(ctx);
	});

	pi.on("session_shutdown", () => {
		if (timer) clearInterval(timer);
		timer = undefined;
	});
}
