/**
 * Names a throwaway directory for this session, and creates it.
 *
 * Pi tells the model nothing about where temporary files belong, so a dump
 * that has to be read back lands either in the repository, which dirties the
 * working tree, or in a bare /tmp path, which collides with every other
 * session.
 *
 * The directory follows the session id, so /new, a resume and a fork each get
 * their own. It sits under the system temporary directory: nothing here is
 * meant to survive a reboot.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	/** The directory made for the session it was made for. */
	let cached: { id: string; dir: string } | undefined;

	pi.on("before_agent_start", (event, ctx) => {
		const id = ctx.sessionManager.getSessionId();
		let dir = cached?.id === id ? cached.dir : undefined;

		if (dir === undefined) {
			dir = path.join(os.tmpdir(), "pi-scratch", id);
			try {
				fs.mkdirSync(dir, { recursive: true });
			} catch {
				// No directory, so promise none.
				return;
			}
			cached = { id, dir };
		}

		return {
			systemPrompt: [
				event.systemPrompt,
				"",
				"## Scratchpad",
				"",
				"Throwaway files belong here, never in the working tree: intermediate",
				"output, a one-off script, a dump you read back later. The directory is",
				"yours for this session.",
				"",
				`    ${dir}`,
			].join("\n"),
		};
	});
}
