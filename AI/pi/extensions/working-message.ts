/**
 * A different line while the agent works, instead of "Working...".
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LINES = [
	"Rolling for initiative",
	"Doing God's work",
	"Farming the tokens",
	"Praying to the compiler",
	"Sacrificing a few tokens",
	"Taming the wild pointer",
	"Buffering the vibes",
	"Rubbing the lucky rubber duck",
];

export default function (pi: ExtensionAPI) {
	let last = -1;

	/** Random, but never the same line twice in a row. */
	const pick = (): string => {
		if (LINES.length < 2) return LINES[0];
		let index = last;
		while (index === last) index = Math.floor(Math.random() * LINES.length);
		last = index;
		return LINES[index];
	};

	pi.on("turn_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setWorkingMessage(pick());
	});
}
