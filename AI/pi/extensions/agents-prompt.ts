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
 * It also says where Jira work belongs: a search goes to the jira agent, which
 * owns the filters and the team context, and a write stays in this session,
 * because that agent is read-only.
 *
 * An earlier version blocked every twg command here to force the routing. That
 * made a write impossible from either side -- the agent refuses one and the
 * session could not run the CLI -- so the rule is guidance now, not a block.
 *
 * The prompt is added only where subagent_start is active. Extensions load in
 * the subagent's own process too, and a child is spawned with --tools from its
 * agent file, so the child never has that tool. Without that test the jira
 * agent was told to delegate Jira work to itself.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverAgents } from "./subagent/agents.ts";

export default function (pi: ExtensionAPI) {
	/** Whether this process can delegate at all. False inside a subagent. */
	const canDelegate = () => pi.getActiveTools().includes("subagent_start");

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
				"Searching Jira or Confluence goes to the `jira` agent: it owns the saved",
				"filters and the team context, and it reads a lot to answer a little. Give it",
				"the search as the task and read what comes back when it finishes.",
				"",
				"Creating or changing an issue or a page stays here. That agent is read-only",
				"and will refuse. Run the twg CLI yourself, and read the twg skills first:",
				"they hold the required fields and the order of the steps.",
			].join("\n"),
		};
	});
}
