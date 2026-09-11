/**
 * Statusline that replaces pi's own footer, in the layout of the Claude Code
 * statusline in AI/claude-assets/statusline-command.sh.
 *
 *   🔮 claude-opus-4-5  high | 42k/200k | 21% (42,318) used | last 14:07
 *   ~/dotenv  work | ↑12.4k ↓3.1k $0.412
 *   session pi-statusline
 *
 * Quota bars (the "current" and "weekly" rows of the Claude statusline) are
 * missing: pi has no rate-limit data of its own. The provider sends it in the
 * response headers, so every header with "ratelimit" in the name is written to
 * DEBUG_FILE. Read that file to learn the real header names, then add the bars.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";

const DEBUG_FILE = "/tmp/pi-statusline-ratelimit.jsonl";

// Catppuccin Mocha, same palette as the Claude statusline.
const TEXT = "\x1b[38;2;205;214;244m";
const LAVENDER = "\x1b[38;2;180;190;254m";
const RED = "\x1b[38;2;243;139;168m";
const YELLOW = "\x1b[38;2;249;226;175m";
const GREEN = "\x1b[38;2;166;227;161m";
const TEAL = "\x1b[38;2;148;226;213m";
const MAUVE = "\x1b[38;2;203;166;247m";
const BLUE = "\x1b[38;2;137;180;250m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const SEP = ` ${DIM}|${RESET} `;

/** The shape of the usage the assistant messages carry. */
type UsageLike = {
	input: number;
	output: number;
	cost: { total: number };
};

let lastResponse: string | undefined;

/** 42318 -> "42k", 1300000 -> "1.3m" */
function formatTokens(n: number): string {
	if (n >= 1_000_000) return `${Math.floor(n / 1_000_000)}.${Math.floor((n % 1_000_000) / 100_000)}m`;
	if (n >= 1000) return `${Math.floor(n / 1000)}k`;
	return String(n);
}

function tokenColor(percent: number): string {
	if (percent > 80) return RED;
	if (percent > 50) return YELLOW;
	return GREEN;
}

function modelLabel(id: string): string {
	if (id.includes("opus")) return `🔮 ${id}`;
	if (id.includes("sonnet")) return `🤖 ${id}`;
	if (id.includes("haiku")) return `⚡ ${id}`;
	return `🤖 ${id}`;
}

function shortenPath(path: string): string {
	const home = homedir();
	return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

/** Session totals, the numbers pi's own footer carries. */
function sessionTotals(ctx: ExtensionContext): { input: number; output: number; cost: number } {
	let input = 0;
	let output = 0;
	let cost = 0;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const usage = (entry.message as unknown as { usage?: UsageLike }).usage;
		if (!usage) continue;
		input += usage.input;
		output += usage.output;
		cost += usage.cost.total;
	}
	return { input, output, cost };
}

function lines(ctx: ExtensionContext, branch: string | null | undefined): string[] {
	// Line 1: model, thinking level, context usage, time of the last response.
	let line1 = `${BLUE}${modelLabel(ctx.model?.id ?? "no model")}${RESET}`;
	if (ctx.thinkingLevel && ctx.thinkingLevel !== "off") {
		line1 += ` ${YELLOW}${ctx.thinkingLevel}${RESET}`;
	}
	const usage = ctx.getContextUsage();
	if (usage?.tokens != null && usage.percent != null) {
		const percent = Math.round(usage.percent);
		line1 += `${SEP}${TEXT}${formatTokens(usage.tokens)}/${formatTokens(usage.contextWindow)}${RESET}`;
		line1 += `${SEP}${tokenColor(percent)}${percent}%${RESET}`;
		line1 += ` ${DIM}(${usage.tokens.toLocaleString("en-US")})${RESET} ${TEXT}used${RESET}`;
	}
	if (lastResponse) line1 += `${SEP}${LAVENDER}last ${lastResponse}${RESET}`;

	// Line 2: working directory, git branch, and the session cost.
	let line2 = `${TEAL}${shortenPath(ctx.cwd)}${RESET}`;
	if (branch) line2 += `${MAUVE}  ${branch}${RESET}`;
	const totals = sessionTotals(ctx);
	if (totals.input > 0 || totals.output > 0) {
		line2 += `${SEP}${DIM}↑${formatTokens(totals.input)} ↓${formatTokens(totals.output)}`;
		line2 += ` $${totals.cost.toFixed(3)}${RESET}`;
	}

	// Line 3: session name, which pi sets from the first prompt.
	const name = ctx.sessionManager.getSessionName() || ctx.sessionManager.getSessionId();
	const line3 = `${DIM}session${RESET} ${MAUVE}${name}${RESET}`;

	return [line1, line2, line3];
}

