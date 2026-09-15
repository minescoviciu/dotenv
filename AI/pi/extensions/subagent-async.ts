/**
 * subagent_start and subagent_check: dispatch an agent and keep working.
 *
 * The vendored subagent tool awaits its child, which parks the agent loop for
 * as long as the child runs. These two do not: start returns a handle at once,
 * the main turn carries on, and when the child exits its output is delivered as
 * a follow-up message, which wakes the agent. check reports progress in
 * between, and stops a run that is no longer wanted.
 *
 * A child is spawned exactly as the vendored tool spawns one -- same flags,
 * same agent files, same per-agent model -- so an agent behaves the same
 * whichever way it is dispatched, unless the call names a model or an effort:
 * those win over the agent file, which wins over this session. A child cannot
 * dispatch further work: its --tools list comes from its agent file, and none
 * of ours names these tools.
 *
 * Each finished run is written to the session as a `subagent-run` custom entry
 * holding the child's whole transcript, which /subagent-log reads back. A
 * custom entry never joins the LLM context, so the record costs no tokens.
 */
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { DIM, RESET, TEXT, YELLOW } from "./lib/colors.ts";
import { callSummary, duration, oneLine, widgetRoom } from "./lib/format.ts";
import { discoverAgents } from "./subagent/agents.ts";

const WIDGET_KEY = "subagents-async";
const MAX_DELIVERED = 8000;
const TICK_MS = 2000;
/** Silence this long means the run is stuck, not thinking. */
const SILENCE_MS = 180_000;

interface Usage {
	input: number;
	output: number;
	cost: number;
	turns: number;
}

interface Job {
	id: string;
	agent: string;
	task: string;
	model?: string;
	effort?: string;
	status: "running" | "done" | "failed" | "stopped";
	startedAt: number;
	finishedAt?: number;
	proc?: ChildProcess;
	text: string;
	calls: string[];
	stderr: string;
	pid?: number;
	/** Any event from the child, not just a tool call. */
	lastEventAt: number;
	/** The call the child is inside, when it is inside one. */
	inFlight?: { summary: string; startedAt: number };
	/** Set when silence was reported, cleared by the next event. */
	warned?: boolean;
	usage?: Usage;
	tmpDir?: string;
	exitCode?: number;
	/** The child's own messages, as it reports them when it ends. */
	messages?: unknown[];
}

/** The levels pi accepts, and the tail it reads off a model pattern. */
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const StartParams = Type.Object({
	agent: Type.String({ description: "Agent name, from the subagent list in the system prompt" }),
	task: Type.String({ description: "The whole task. The child sees none of this conversation." }),
	model: Type.Optional(
		Type.String({
			description: "Run on this model instead of the agent's own, as provider/id. Omit to keep the agent's.",
		}),
	),
	effort: Type.Optional(
		StringEnum(LEVELS, { description: "Thinking level instead of the agent's own. Omit to keep the agent's." }),
	),
});

const CheckParams = Type.Object({
	handle: Type.Optional(Type.String({ description: "Handle from subagent_start. Omit for every run." })),
	stop: Type.Optional(Type.Boolean({ description: "Stop the run instead of reporting on it." })),
});

/** A model pattern may carry its level as `provider/id:high`. */
function withoutLevel(model: string): string {
	const cut = model.lastIndexOf(":");
	if (cut === -1) return model;
	const tail = model.slice(cut + 1);
	return (LEVELS as readonly string[]).includes(tail) ? model.slice(0, cut) : model;
}

/** How the vendored tool finds the pi to spawn. */
function piInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	if (script && !script.startsWith("/$bunfs/root/") && existsSync(script)) {
		return { command: process.execPath, args: [script, ...args] };
	}
	const exec = basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(exec)) return { command: process.execPath, args };
	return { command: "pi", args };
}

/** The same clock the working line shows. */
function elapsed(job: Job): string {
	return duration((job.finishedAt ?? Date.now()) - job.startedAt);
}

/**
 * What the run is thinking with, short enough for a widget row: the model id
 * without its provider, and the level unless the id already carries one.
 */
function modelLabel(job: Job): string {
	if (!job.model) return job.effort ?? "";
	const id = job.model.slice(job.model.lastIndexOf("/") + 1);
	return job.effort && !id.includes(":") ? `${id}:${job.effort}` : id;
}

