/**
 * A second pane to write in while the transcript pane is busy or in copy mode.
 *
 * The pane drops a note as a file, this extension stages it in pi's editor with
 * pasteToEditor, and you press Enter yourself. Nothing is sent on your behalf.
 * One note per pane: quitting the editor stages it and closes the pane.
 *
 * A watched directory rather than a FIFO: a FIFO read blocks until a writer
 * appears and ends when it leaves, so it needs a reopen loop and tolerates one
 * writer at a time. A directory takes any number of notes, survives a reload,
 * and the writer only has to move a file into it.
 *
 * The note is written as `<name>.tmp` and moved to `<name>.md` in the same
 * directory, so this side never reads half a file.
 *
 * scripts/pi-side-input.sh opens the pane. `tmux` prefix + P is bound to it.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(tmpdir(), "pi-side-input");

export default function (pi: ExtensionAPI) {
	let stop: (() => void) | undefined;

	const start = (ctx: ExtensionContext) => {
		if (stop || ctx.mode !== "tui") return;
		const dir = join(ROOT, ctx.sessionManager.getSessionId());
		mkdirSync(dir, { recursive: true });

		const take = (name: string) => {
			if (!name.endsWith(".md")) return;
			const path = join(dir, name);
			let text: string;
			try {
				text = readFileSync(path, "utf8");
			} catch {
				return; // Taken by an earlier event, or gone.
			}
			try {
				unlinkSync(path);
			} catch {
				// A note staged twice is worse than a file left behind.
				return;
			}
			const trimmed = text.trim();
			if (!trimmed) return;
			ctx.ui.pasteToEditor(trimmed);
			const lines = trimmed.split("\n").length;
			ctx.ui.notify(`Staged ${lines} line${lines === 1 ? "" : "s"} from the side pane`, "info");
		};

		// Notes written before this session started, or during a reload.
		for (const name of readdirSync(dir)) take(name);

		const watcher = watch(dir, (_event, name) => {
			if (name) take(name.toString());
		});
		stop = () => {
			watcher.close();
			stop = undefined;
			try {
				rmSync(dir, { recursive: true, force: true });
			} catch {
				// The directory is in /tmp; leaving it is harmless.
			}
		};
	};

	// A fork or a switch means a new session id, so the drop directory moves.
	pi.on("session_start", (_event, ctx) => {
		stop?.();
		start(ctx);
	});
	pi.on("session_shutdown", () => stop?.());
}
