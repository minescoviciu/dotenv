/**
 * Records which pi session runs in which tmux pane, the same way the Claude
 * Code hook in AI/claude-assets/session-record-hook.sh does, and into the same
 * map file. scripts/tmux-resurrect-agents.sh reads the map when tmux-resurrect
 * saves, and rewrites the pane command to resume the session.
 *
 * The pane id is the key because that is what identifies a pane while it lives.
 * It does not survive a tmux restart, which is why the map is read at save time
 * and never at restore time.
 *
 * Only the pi process the pane's shell started may claim the pane. A nested
 * headless run inherits TMUX_PANE and would otherwise overwrite the entry with
 * a session that lasts one prompt.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync } from "node:fs";

/** Read comm and ppid for a pid from /proc. Undefined when it cannot be read. */
function procStat(pid: number): { comm: string; ppid: number } | undefined {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		// comm sits in parentheses and can hold spaces, so split on the last ")".
		const close = stat.lastIndexOf(")");
		const comm = stat.slice(stat.indexOf("(") + 1, close);
		const ppid = Number(stat.slice(close + 2).split(" ")[1]);
		return Number.isFinite(ppid) ? { comm, ppid } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether this process is the pi the pane's shell started.
 *
 * Walks up to the pane process. Another pi on the way up means this run is
 * nested inside one, so the pane belongs to that outer pi.
 */
function ownsPane(panePid: number): boolean {
	if (process.ppid === panePid) return true;
	let pid = process.ppid;
	while (pid > 1) {
		const stat = procStat(pid);
		if (!stat) return false;
		if (stat.comm === "pi") return false;
		if (stat.ppid === panePid) return true;
		pid = stat.ppid;
	}
	return false;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		// Only an interactive pane is worth resuming.
		if (ctx.mode !== "tui") return;
		const pane = process.env.TMUX_PANE;
		if (!pane) return;

		const result = await pi.exec("tmux", ["display", "-p", "-t", pane, "#{pane_pid}"], { timeout: 2000 });
		if (result.code !== 0) return;
		const panePid = Number(result.stdout.trim());
		if (!Number.isFinite(panePid) || !ownsPane(panePid)) return;

		try {
			writeFileSync(`/tmp/tmux-agent-session-${pane.replace(/^%/, "")}`, `${ctx.sessionManager.getSessionId()}\n`);
		} catch {
			// Losing the map costs a resume, never the session.
		}
	});
}
