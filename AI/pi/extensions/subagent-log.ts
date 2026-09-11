/**
 * /subagent-log: read back what a subagent did, in an overlay.
 *
 * subagent-async.ts writes each finished run to the session as a `subagent-run`
 * custom entry holding the child's whole transcript. Older sessions carry the
 * same thing on the result of the blocking `subagent` tool, under
 * details.results[], and both are read here. So a run can be replayed long
 * after the collapsed view in the transcript scrolled away, and reading it
 * disturbs nothing: the overlay draws over the session and leaves when you
 * close it.
 *
 * A child runs with --no-session, so this record is the only copy.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

const PAGE = 18;

/** The parts of the subagent result this command reads. */
interface Usage {
	input?: number;
	output?: number;
	cost?: number;
	contextTokens?: number;
	turns?: number;
}

interface ContentItem {
	type?: string;
	text?: string;
	thinking?: string;
	name?: string;
	arguments?: Record<string, unknown>;
}

interface ChildMessage {
	role?: string;
	toolName?: string;
	isError?: boolean;
	content?: ContentItem[] | string;
}

interface Run {
	agent?: string;
	model?: string;
	task?: string;
	exitCode?: number;
	stopReason?: string;
	stderr?: string;
	usage?: Usage;
	messages?: ChildMessage[];
}

function runsFrom(ctx: ExtensionContext): Run[] {
	const runs: Run[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		// A run dispatched with subagent_start records itself.
		if (entry.type === "custom") {
			const custom = entry as unknown as { customType?: string; data?: Run };
			if (custom.customType === "subagent-run" && custom.data) runs.push(custom.data);
			continue;
		}
		// A run from the blocking tool, in a session old enough to have one.
		if (entry.type !== "message") continue;
		const message = entry.message as unknown as { role?: string; toolName?: string; details?: unknown };
		if (message.role !== "toolResult" || message.toolName !== "subagent") continue;
		const results = (message.details as { results?: Run[] } | undefined)?.results;
		if (Array.isArray(results)) runs.push(...results);
	}
	return runs;
}

