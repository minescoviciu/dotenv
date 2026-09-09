/**
 * Puts the facts about the machine in the system prompt: platform, shell, date
 * and git state. Pi's own prompt ends with the working directory and nothing
 * else, so without this the model guesses the date and spends a turn asking
 * the shell which branch it is on.
 *
 * Read once, on the first turn, and reused after that. The values barely move
 * inside one session, and a block that changes every turn invalidates the
 * cached prompt prefix every turn.
 */
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Output of one git command, or null when git fails or this is no repository. */
function git(cwd: string, ...args: string[]): string | null {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 2000,
		}).trim();
	} catch {
		return null;
	}
}

/** `branch work, tracks origin/master, 2 changed, 13 untracked`, or null. */
function gitState(cwd: string): string | null {
	const branch = git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
	if (branch === null) return null;

	const upstream = git(cwd, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}");
	const lines = (git(cwd, "status", "--porcelain") ?? "").split("\n").filter(Boolean);
	const untracked = lines.filter((line) => line.startsWith("??")).length;

	const parts = [`branch ${branch}`];
	if (upstream) parts.push(`tracks ${upstream}`);
	parts.push(`${lines.length - untracked} changed`, `${untracked} untracked`);
	return parts.join(", ");
}

function buildBlock(cwd: string): string {
	const rows = [
		`- Platform: ${os.platform()} ${os.release()}`,
		`- Shell: ${process.env.SHELL ?? "unknown"}`,
		// en-CA is the locale that spells a local date as YYYY-MM-DD.
		`- Date: ${new Date().toLocaleDateString("en-CA")}`,
	];

	const state = gitState(cwd);
	if (state) rows.push(`- Git: ${state}`);

	return [
		"## Environment",
		"",
		...rows,
		"",
		"Read when the session started. A long session outlives them, so check the",
		"date or the git state again when the answer depends on it.",
	].join("\n");
}

export default function (pi: ExtensionAPI) {
	let block: string | undefined;

	pi.on("before_agent_start", (event, ctx) => {
		block ??= buildBlock(ctx.cwd);
		return { systemPrompt: `${event.systemPrompt}\n\n${block}` };
	});
}
