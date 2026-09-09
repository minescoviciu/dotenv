/**
 * Lets a prompt template be named at the END of the message:
 *
 *     make the statusline show the branch, keep it short /options
 *
 * Pi expands a template only when the message starts with its name: the regex
 * in core/prompt-templates.js is anchored at both ends, so the trailing form
 * never fires on its own. The `input` event runs before that expansion and can
 * rewrite what was typed, so this moves the name to the front and lets pi's own
 * expander do the substitution. None of the `$@` grammar is reimplemented here.
 *
 * The text before the name becomes the argument string, so it goes through
 * pi's bash-style argument split: runs of whitespace collapse to one space and
 * quotes are consumed. Typing the same words after a leading `/options` does
 * exactly the same thing, so the two forms stay consistent.
 *
 * Only prompt templates are accepted. `/skill:<name>` would need `:` in the
 * name pattern and "skill" in the source test.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * A name as the last token, with a body in front of it. The body must end in a
 * non-space character, which keeps `/options` on its own out, and the space
 * before the slash keeps a path such as `AI/pi/prompts/ask.md` out.
 */
const TRAILING = /^([\s\S]*[^\s])\s+\/([A-Za-z0-9_-]+)\s*$/;

export default function (pi: ExtensionAPI) {
	pi.on("input", (event) => {
		// A leading slash is a command pi handles itself.
		if (event.text.startsWith("/")) return;

		const match = TRAILING.exec(event.text);
		if (!match) return;

		const [, body, name] = match;
		const isTemplate = pi.getCommands().some((cmd) => cmd.source === "prompt" && cmd.name === name);
		if (!isTemplate) return;

		return { action: "transform", text: `/${name} ${body}` };
	});
}
