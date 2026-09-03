/**
 * Notifies when pi wants attention, through the same path as the Claude Code
 * notification hook in AI/claude-assets/notification-hook.sh:
 * scripts/wezterm.py writes the OSC 777 sequence, wrapped for tmux when needed.
 *
 * agent_settled, not agent_end: pi may still retry, compact, or pick up a
 * queued follow-up after a run ends, and only settling means it wants you.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";

const WEZTERM = join(homedir(), ".config", "scripts", "wezterm.py");

export default function (pi: ExtensionAPI) {
	let tmuxSession: string | undefined;

	const notify = async (text: string, ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		const title = tmuxSession ? `Pi [${tmuxSession}]` : "Pi";
		try {
			await pi.exec(WEZTERM, ["notify", text, title], { timeout: 5000 });
		} catch {
			// A missed notification must never break a turn.
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		if (!process.env.TMUX) return;
		const result = await pi.exec("tmux", ["display-message", "-p", "#S"], { timeout: 2000 });
		if (result.code === 0) tmuxSession = result.stdout.trim() || undefined;
	});

	pi.on("agent_settled", (_event, ctx) => notify("Ready for input", ctx));

	// Dialogs block the agent until answered, so they are worth a second ping.
	pi.on("ui_prompt_start", (_event, ctx) => notify("Needs attention", ctx));
}
