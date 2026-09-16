/**
 * ask_user tool: up to four multiple-choice questions in one dialog, each with
 * an optional notes field, the way Claude Code and opencode ask.
 * AI/AGENTS.md requires questions to go through a structured tool, and pi has
 * none of its own.
 *
 * One question per tab. Tab moves to the notes field, so notes cost a keypress
 * only when there is something to say, and Enter there answers the question and
 * moves on. The last option is always "Other", which opens an editor for an
 * answer the model did not offer. More than one question adds a review tab that
 * shows every answer before it goes back to the model.
 *
 * Built on examples/extensions/question.ts, which does the single-question case.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	Editor,
	type EditorTheme,
	Key,
	matchesKey,
	Text,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";

const OTHER_LABEL = "Other (write my own)";
const MAX_QUESTIONS = 4;

const AskUserParams = Type.Object({
	questions: Type.Array(
		Type.Object({
			question: Type.String({ description: "The question. A complete sentence that ends with a question mark." }),
			header: Type.Optional(Type.String({ description: "Short tab label, at most 12 characters." })),
			options: Type.Array(
				Type.Object({
					label: Type.String({ description: "The choice itself, 1 to 5 words." }),
					description: Type.Optional(Type.String({ description: "What this choice means or implies." })),
					recommended: Type.Optional(
						Type.Boolean({ description: "Mark the one option you would pick. At most one per question." }),
					),
				}),
				{ description: "Two to four choices. An Other entry is always added." },
			),
		}),
		{ description: `One to ${MAX_QUESTIONS} questions, asked in one dialog.` },
	),
});

interface AnswerRecord {
	question: string;
	/** Short tab label, when the model gave one. Shown with the answer. */
	header?: string;
	answer: string | null;
	written: boolean;
	notes?: string;
}

interface AskUserDetails {
	answers: AnswerRecord[];
	cancelled: boolean;
}

/** Per-question state the dialog collects. */
interface Draft {
	optionIndex: number;
	written: string;
	notes: string;
	answered: boolean;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "ask_user",
		label: "Ask user",
		description:
			"Ask the user up to four multiple-choice questions in one dialog and read back their answers " +
			"with any notes they add. Use it when a decision is genuinely the user's: two readings of the " +
			"request would lead to materially different work, and the repository cannot settle it.",
		promptSnippet: "ask_user - put decisions that are the user's to make to them as multiple-choice questions.",
		promptGuidelines: [
			"When you ask a question, ask it through ask_user rather than in prose, open requirements included.",
			"Offer two to four concrete options per question and say what each one implies.",
			"Set recommended on the option you would pick when you have a view, and say why in its description.",
			"Group the questions of one decision into a single ask_user call.",
			"Do not ask what the code, the docs or a sensible default already answers.",
		],
		parameters: AskUserParams,
		// The dialog takes the screen, so never run two at once.
		executionMode: "sequential",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const questions = params.questions.slice(0, MAX_QUESTIONS);
			/** terminate stops the agent after this call, so the user types next. */
			const fail = (
				text: string,
				terminate = false,
			): { content: [{ type: "text"; text: string }]; details: AskUserDetails; terminate?: boolean } => ({
				content: [{ type: "text", text }],
				details: {
					answers: questions.map((q) => ({
						question: q.question,
						...(q.header ? { header: q.header } : {}),
						answer: null,
						written: false,
					})),
					cancelled: true,
				},
				...(terminate ? { terminate: true } : {}),
			});

			if (ctx.mode !== "tui") return fail("Error: ask_user needs the interactive TUI.");
			if (questions.length === 0) return fail("Error: ask_user needs at least one question.");
			if (questions.some((q) => q.options.length === 0)) return fail("Error: every question needs options.");

