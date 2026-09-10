/**
 * /btw <question>: ask a side question on a branch, and leave the main thread
 * alone. /back returns to it. The exchange stays in the session tree, off the
 * main branch, so it never enters the context of the work you were doing.
 *
 * This is what Claude Code's /btw does: its bundle calls branchAndResume and
 * keeps the side questions in a btwHistory hung off the root conversation.
 *
 * Why a branch in this process, and not a forked child:
 *
 *   same session, next turn   cacheRead 14387  cacheWrite    14   $0.0029
 *   child `pi --fork`         cacheRead  2381  cacheWrite 12037   $0.0303
 *
 * Measured on sonnet-5 with a 14k prefix. A child process rebuilds everything
 * after the tools block, because the system prompt of a new process is not
 * byte-identical to its parent's, and the cache is a prefix match. A branch
 * here reuses the running process, so the prefix holds and the first side turn
 * costs a cache read. The gap grows with the conversation.
 *
 * The cost of that choice: the answer appears in this pane, on the branch,
 * rather than in an overlay. The session name says `btw: ...` while you are
 * there, which the statusline shows.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

/** Where /back goes. */
interface Home {
	path: string;
	name: string;
}

export default function (pi: ExtensionAPI) {
	let home: Home | undefined;

	const back = async (ctx: ExtensionCommandContext) => {
		if (!home) {
			ctx.ui.notify("Not on a btw branch", "warning");
			return;
		}
		const target = home;
		home = undefined;
		const result = await ctx.switchSession(target.path);
		if (result.cancelled) {
			home = target;
			ctx.ui.notify("Stayed on the side branch", "info");
			return;
		}
		ctx.ui.notify("Back on the main thread", "info");
	};

	pi.registerCommand("btw", {
		description: "Ask a side question on a branch, without touching the main thread",
		handler: async (args, ctx) => {
			const question = args.trim();

			// Already aside: another /btw is just the next question.
			if (home) {
				if (!question) {
					ctx.ui.notify("Already on a btw branch. Ask, or /back to return.", "info");
					return;
				}
				await pi.sendUserMessage(question);
				return;
			}

			if (!question) {
				ctx.ui.notify("Usage: /btw <your question>", "warning");
				return;
			}

			const leaf = ctx.sessionManager.getLeafId();
			const path = ctx.sessionManager.getSessionFile();
			if (!leaf || !path) {
				ctx.ui.notify("Nothing to branch from yet", "warning");
				return;
			}
			const target: Home = { path, name: ctx.sessionManager.getSessionName() || "main" };

			const result = await ctx.fork(leaf, {
				position: "at",
				withSession: async (forked) => {
					// Named so the statusline says which branch you are on.
					pi.setSessionName(`btw: ${question.slice(0, 40)}`);
					await forked.sendUserMessage(question);
				},
			});
			if (result.cancelled) {
				ctx.ui.notify("Side branch cancelled", "warning");
				return;
			}

			home = target;
			ctx.ui.notify(`Side branch. /back returns to ${target.name}.`, "info");
		},
	});

	pi.registerCommand("back", {
		description: "Leave the btw branch and return to the main thread",
		handler: async (_args, ctx) => back(ctx),
	});

	// A new session or a switch made elsewhere means this branch is no longer ours.
	pi.on("session_start", (event) => {
		if (event.reason === "startup" || event.reason === "new") home = undefined;
	});
}
