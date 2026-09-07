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
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverAgents } from "./subagent/agents.ts";

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", (event, ctx) => {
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
				"## Subagents available to the subagent tool",
				"",
				...rows,
				"",
				"Call the subagent tool with one of these names. Do not look for agent",
				"definitions on disk: the directory is a symlink and a plain `find` reports",
				"nothing. This list is rebuilt every turn, so it is the current one.",
			].join("\n"),
		};
	});
}
