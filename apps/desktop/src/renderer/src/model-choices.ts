import { CLI_MODEL_SUGGESTIONS, type AgentId } from '@kai/contracts';

/** The model names each agent's own sources listed at the last refresh. Set once from settings, read by every menu. */
let fetched: Partial<Record<AgentId, readonly string[]>> = {};

/** Names the person picked from the web check. */
let picked: Partial<Record<AgentId, readonly string[]>> = {};

/** A gateway lists every model it serves; a CLI menu takes only the names that CLI can run. */
const OWN: Record<AgentId, RegExp> = { claude: /^claude-/, codex: /^gpt-/, qwen: /^qwen/, gemini: /^gemini-/, kimi: /^kimi-/ };

export function rememberAgentModels(lists: Partial<Record<AgentId, readonly string[]>> | undefined, added?: Partial<Record<AgentId, readonly string[]>>): void {
  fetched = lists ?? {};
  picked = added ?? {};
}

/** The names KAI ships for this agent, then any newer ones its source has listed since. */
export function cliModelChoices(agent: AgentId): string[] {
  return [...new Set([...CLI_MODEL_SUGGESTIONS[agent], ...(fetched[agent] ?? []).filter((model) => OWN[agent].test(model)), ...(picked[agent] ?? [])])];
}
