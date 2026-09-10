/** Pi paints a fake cursor, while tmux focus events report active-pane changes. */
import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER } from "@earendil-works/pi-tui";

const ENABLE_FOCUS_EVENTS = "\x1b[?1004h";
const DISABLE_FOCUS_EVENTS = "\x1b[?1004l";
const FOCUS_EVENT = /\x1b\[(I|O)/g;
const FAKE_CURSOR = new RegExp(`${CURSOR_MARKER}\x1b\\[7m(.*?)\x1b\\[0m`, "g");

class PaneFocusEditor extends CustomEditor {
	private paneActive = true;

	setPaneActive(active: boolean): void {
		if (this.paneActive === active) return;
		this.paneActive = active;
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const lines = super.render(width);
		return this.paneActive ? lines : lines.map((line) => line.replace(FAKE_CURSOR, "$1"));
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || !process.env.TMUX_PANE) return;

		let editor: PaneFocusEditor | undefined;
		let paneActive = true;
		process.stdout.write(ENABLE_FOCUS_EVENTS);

		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			editor = new PaneFocusEditor(tui, theme, keybindings);
			editor.setPaneActive(paneActive);
			return editor;
		});

		ctx.ui.onTerminalInput((data) => {
			let sawFocusEvent = false;
			const rest = data.replace(FOCUS_EVENT, (_match, event: string) => {
				sawFocusEvent = true;
				paneActive = event === "I";
				return "";
			});

			if (!sawFocusEvent) return;
			editor?.setPaneActive(paneActive);
			return rest ? { data: rest } : { consume: true };
		});
	});

	pi.on("session_shutdown", (_event, ctx) => {
		if (ctx.mode === "tui" && process.env.TMUX_PANE) process.stdout.write(DISABLE_FOCUS_EVENTS);
	});
}
