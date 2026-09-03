/**
 * ask_user tool: a multiple-choice question with a notes field, the way Claude
 * Code asks. AI/AGENTS.md requires questions to go through a structured tool,
 * and pi has none of its own.
 *
 * The notes step runs after every answer, so a pick can carry the reason with
 * it. Both steps use pi's built-in dialogs. examples/extensions/question.ts and
 * questionnaire.ts build the same thing as one custom component, which is the
 * way to add multi-select and a single-screen layout later.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const OTHER = "Other (type my own answer)";
const NOTES_PLACEHOLDER = "why, or anything else worth knowing -- Enter to skip";

const AskUserParams = Type.Object({
	question: Type.String({ description: "The question to ask. Complete sentence, ends with a question mark." }),
	header: Type.Optional(Type.String({ description: "Short label for the dialog, at most 12 characters." })),
	options: Type.Array(
		Type.Object({
			label: Type.String({ description: "The choice itself, 1 to 5 words." }),
			description: Type.Optional(Type.String({ description: "What this choice means or implies." })),
		}),
		{ description: "Two to four choices. The user can always answer something else." },
	),
});

/** Details recorded on the tool result, so a forked session keeps the answer. */
interface AskUserDetails {
	question: string;
	answer: string | null;
	notes?: string;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "ask_user",
		label: "Ask user",
		description:
			"Ask the user a multiple-choice question and read back their answer with any notes they add. " +
			"Use it when a decision is genuinely the user's: two readings of the request would lead to " +
			"materially different work, and the repository cannot settle it.",
		promptSnippet: "ask_user - put a decision that is the user's to make to them as a multiple-choice question.",
		promptGuidelines: [
			"Ask through ask_user rather than in prose, including for open requirements.",
			"Offer two to four concrete options and say what each one implies.",
			"Do not ask what the code, the docs or a sensible default already answers.",
		],
		parameters: AskUserParams,
		// Dialogs take the screen, so never run two at once.
		executionMode: "sequential",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const fail = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: { question: params.question, answer: null } as AskUserDetails,
			});

			if (ctx.mode !== "tui") return fail("Error: ask_user needs the interactive TUI.");
			if (params.options.length === 0) return fail("Error: ask_user needs at least one option.");

			const title = params.header ? `${params.header}: ${params.question}` : params.question;
			const labels = params.options.map((option) =>
				option.description ? `${option.label} -- ${option.description}` : option.label,
			);

			const picked = await ctx.ui.select(title, [...labels, OTHER]);
			if (picked === undefined) return fail("The user dismissed the question. Do not ask it again.");

			let answer: string;
			if (picked === OTHER) {
				const typed = await ctx.ui.input(params.question, "your answer");
				if (!typed?.trim()) return fail("The user dismissed the question. Do not ask it again.");
				answer = typed.trim();
			} else {
				// Report the label the model offered, not the line with the description.
				answer = params.options[labels.indexOf(picked)]?.label ?? picked;
			}

			const notes = (await ctx.ui.input("Notes (optional)", NOTES_PLACEHOLDER))?.trim();

			const text = [`Question: ${params.question}`, `Answer: ${answer}`, `Notes: ${notes || "(none)"}`].join("\n");
			return {
				content: [{ type: "text" as const, text }],
				details: { question: params.question, answer, ...(notes ? { notes } : {}) } as AskUserDetails,
			};
		},
	});
}
