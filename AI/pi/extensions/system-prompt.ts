/**
 * Appends the Markdown blocks in ~/.pi/agent/system to the system prompt.
 *
 * One file per rule set, plain Markdown, so a rule changes without a code
 * change. The directory is read every turn, like the agent list in
 * agents-prompt.ts, so an edit under AI/pi/system shows up at once.
 *
 * Blocks are appended in filename order, which is what the number prefix on
 * each name is for.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** The text of one block, or null when it is unreadable or empty. */
function readBlock(filePath: string): string | null {
	let text: string;
	try {
		text = fs.readFileSync(filePath, "utf-8");
	} catch {
		return null;
	}
	const trimmed = text.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", (event) => {
		const dir = path.join(getAgentDir(), "system");

		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}

		const blocks = entries
			.filter((entry) => entry.name.endsWith(".md"))
			.filter((entry) => entry.isFile() || entry.isSymbolicLink())
			.map((entry) => entry.name)
			.sort()
			.map((name) => readBlock(path.join(dir, name)))
			.filter((text): text is string => text !== null);

		if (blocks.length === 0) return;
		return { systemPrompt: [event.systemPrompt, ...blocks].join("\n\n") };
	});
}