export default function (pi: ExtensionAPI) {
	// Set by the footer factory, so the events below can ask for a redraw.
	let requestRender: (() => void) | undefined;
	let installed = false;

	/**
	 * Install the footer. Runs on several events, not only session_start: the
	 * extension runner holds a no-op setFooter until an interactive UI is
	 * attached, so the call at startup can land on the stub and do nothing.
	 */
	const install = (ctx: ExtensionContext): void => {
		if (installed || ctx.mode !== "tui") return;
		installed = true;
		// Clear the widget an earlier version of this extension left behind.
		ctx.ui.setWidget("statusline", undefined);
		ctx.ui.setFooter((tui, _theme, footerData) => {
			requestRender = () => tui.requestRender();
			const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
			return {
				dispose: () => {
					requestRender = undefined;
					unsubscribe();
				},
				invalidate() {},
				// pi rejects any line wider than the terminal, so clip every one.
				render: (width: number) =>
					lines(ctx, footerData.getGitBranch()).map((line) => truncateToWidth(line, width)),
			};
		});
	};

	/** Toggle the statusline, to tell a missing footer from a stale one. */
	pi.registerCommand("statusline", {
		description: "Toggle the custom statusline footer",
		handler: async (_args, ctx) => {
			if (installed) {
				ctx.ui.setFooter(undefined);
				installed = false;
				requestRender = undefined;
				ctx.ui.notify("Statusline off, pi's own footer restored", "info");
				return;
			}
			install(ctx);
			ctx.ui.notify(installed ? "Statusline on" : "Statusline needs the interactive TUI", "info");
		},
	});

	/**
	 * A new session, a fork or a switch invalidates the old one, and pi clears
	 * every extension's UI with it -- our footer included. The flag has to go
	 * back down, and the factory has to close over the new context, or the
	 * statusline disappears for the rest of the run and the footer still reads
	 * from a session that no longer exists.
	 */
	pi.on("session_start", (_event, ctx) => {
		installed = false;
		requestRender = undefined;
		install(ctx);
	});

	// A turn ends every time the model stops, so this is where usage moves.
	pi.on("turn_end", (_event, ctx) => {
		install(ctx);
		requestRender?.();
	});
	pi.on("model_select", (_event, ctx) => {
		install(ctx);
		requestRender?.();
	});
	pi.on("thinking_level_select", () => requestRender?.());

	pi.on("agent_end", (_event, ctx) => {
		lastResponse = new Date().toTimeString().slice(0, 5);
		install(ctx);
		requestRender?.();
	});

	// Groundwork for the quota bars. Records the rate-limit headers, plus the
	// full header set of the first response, since a provider that reports
	// quota under some other name is invisible to the filter.
	let headersLogged = false;
	pi.on("after_provider_response", (event, ctx) => {
		const limits = Object.entries(event.headers).filter(([key]) => key.toLowerCase().includes("ratelimit"));
		const first = !headersLogged;
		headersLogged = true;
		if (limits.length === 0 && !first) return;
		const record = {
			provider: ctx.model?.provider,
			model: ctx.model?.id,
			status: event.status,
			limits: Object.fromEntries(limits),
			...(first ? { allHeaders: event.headers } : {}),
		};
		try {
			appendFileSync(DEBUG_FILE, `${JSON.stringify(record)}\n`);
		} catch {
			// A statusline must never break a turn.
		}
	});
}