			const result = await ctx.ui.custom<{ drafts: Draft[]; extra: string } | null>((tui, theme, _keybindings, done) => {
				const drafts: Draft[] = questions.map((question) => ({
					// Start on the recommended option, so Enter takes the advice.
					optionIndex: Math.max(
						0,
						question.options.findIndex((option) => option.recommended === true),
					),
					written: "",
					notes: "",
					answered: false,
				}));
				let qIndex = 0;
				let focus: "options" | "written" | "notes" | "extra" = "options";
				/** Context for the answers as a set, typed on the review page. */
				let extra = "";
				let cachedLines: string[] | undefined;
				// One question needs no review page: answering it is the submit.
				const reviewIndex = questions.length > 1 ? questions.length : -1;
				const onReview = () => qIndex === reviewIndex;
				const pageCount = reviewIndex === -1 ? questions.length : questions.length + 1;

				const editorTheme: EditorTheme = {
					borderColor: (s) => theme.fg("accent", s),
					selectList: {
						selectedPrefix: (t) => theme.fg("accent", t),
						selectedText: (t) => theme.fg("accent", t),
						description: (t) => theme.fg("muted", t),
						scrollInfo: (t) => theme.fg("dim", t),
						noMatch: (t) => theme.fg("warning", t),
					},
				};
				const writtenEditor = new Editor(tui, editorTheme);
				const notesEditor = new Editor(tui, editorTheme);
				const extraEditor = new Editor(tui, editorTheme);

				const refresh = () => {
					cachedLines = undefined;
					tui.requestRender();
				};

				/** The Other entry sits after the model's options. */
				const otherIndex = (index: number) => questions[index].options.length;

				const advance = () => {
					drafts[qIndex].answered = true;
					focus = "options";
					if (drafts.every((draft) => draft.answered)) {
						// Every question answered: straight to the review page.
						if (reviewIndex === -1) {
							done({ drafts, extra });
							return;
						}
						qIndex = reviewIndex;
						refresh();
						return;
					}
					// The next question with no answer yet, wrapping past the last one.
					const order = drafts.map((_draft, index) => (qIndex + 1 + index) % drafts.length);
					const next = order.find((index) => !drafts[index].answered);
					if (next !== undefined) qIndex = next;
					syncEditors();
					refresh();
				};

				const syncEditors = () => {
					if (onReview()) return;
					writtenEditor.setText(drafts[qIndex].written);
					notesEditor.setText(drafts[qIndex].notes);
				};

				/**
				 * Answer the current question with the highlighted option, then move on.
				 * Other with nothing written opens the editor instead of answering.
				 */
				const chooseAndAdvance = () => {
					if (drafts[qIndex].optionIndex === otherIndex(qIndex) && !drafts[qIndex].written) {
						focus = "written";
						writtenEditor.setText("");
						refresh();
						return;
					}
					advance();
				};

				/** Take what is in the answer editor, then move on. */
				const commitWritten = () => {
					const text = writtenEditor.getText().trim();
					drafts[qIndex].written = text;
					if (!text) {
						focus = "options";
						refresh();
						return;
					}
					drafts[qIndex].optionIndex = otherIndex(qIndex);
					focus = "options";
					advance();
				};

				/** Take the extra context and stay where you were. */
				const commitExtra = () => {
					extra = extraEditor.getText().trim();
					focus = "options";
					refresh();
				};

				/** Take what is in the notes editor, then answer and move on. */
				const commitNotes = () => {
					drafts[qIndex].notes = notesEditor.getText().trim();
					focus = "options";
					chooseAndAdvance();
				};

				const handleInput = (data: string) => {
					if (focus === "written" || focus === "notes" || focus === "extra") {
						const editor =
							focus === "written" ? writtenEditor : focus === "notes" ? notesEditor : extraEditor;
						if (matchesKey(data, Key.enter)) {
							if (focus === "extra") commitExtra();
							else if (focus === "notes") commitNotes();
							else commitWritten();
							return;
						}
						if (matchesKey(data, Key.escape) || matchesKey(data, Key.tab)) {
							// Keep what was typed. Escape leaves the field, never the dialog.
							if (focus === "extra") extra = editor.getText().trim();
							else if (focus === "notes") drafts[qIndex].notes = editor.getText().trim();
							else drafts[qIndex].written = editor.getText().trim();
							focus = "options";
							refresh();
							return;
						}
						editor.handleInput(data);
						refresh();
						return;
					}

					if (onReview()) {
						if (matchesKey(data, Key.tab)) {
							focus = "extra";
							extraEditor.setText(extra);
							refresh();
							return;
						}
						if (matchesKey(data, Key.left) || matchesKey(data, Key.shift("tab"))) {
							qIndex = (qIndex - 1 + pageCount) % pageCount;
							syncEditors();
							refresh();
							return;
						}
						if (matchesKey(data, Key.right)) {
							qIndex = (qIndex + 1) % pageCount;
							syncEditors();
							refresh();
							return;
						}
						if (matchesKey(data, Key.enter) || matchesKey(data, Key.ctrl("s"))) {
							done({ drafts, extra });
							return;
						}
						if (matchesKey(data, Key.escape)) done(null);
						return;
					}

					if (matchesKey(data, Key.up)) {
						drafts[qIndex].optionIndex = Math.max(0, drafts[qIndex].optionIndex - 1);
						refresh();
						return;
					}
					if (matchesKey(data, Key.down)) {
						drafts[qIndex].optionIndex = Math.min(otherIndex(qIndex), drafts[qIndex].optionIndex + 1);
						refresh();
						return;
					}
					if (matchesKey(data, Key.left) || matchesKey(data, Key.shift("tab"))) {
						qIndex = (qIndex - 1 + pageCount) % pageCount;
						syncEditors();
						refresh();
						return;
					}
					if (matchesKey(data, Key.right)) {
						qIndex = (qIndex + 1) % pageCount;
						syncEditors();
						refresh();
						return;
					}
					if (matchesKey(data, Key.tab)) {
						focus = "notes";
						notesEditor.setText(drafts[qIndex].notes);
						refresh();
						return;
					}
					if (matchesKey(data, Key.enter)) {
						chooseAndAdvance();
						return;
					}
					if (matchesKey(data, Key.ctrl("s"))) {
						// Show what is still blank rather than submit behind the user's back.
						if (reviewIndex === -1) done({ drafts, extra });
						else {
							qIndex = reviewIndex;
							refresh();
						}
						return;
					}
					if (matchesKey(data, Key.escape)) done(null);
				};

				const render = (width: number): string[] => {
					if (cachedLines) return cachedLines;
					const lines: string[] = [];
					const renderWidth = Math.max(1, width);

					const addWrapped = (prefix: string, text: string) => {
						const prefixWidth = visibleWidth(prefix);
						if (prefixWidth >= renderWidth) {
							lines.push(...wrapTextWithAnsi(prefix + text, renderWidth));
							return;
						}
						const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
						const continuation = " ".repeat(prefixWidth);
						wrapped.forEach((line, index) => lines.push(`${index === 0 ? prefix : continuation}${line}`));
					};

					lines.push(theme.fg("accent", "─".repeat(renderWidth)));

					// The tab strip, one entry per question, with a tick when answered.
					if (reviewIndex !== -1) {
						const tabs = questions.map((question, index) => {
							const label = question.header ?? `Q${index + 1}`;
							const mark = drafts[index].answered ? "✓ " : "";
							const text = ` ${mark}${index + 1}. ${label} `;
							return index === qIndex ? theme.fg("accent", `[${text}]`) : theme.fg("dim", ` ${text} `);
						});
						const review = " Submit ";
						tabs.push(onReview() ? theme.fg("accent", `[${review}]`) : theme.fg("dim", ` ${review} `));
						addWrapped(" ", tabs.join(""));
						lines.push("");
					}

					if (onReview()) {
						const blank = drafts.filter((draft) => !draft.answered).length;
						addWrapped(" ", theme.fg("text", "Review your answers"));
						lines.push("");
						questions.forEach((question, index) => {
							const draft = drafts[index];
							const wrote = draft.optionIndex === otherIndex(index);
							const answer = !draft.answered
								? theme.fg("warning", "(not answered)")
								: theme.fg("accent", wrote ? draft.written : question.options[draft.optionIndex].label);
							addWrapped(" ", theme.fg("muted", `${index + 1}. ${question.header ?? question.question}`));
							addWrapped("    ", answer);
							if (draft.notes) addWrapped("    ", theme.fg("dim", draft.notes));
						});
						lines.push("");
						if (focus === "extra") {
							addWrapped(" ", theme.fg("muted", "Anything else worth knowing:"));
							for (const line of extraEditor.render(Math.max(1, renderWidth - 2))) lines.push(` ${line}`);
						} else if (extra) {
							addWrapped(" ", `${theme.fg("muted", "Context: ")}${theme.fg("text", extra)}`);
						}
						lines.push("");
						const warning = blank > 0 ? ` • ${blank} still blank` : "";
						const hint =
							focus === "extra"
								? "Enter keep • Esc back"
								: `Enter submit • Tab add context • ←→ back to a question • Esc cancel${warning}`;
						addWrapped(" ", theme.fg("dim", hint));
						lines.push(theme.fg("accent", "─".repeat(renderWidth)));
						cachedLines = lines.map((line) => truncateToWidth(line, renderWidth));
						return cachedLines;
					}

					const question = questions[qIndex];
					const draft = drafts[qIndex];
					addWrapped(" ", theme.fg("text", question.question));
					lines.push("");

					const entries = [...question.options.map((option) => option.label), OTHER_LABEL];
					entries.forEach((label, index) => {
						// Also while notes are being typed: the note belongs to this option.
						const selected = index === draft.optionIndex && (focus === "options" || focus === "notes");
						const isOther = index === otherIndex(qIndex);
						const chosen = draft.answered && index === draft.optionIndex;
						const prefix = selected ? theme.fg("accent", "> ") : chosen ? theme.fg("success", "✓ ") : "  ";
						const shown = isOther && draft.written ? `${label}: ${draft.written}` : label;
						const advice = question.options[index]?.recommended === true
							? theme.fg("success", " (recommended)")
							: "";
						addWrapped(
							prefix,
							theme.fg(selected || chosen ? "accent" : "text", `${index + 1}. ${shown}`) + advice,
						);
						const description = question.options[index]?.description;
						if (description) addWrapped("     ", theme.fg("muted", description));
					});

					if (focus === "written") {
						lines.push("");
						addWrapped(" ", theme.fg("muted", "Your answer:"));
						for (const line of writtenEditor.render(Math.max(1, renderWidth - 2))) lines.push(` ${line}`);
					}

					if (focus === "notes") {
						lines.push("");
						addWrapped(" ", theme.fg("muted", "Notes:"));
						for (const line of notesEditor.render(Math.max(1, renderWidth - 2))) lines.push(` ${line}`);
					} else if (draft.notes && focus !== "written") {
						lines.push("");
						addWrapped(" ", `${theme.fg("muted", "Notes: ")}${theme.fg("text", draft.notes)}`);
					}

					lines.push("");
					const hint =
						focus === "options"
							? reviewIndex !== -1
								? "↑↓ choose • Enter select • Tab notes • ←→ question • Ctrl+S review • Esc cancel"
								: "↑↓ choose • Enter select • Tab notes • Esc cancel"
							: focus === "notes"
								? "Enter answer and continue • Tab or Esc back to options"
								: "Enter use this answer • Esc back to options";
					addWrapped(" ", theme.fg("dim", hint));
					lines.push(theme.fg("accent", "─".repeat(renderWidth)));

					// pi rejects any line wider than the terminal, so clip every one.
					cachedLines = lines.map((line) => truncateToWidth(line, renderWidth));
					return cachedLines;
				};

				return {
					render,
					invalidate: () => {
						cachedLines = undefined;
					},
					handleInput,
				};
			});

