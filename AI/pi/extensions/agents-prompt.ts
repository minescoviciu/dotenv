/**
 * Lists the subagents in the system prompt, so the model knows what it can
 * delegate to without probing the filesystem for them.
 *
 * It probes and gets the wrong answer: ~/.pi/agent/agents is a symlink into
 * this repo, and `find <symlink>` reports nothing unless it is given -L. The
 * subagent tool itself reads the directory through fs, which does follow the
 * link, so the agents were always there -- only the model's shell probe said
 * otherwise, and it then invented an agent name that does not exist.
 *
 * Discovery runs per turn, so an edit under AI/pi/agents shows up at once.
 *
 * It also keeps Jira work in the jira subagent: the system prompt says to
 * delegate, and a tool_call hook blocks a twg command so the rule holds when
 * the model forgets it.
 *
 * Both apply only where subagent_start is active. Extensions load in the
 * subagent's own process too, and a child is spawned with --tools from its
 * agent file, so the child never has that tool. Without that test the
 * jira agent was told to delegate Jira work to itself, probed for a tool it
 * cannot have, and only then ran the CLI it was blocked from using.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverAgents } from "./subagent/agents.ts";

/** A twg call, however it is spelled: bare, absolute, or after a cd. */
const TWG = /(^|[\s;&|(])(\S*\/)?twg(\s|$)/;

export default function (pi: ExtensionAPI) {
	/** Whether this process can delegate at all. False inside a subagent. */
	const canDelegate = () => pi.getActiveTools().includes("subagent_start");

	pi.on("tool_call", (event, ctx) => {
		// Never inside a subagent: the jira agent is the one that runs twg.
		if (!canDelegate()) return;
		// Separate checks: a union in one condition does not narrow the event.
		if (event.toolName !== "bash") return;
		// The typebox Static<> for the bash input resolves to unknown here.
		const command = String((event.input as { command?: unknown }).command ?? "");
		if (!TWG.test(command)) return;
		return {
			block: true,
			reason:
				"Jira work belongs to the jira subagent. Dispatch subagent_start with " +
				'agent "jira" and this search as the task, rather than running twg here.',
		};
	});

	pi.on("before_agent_start", (event, ctx) => {
		if (!canDelegate()) return;
		const agents = discoverAgents(ctx.cwd, "user").agents;
		if (agents.length === 0) return;

		const rows = agents.map((agent) => {
			const model = agent.model ?? "inherits this session's model";
			const tools = agent.tools?.length ? agent.tools.join(", ") : "all default tools";
			return `- \`${agent.name}\` (${model}; tools: ${tools}) -- ${agent.description}`;
		});

		return {
			systemPrompt: [
				event.systemPrompt,
				"",
				"## Subagents available to subagent_start",
				"",
				...rows,
				"",
				"Dispatch one of these names with subagent_start. Do not look for agent",
				"definitions on disk: the directory is a symlink and a plain `find` reports",
				"nothing. This list is rebuilt every turn, so it is the current one.",
				"",
				"Jira and Atlassian work goes to the `jira` agent, always. It owns the twg",
				"CLI, the saved filters and the team context, so never run twg here and never",
				"read Jira another way. Give it the search as the task and read what comes",
				"back when it finishes.",
			].join("\n"),
		};
	});
}