export default function (pi: ExtensionAPI) {
	const jobs = new Map<string, Job>();
	let ctxRef: ExtensionContext | undefined;
	let timer: NodeJS.Timeout | undefined;

	const running = () => [...jobs.values()].filter((job) => job.status === "running");

	const render = () => {
		const ctx = ctxRef;
		if (!ctx || ctx.mode !== "tui") return;
		const live = running();
		if (live.length === 0) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const lines = live.map((job) => {
			const last = job.calls[job.calls.length - 1] ?? "starting";
			const head = `${job.agent} ${elapsed(job)} ${modelLabel(job)} ${job.id}`;
			// The row's own text decides what room is left for the tool call.
			return (
				`${YELLOW}⟳${RESET} ${TEXT}${job.agent}${RESET}` +
				` ${DIM}${elapsed(job)} ${modelLabel(job)} ${job.id}${RESET}` +
				` ${oneLine(last, widgetRoom(head.length + 4))}`
			);
		});
		ctx.ui.setWidget(WIDGET_KEY, lines, { placement: "aboveEditor" });
	};

	/**
	 * Say so when a run goes quiet. A child mid-model-call still streams
	 * deltas, so silence means it is blocked, most often in a command with no
	 * timeout of its own. Reported once, and again only after it moves.
	 */
	const reportSilence = () => {
		const ctx = ctxRef;
		for (const job of running()) {
			const silent = Date.now() - job.lastEventAt;
			if (job.warned || silent < SILENCE_MS) continue;
			job.warned = true;
			const where = job.inFlight ? ` In flight: ${oneLine(job.inFlight.summary, 160)}.` : "";
			const text =
				`Subagent ${job.agent} (handle ${job.id}) has produced nothing for ${duration(silent)}.${where}` +
				` Its pid is ${job.pid ?? "unknown"}. Look with subagent_check, inspect the process tree, or stop it.`;
			ctx?.ui.notify(`${job.agent} silent for ${duration(silent)}`, "warning");
			// nextTurn, not followUp: a warning must not start a turn by itself.
			pi.sendMessage(
				{ customType: "subagent-stuck", content: text, display: true, details: { handle: job.id } },
				{ deliverAs: "nextTurn" },
			);
		}
	};

	const tick = () => {
		render();
		reportSilence();
	};

	/** The clock runs only while something does. */
	const retime = () => {
		if (running().length > 0 && !timer) {
			timer = setInterval(tick, TICK_MS);
			return;
		}
		if (running().length === 0 && timer) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	/** Keep the run where /subagent-log looks for it. */
	const record = (job: Job) => {
		pi.appendEntry("subagent-run", {
			agent: job.agent,
			model: job.effort ? `${job.model ?? "?"}:${job.effort}` : job.model,
			task: job.task,
			exitCode: job.exitCode ?? (job.status === "done" ? 0 : 1),
			stopReason: job.status,
			stderr: job.stderr,
			usage: job.usage,
			messages: job.messages ?? [],
			handle: job.id,
			seconds: (job.finishedAt ?? Date.now()) - job.startedAt,
		});
	};

	/** Hand the finished run to the model, which wakes it. */
	const deliver = (job: Job) => {
		const head =
			job.status === "done"
				? `Subagent ${job.agent} finished in ${elapsed(job)}.`
				: `Subagent ${job.agent} ${job.status} after ${elapsed(job)}.`;
		const body = job.text.trim() || job.stderr.trim() || "(no output)";
		const on = modelLabel(job) ? ` on ${modelLabel(job)}` : "";
		const usage = job.usage ? ` [${job.usage.turns} turns, $${job.usage.cost.toFixed(4)}]` : "";
		const text = [`${head}${on} Handle ${job.id}.${usage}`, "", body.slice(0, MAX_DELIVERED)].join("\n");
		pi.sendMessage(
			{ customType: "subagent-async", content: text, display: true, details: { handle: job.id, agent: job.agent } },
			{ deliverAs: "followUp", triggerTurn: true },
		);
	};

	const start = (
		ctx: ExtensionContext,
		agentName: string,
		task: string,
		wantedModel?: string,
		wantedEffort?: string,
	): Job | string => {
		const agents = discoverAgents(ctx.cwd, "user").agents;
		const agent = agents.find((candidate) => candidate.name === agentName);
		if (!agent) return `Unknown agent "${agentName}". Available: ${agents.map((a) => a.name).join(", ")}.`;

		const args = ["--mode", "json", "-p", "--no-session"];

		// What the caller asked for wins, then the agent file, then this session.
		const session = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
		const chosen = wantedModel?.trim() || agent.model || session;
		// A level given on its own must not be overruled by a pattern's own tail.
		const model = chosen && wantedEffort ? withoutLevel(chosen) : chosen;
		const effort = wantedEffort ?? (wantedModel || agent.model ? undefined : ctx.thinkingLevel);

		if (model) args.push("--model", model);
		if (effort) args.push("--thinking", effort);
		if (agent.tools?.length) args.push("--tools", agent.tools.join(","));

		let tmpDir: string | undefined;
		if (agent.systemPrompt.trim()) {
			tmpDir = mkdtempSync(join(tmpdir(), "pi-async-agent-"));
			const promptPath = join(tmpDir, `${agent.name}.md`);
			writeFileSync(promptPath, agent.systemPrompt);
			args.push("--append-system-prompt", promptPath);
		}
		args.push(`Task: ${task}`);

		const id = Math.random().toString(36).slice(2, 8);
		const job: Job = {
			id,
			agent: agent.name,
			task,
			model,
			status: "running",
			effort,
			startedAt: Date.now(),
			lastEventAt: Date.now(),
			text: "",
			calls: [],
			stderr: "",
			tmpDir,
		};

		const invocation = piInvocation(args);
		const proc = spawn(invocation.command, invocation.args, {
			cwd: ctx.cwd,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
		});
		job.proc = proc;
		job.pid = proc.pid;
		jobs.set(id, job);

		let buffer = "";
		proc.stdout?.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.trim()) continue;
				try {
					const event = JSON.parse(line) as {
						type?: string;
						usage?: Partial<Usage> & { cost?: { total?: number } };
						message?: { content?: { type?: string; text?: string; name?: string }[] };
						messages?: unknown[];
						toolName?: string;
						args?: unknown;
					};
					if (event.usage) {
						job.usage = {
							input: event.usage.input ?? 0,
							output: event.usage.output ?? 0,
							cost: event.usage.cost?.total ?? 0,
							turns: job.usage?.turns ?? 0,
						};
					}
					job.lastEventAt = Date.now();
					job.warned = false;
					if (event.type === "tool_execution_start") {
						job.inFlight = { summary: callSummary(event.toolName, event.args), startedAt: Date.now() };
						if (event.toolName) job.calls.push(event.toolName);
					}
					if (event.type === "tool_execution_end") job.inFlight = undefined;
					if (event.type === "agent_end" && Array.isArray(event.messages)) job.messages = event.messages;
					if (event.type === "message_end" || event.type === "turn_end") {
						for (const part of event.message?.content ?? []) {
							if (part.type === "text" && part.text) job.text = part.text;
						}
						if (event.type === "turn_end" && job.usage) job.usage.turns += 1;
					}
				} catch {
					// A line this side cannot parse is not worth a failure.
				}
			}
			render();
		});
		proc.stderr?.on("data", (chunk: Buffer) => {
			job.stderr += chunk.toString("utf8");
		});
		proc.on("close", (code) => {
			if (job.status === "running") job.status = code === 0 ? "done" : "failed";
			job.exitCode = code ?? 1;
			job.finishedAt = Date.now();
			job.proc = undefined;
			if (job.tmpDir) {
				try {
					rmSync(job.tmpDir, { recursive: true, force: true });
				} catch {
					// A leftover prompt file in /tmp is harmless.
				}
			}
			render();
			retime();
			record(job);
			deliver(job);
		});

		render();
		retime();
		return job;
	};

	pi.registerTool({
		name: "subagent_start",
		label: "Start subagent",
		description:
			"Dispatch an agent and return at once, without waiting for it. The result is delivered to you " +
			"when the child finishes, so keep working in the meantime. Use the subagent tool instead when you " +
			"need the answer before you can do anything else.",
		promptSnippet: "subagent_start - dispatch an agent and carry on; its result arrives when it finishes.",
		promptGuidelines: [
			"Use subagent_start for work that takes a while and does not block your next step, then continue.",
			"Leave model and effort out unless the user named one, or the agent's own is wrong for this task.",
			"Do not idle waiting for it and do not poll in a loop: the result is delivered on its own.",
			"Give the whole task in one string. The child sees none of this conversation.",
			"Dispatch work on files you are not editing yourself, or two runs will fight over the same lines.",
		],
		parameters: StartParams,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			ctxRef = ctx;
			const job = start(ctx, params.agent, params.task, params.model, params.effort);
			if (typeof job === "string") {
				return { content: [{ type: "text" as const, text: `Error: ${job}` }], details: { started: false } };
			}
			const on = job.model ? ` on ${job.model}${job.effort ? ` at ${job.effort}` : ""}` : "";
			const text = [
				`Started ${job.agent} as handle ${job.id}${on}.`,
				"Its result will be delivered to you when it finishes. Carry on with your work.",
			].join(" ");
			return { content: [{ type: "text" as const, text }], details: { started: true, handle: job.id } };
		},
	});

	pi.registerTool({
		name: "subagent_check",
		label: "Check subagent",
		description:
			"Report what a dispatched agent has done so far, or stop it: the call it is inside and for how long, " +
			"how long it has been silent, which tools it has run, and its pid. Use it when a run looks stuck. " +
			"A finished run is delivered to you without being asked for, so do not poll for results.",
		promptGuidelines: [
			"When a run looks stuck, read its in-flight call and silence first, then inspect its pid with ps if you need more.",
			"Silence past a few minutes with a bash call in flight means a command with no timeout. Stop the run and say so.",
		],
		parameters: CheckParams,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			ctxRef = ctx;
			const chosen = params.handle ? [jobs.get(params.handle)].filter((job) => job !== undefined) : [...jobs.values()];
			if (chosen.length === 0) {
				const text = params.handle ? `No run with handle ${params.handle}.` : "No agent has been dispatched.";
				return { content: [{ type: "text" as const, text }], details: { count: 0 } };
			}

			if (params.stop) {
				for (const job of chosen) {
					if (job.status !== "running") continue;
					job.status = "stopped";
					job.proc?.kill("SIGTERM");
				}
				render();
				retime();
				const text = `Stopped ${chosen.map((job) => job.id).join(", ")}.`;
				return { content: [{ type: "text" as const, text }], details: { stopped: chosen.map((j) => j.id) } };
			}

			const lines = chosen.flatMap((job) => {
				const head = `${job.id} ${job.agent} ${job.status} ${elapsed(job)}${modelLabel(job) ? ` on ${modelLabel(job)}` : ""}`;
				const rows = [head];

				if (job.inFlight) {
					const held = duration(Date.now() - job.inFlight.startedAt);
					rows.push(`  in flight: ${oneLine(job.inFlight.summary, 200)} (${held})`);
				}

				// How many times each tool ran, so a loop reads as a loop.
				const counts = new Map<string, number>();
				for (const name of job.calls) counts.set(name, (counts.get(name) ?? 0) + 1);
				const tally = [...counts.entries()].map(([name, count]) => `${name} ×${count}`).join(", ");

				if (job.status === "running") {
					const silent = duration(Date.now() - job.lastEventAt);
					rows.push(`  silent ${silent} · ${job.calls.length} calls${tally ? ` (${tally})` : ""} · pid ${job.pid ?? "?"}`);
				} else if (tally) {
					rows.push(`  ${job.calls.length} calls (${tally})`);
				}

				if (job.text.trim()) rows.push(`  last: ${oneLine(job.text, 200)}`);
				if (job.stderr.trim()) rows.push(`  stderr: ${oneLine(job.stderr, 200)}`);
				return rows;
			});
			return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { count: chosen.length } };
		},
	});

	pi.registerMessageRenderer("subagent-stuck", (message, _options, theme) => {
		const text = typeof message.content === "string" ? message.content : "";
		return new Text(theme.fg("warning", "subagent stuck ") + theme.fg("muted", oneLine(text, 200)), 0, 0);
	});

	pi.registerMessageRenderer("subagent-async", (message, _options, theme) => {
		const text = typeof message.content === "string" ? message.content : "";
		const head = text.split("\n")[0] ?? "";
		return new Text(theme.fg("toolTitle", "subagent ") + theme.fg("muted", head), 0, 0);
	});

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		render();
	});
	pi.on("turn_end", (_event, ctx) => {
		ctxRef = ctx;
	});

	pi.on("session_shutdown", () => {
		for (const job of running()) {
			job.status = "stopped";
			job.proc?.kill("SIGTERM");
		}
		if (timer) clearInterval(timer);
	});
}
