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
 * whichever way it is dispatched. A child cannot dispatch further work: its
 * --tools list comes from its agent file, and none of ours names these tools.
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
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { discoverAgents } from "./subagent/agents.ts";

const WIDGET_KEY = "subagents-async";
const MAX_DELIVERED = 8000;
const TICK_MS = 2000;

const DIM = "\x1b[2m";
const YELLOW = "\x1b[38;2;249;226;175m";
const GREEN = "\x1b[38;2;166;227;161m";
const RED = "\x1b[38;2;243;139;168m";
const RESET = "\x1b[0m";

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
	status: "running" | "done" | "failed" | "stopped";
	startedAt: number;
	finishedAt?: number;
	proc?: ChildProcess;
	text: string;
	calls: string[];
	stderr: string;
	usage?: Usage;
	tmpDir?: string;
	exitCode?: number;
	/** The child's own messages, as it reports them when it ends. */
	messages?: unknown[];
}

const StartParams = Type.Object({
	agent: Type.String({ description: "Agent name, from the subagent list in the system prompt" }),
	task: Type.String({ description: "The whole task. The child sees none of this conversation." }),
});

const CheckParams = Type.Object({
	handle: Type.Optional(Type.String({ description: "Handle from subagent_start. Omit for every run." })),
	stop: Type.Optional(Type.Boolean({ description: "Stop the run instead of reporting on it." })),
});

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

function elapsed(job: Job): string {
	const end = job.finishedAt ?? Date.now();
	return `${Math.round((end - job.startedAt) / 1000)}s`;
}

function shorten(text: string, room: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > room ? `${flat.slice(0, Math.max(1, room - 1))}…` : flat;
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
		const room = Math.max(16, (process.stdout.columns ?? 80) - 34);
		const lines = live.map((job) => {
			const last = job.calls[job.calls.length - 1] ?? "starting";
			return `${YELLOW}⟳${RESET} ${DIM}${job.agent} ${elapsed(job)} ${job.id}${RESET} ${shorten(last, room)}`;
		});
		ctx.ui.setWidget(WIDGET_KEY, lines, { placement: "aboveEditor" });
	};

	/** The clock runs only while something does. */
	const retime = () => {
		if (running().length > 0 && !timer) {
			timer = setInterval(render, TICK_MS);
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
			model: job.model,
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
		const usage = job.usage ? ` [${job.usage.turns} turns, $${job.usage.cost.toFixed(4)}]` : "";
		const text = [`${head} Handle ${job.id}.${usage}`, "", body.slice(0, MAX_DELIVERED)].join("\n");
		pi.sendMessage(
			{ customType: "subagent-async", content: text, display: true, details: { handle: job.id, agent: job.agent } },
			{ deliverAs: "followUp", triggerTurn: true },
		);
	};

	const start = (ctx: ExtensionContext, agentName: string, task: string): Job | string => {
		const agents = discoverAgents(ctx.cwd, "user").agents;
		const agent = agents.find((candidate) => candidate.name === agentName);
		if (!agent) return `Unknown agent "${agentName}". Available: ${agents.map((a) => a.name).join(", ")}.`;

		const args = ["--mode", "json", "-p", "--no-session"];
		const model = agent.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
		if (model) args.push("--model", model);
		// Only an agent without its own model follows this session's thinking level.
		if (!agent.model && ctx.thinkingLevel) args.push("--thinking", ctx.thinkingLevel);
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
			startedAt: Date.now(),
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
					};
					if (event.usage) {
						job.usage = {
							input: event.usage.input ?? 0,
							output: event.usage.output ?? 0,
							cost: event.usage.cost?.total ?? 0,
							turns: job.usage?.turns ?? 0,
						};
					}
					if (event.type === "agent_end" && Array.isArray(event.messages)) job.messages = event.messages;
					if (event.type === "message_end" || event.type === "turn_end") {
						for (const part of event.message?.content ?? []) {
							if (part.type === "text" && part.text) job.text = part.text;
							if (part.type === "toolCall" && part.name) job.calls.push(part.name);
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
			"Do not idle waiting for it and do not poll in a loop: the result is delivered on its own.",
			"Give the whole task in one string. The child sees none of this conversation.",
			"Dispatch work on files you are not editing yourself, or two runs will fight over the same lines.",
		],
		parameters: StartParams,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			ctxRef = ctx;
			const job = start(ctx, params.agent, params.task);
			if (typeof job === "string") {
				return { content: [{ type: "text" as const, text: `Error: ${job}` }], details: { started: false } };
			}
			const text = [
				`Started ${job.agent} as handle ${job.id}${job.model ? ` on ${job.model}` : ""}.`,
				"Its result will be delivered to you when it finishes. Carry on with your work.",
			].join(" ");
			return { content: [{ type: "text" as const, text }], details: { started: true, handle: job.id } };
		},
	});

	pi.registerTool({
		name: "subagent_check",
		label: "Check subagent",
		description:
			"Report what a dispatched agent has done so far, or stop it. Only useful when you need progress " +
			"before the result arrives: a finished run is delivered to you without being asked for.",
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

			const lines = chosen.map((job) => {
				const calls = job.calls.length ? ` ${job.calls.length} tool calls (${job.calls.slice(-3).join(", ")})` : "";
				const tail = job.text.trim() ? ` last: ${shorten(job.text, 200)}` : "";
				return `${job.id} ${job.agent} ${job.status} ${elapsed(job)}.${calls}${tail}`;
			});
			return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { count: chosen.length } };
		},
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
