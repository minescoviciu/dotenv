/**
 * Formatting shared by the extensions in this directory.
 *
 * Not an extension: pi discovers `extensions/*.ts` and `extensions/*\/index.ts`,
 * and this file is neither.
 */

/** 9s, then 1m 09s. The one clock every extension shows. */
export function duration(milliseconds: number): string {
	const seconds = Math.max(0, Math.floor(milliseconds / 1000));
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** 42318 -> 42k, 1300000 -> 1.3m */
export function tokens(count: number): string {
	if (count >= 1_000_000) return `${Math.floor(count / 1_000_000)}.${Math.floor((count % 1_000_000) / 100_000)}m`;
	if (count >= 1000) return `${Math.floor(count / 1000)}k`;
	return String(count);
}

/** One line, cut to the room available, for a widget or a list row. */
export function oneLine(text: string, room: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > room ? `${flat.slice(0, Math.max(1, room - 1))}…` : flat;
}

/**
 * Room for text in a widget line. setWidget is handed no width, so the
 * terminal is the only source, less whatever the row spends on its own labels.
 */
export function widgetRoom(reserved: number): number {
	return Math.max(16, (process.stdout.columns ?? 80) - reserved);
}

/**
 * One line naming a tool call, for a progress row or a transcript. The useful
 * argument differs per tool: a command for bash, a path for a read.
 */
export function callSummary(name: string | undefined, args: unknown): string {
	const tool = name ?? "tool";
	const table = (args ?? {}) as Record<string, unknown>;
	const pick = (key: string) => (typeof table[key] === "string" ? (table[key] as string) : undefined);
	if (tool === "bash") return `bash: ${pick("command") ?? ""}`.trimEnd();
	const subject = pick("path") ?? pick("file_path") ?? pick("pattern") ?? pick("query") ?? "";
	return subject ? `${tool} ${subject}` : tool;
}
