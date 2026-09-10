/**
 * Names a throwaway directory for this session, and creates it.
 *
 * Pi tells the model nothing about where temporary files belong, so a dump
 * that has to be read back lands either in the repository, which dirties the
 * working tree, or in a bare /tmp path, which collides with every other
 * session.
 *
 * The directory follows the session id, so /new and a resume each get their
 * own. It sits under the system temporary directory: nothing here is meant to
 * survive a reboot.
 *
 * A child pi process inherits the directory through PI_SCRATCH_DIR, which keeps
 * the system prompt byte-identical to its parent's. That matters for money, not
 * tidiness: the prompt cache is a prefix match, so a session id in the prompt
 * breaks the cache right after the tools block. Measured on a 14k prefix, a
 * fork that inherits reads 14387 cached tokens for $0.003, and one that does
 * not rewrites 12037 of them for $0.030.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Set by a parent pi, read by every child it spawns. */
const INHERIT = "PI_SCRATCH_DIR";

export default function (pi: ExtensionAPI) {
	/** The directory made for the session it was made for. */
	let cached: { id: string; dir: string } | undefined;

	pi.on("before_agent_start", (event, ctx) => {
		const id = ctx.sessionManager.getSessionId();
		let dir = process.env[INHERIT] ?? (cached?.id === id ? cached.dir : undefined);

		if (dir === undefined) {
			dir = path.join(os.tmpdir(), "pi-scratch", id);
			cached = { id, dir };
			// Children inherit it, so their prompt matches ours and stays cached.
			process.env[INHERIT] = dir;
		}

		try {
			fs.mkdirSync(dir, { recursive: true });
		} catch {
			// No directory, so promise none.
			return;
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