function formatTokens(n: number): string {
	return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

function usageLine(usage: Usage | undefined): string {
	if (!usage) return "";
	const parts: string[] = [];
	if (usage.turns) parts.push(`${usage.turns} turns`);
	if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
	if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
	if (usage.cost) parts.push(`$${usage.cost.toFixed(4)}`);
	if (usage.contextTokens) parts.push(`ctx:${formatTokens(usage.contextTokens)}`);
	return parts.join(" ");
}

function oneLine(text: string, room: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > room ? `${flat.slice(0, Math.max(1, room - 1))}…` : flat;
}

/** How a tool call is written in the child's transcript. */
function callLine(item: ContentItem): string {
	const args = item.arguments ?? {};
	const value = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : undefined);
	if (item.name === "bash") return `$ ${value("command") ?? ""}`;
	const path = value("path") ?? value("file_path") ?? value("pattern") ?? "";
	return `${item.name ?? "tool"} ${path}`.trim();
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("subagent-log", {
		description: "Read back what a subagent did, in an overlay",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return;
			const runs = runsFrom(ctx);
			if (runs.length === 0) {
				ctx.ui.notify("No subagent has run in this session", "warning");
				return;
			}

			await ctx.ui.custom<null>((tui, theme, _keybindings, done) => {
				let selected = 0;
				let detail = runs.length === 1 ? 0 : -1;
				let scroll = 0;
				let showThinking = false;
				let cachedLines: string[] | undefined;

				const refresh = () => {
					cachedLines = undefined;
					tui.requestRender();
				};

				/** The child transcript as plain rows, ready to page through. */
				const detailRows = (run: Run, width: number): string[] => {
					const rows: string[] = [];
					const room = Math.max(20, width - 4);
					rows.push(theme.fg("muted", `task: ${oneLine(run.task ?? "", room - 6)}`));
					if (run.stderr?.trim()) rows.push(theme.fg("error", `stderr: ${oneLine(run.stderr, room - 8)}`));
					rows.push("");
					for (const message of run.messages ?? []) {
						const content = Array.isArray(message.content) ? message.content : [];
						if (message.role === "toolResult") {
							const text = content.map((item) => item.text ?? "").join(" ");
							const color = message.isError ? "error" : "dim";
							rows.push(theme.fg(color, `  → ${oneLine(text || "(no output)", room - 4)}`));
							continue;
						}
						for (const item of content) {
							if (item.type === "toolCall") {
								rows.push(theme.fg("accent", `  ${oneLine(callLine(item), room - 2)}`));
							} else if (item.type === "thinking") {
								if (showThinking) rows.push(theme.fg("muted", `  ~ ${oneLine(item.thinking ?? "", room - 4)}`));
							} else if (item.type === "text" && item.text?.trim()) {
								const label = message.role === "user" ? theme.fg("muted", "user: ") : "";
								for (const line of item.text.split("\n")) {
									if (line.trim()) rows.push(`  ${label}${theme.fg("text", oneLine(line, room - 2))}`);
								}
							}
						}
					}
					return rows;
				};

				const handleInput = (data: string) => {
					if (detail === -1) {
						if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
							selected = Math.max(0, selected - 1);
							return refresh();
						}
						if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
							selected = Math.min(runs.length - 1, selected + 1);
							return refresh();
						}
						if (matchesKey(data, Key.enter)) {
							detail = selected;
							scroll = 0;
							return refresh();
						}
						if (matchesKey(data, Key.escape) || matchesKey(data, "q")) done(null);
						return;
					}

					if (matchesKey(data, Key.escape)) {
						// One run only: there is no list to go back to.
						if (runs.length === 1) return done(null);
						detail = -1;
						return refresh();
					}
					if (matchesKey(data, "q")) return done(null);
					if (matchesKey(data, "t")) {
						showThinking = !showThinking;
						return refresh();
					}
					if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
						scroll += 1;
						return refresh();
					}
					if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
						scroll = Math.max(0, scroll - 1);
						return refresh();
					}
					if (matchesKey(data, Key.pageDown)) {
						scroll += PAGE;
						return refresh();
					}
					if (matchesKey(data, Key.pageUp)) {
						scroll = Math.max(0, scroll - PAGE);
						return refresh();
					}
					if (matchesKey(data, "g")) {
						scroll = 0;
						return refresh();
					}
				};

				const render = (width: number): string[] => {
					if (cachedLines) return cachedLines;
					const renderWidth = Math.max(24, width);
					const rule = theme.fg("accent", "─".repeat(renderWidth));
					const lines: string[] = [rule];

					if (detail === -1) {
						lines.push(theme.fg("accent", ` subagent runs in this session: ${runs.length}`));
						lines.push(rule);
						runs.forEach((run, index) => {
							const mark = run.exitCode === 0 ? theme.fg("success", "✓") : theme.fg("error", "✗");
							const head = `${index + 1}. ${run.agent ?? "?"} ${run.model ?? ""}`;
							const prefix = index === selected ? theme.fg("accent", "> ") : "  ";
							lines.push(`${prefix}${mark} ${theme.fg("text", head)} ${theme.fg("dim", usageLine(run.usage))}`);
							lines.push(`     ${theme.fg("muted", oneLine(run.task ?? "", renderWidth - 8))}`);
						});
						lines.push(rule);
						lines.push(theme.fg("dim", " ↑↓ pick · Enter open · Esc close"));
					} else {
						const run = runs[detail];
						const mark = run.exitCode === 0 ? theme.fg("success", "✓") : theme.fg("error", "✗");
						const stop = run.stopReason ? ` · ${run.stopReason}` : "";
						lines.push(
							`${mark} ${theme.fg("accent", `${run.agent ?? "?"} ${run.model ?? ""}`)}` +
								theme.fg("dim", `${stop} · ${usageLine(run.usage)}`),
						);
						lines.push(rule);
						const rows = detailRows(run, renderWidth);
						const maxScroll = Math.max(0, rows.length - PAGE);
						if (scroll > maxScroll) scroll = maxScroll;
						lines.push(...rows.slice(scroll, scroll + PAGE));
						lines.push(rule);
						const position = rows.length > PAGE ? ` ${scroll + 1}-${Math.min(rows.length, scroll + PAGE)}/${rows.length}` : "";
						const thinking = showThinking ? "hide" : "show";
						lines.push(theme.fg("dim", ` ↑↓ scroll · PgUp/PgDn · g top · t ${thinking} thinking · Esc back · q close${position}`));
					}

					lines.push(rule);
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
		},
	});
}