			if (!result) {
				return fail("The user dismissed the questions and will say what to do next. Stop here.", true);
			}

			const answers: AnswerRecord[] = questions.map((question, index) => {
				const draft = result.drafts[index];
				const wrote = draft.optionIndex === question.options.length;
				const answer = !draft.answered ? null : wrote ? draft.written : question.options[draft.optionIndex].label;
				return {
					question: question.question,
					...(question.header ? { header: question.header } : {}),
					answer: answer || null,
					written: wrote,
					...(draft.notes ? { notes: draft.notes } : {}),
				};
			});

			const text = answers
				.map((record, index) => {
					const lines = [`${index + 1}. ${record.question}`];
					lines.push(`   Answer: ${record.answer ?? "(not answered)"}${record.written ? " (written)" : ""}`);
					if (record.notes) lines.push(`   Notes: ${record.notes}`);
					return lines.join("\n");
				})
				.concat(result.extra ? [`Context for all of the above: ${result.extra}`] : [])
				.join("\n");

			return { content: [{ type: "text" as const, text }], details: { answers, cancelled: false } };
		},

		renderCall(args, theme, _context) {
			const list = Array.isArray(args.questions) ? args.questions : [];
			const heads = list.map((q, i) => q.header ?? `Q${i + 1}`).join(", ");
			return new Text(theme.fg("toolTitle", theme.bold("ask_user ")) + theme.fg("muted", heads), 0, 0);
		},

		renderResult(result, _options, theme, _context) {
			const details = result.details as AskUserDetails | undefined;
			if (!details) return new Text("", 0, 0);
			if (details.cancelled) return new Text(theme.fg("warning", "Dismissed"), 0, 0);
			const single = details.answers.length === 1;
			const lines = details.answers.flatMap((record) => {
				const asked = record.header ?? record.question;
				const mark = record.answer === null ? theme.fg("warning", "· ") : theme.fg("success", "✓ ");
				const answer =
					record.answer === null ? theme.fg("warning", "(not answered)") : theme.fg("accent", record.answer);
				// One question reads better as question above answer than on one line.
				const rows = single
					? [`${theme.fg("muted", asked)}`, `${mark}${answer}`]
					: [`${mark}${theme.fg("muted", `${asked}: `)}${answer}`];
				if (record.notes) rows.push(theme.fg("dim", `    ${record.notes}`));
				return rows;
			});
			return new Text(lines.join("\n"), 0, 0);
		},
	});
}
