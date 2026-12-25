import type { AgentId, AppSettings, ProviderId, ProviderModelCatalog } from '@kai/contracts';

/**
 * The Direct API provider whose catalog describes an agent's own models, when one exists. An agent only gets a
 * direct list when the person's Direct API is set to that provider; otherwise there is nothing honest to offer.
 */
export const DIRECT_PROVIDER_FOR_AGENT: Partial<Record<AgentId, ProviderId>> = {
  claude: 'anthropic',
  codex: 'openai',
  gemini: 'google',
};

/** The models Codex itself downloaded and shows, from its own cache file; empty when the file is not as expected. */
export function codexCachedModels(text: string): string[] {
  try {
    const list = (JSON.parse(text) as { models?: Array<{ slug?: unknown; visibility?: unknown }> }).models ?? [];
    return list.flatMap((model) => (typeof model.slug === 'string' && model.slug.length <= 100 && model.visibility === 'list' ? [model.slug] : []));
  } catch {
    return [];
  }
}

export interface AgentModelOptionsInput {
  agentIds: readonly AgentId[];
  /** The live model list for one agent, or null when its source is unavailable or not configured. */
  fetchModels: (agentId: AgentId) => Promise<ProviderModelCatalog | null>;
  /** The person's chosen model per agent; always offered, even when the fetched list does not contain it. */
  chosenModels?: Partial<Record<AgentId, string>>;
  /** What the last refresh saved, kept when a source does not answer. */
  previous?: Partial<Record<AgentId, readonly string[]>>;
}

/**
 * One agent's offered list: what the source lists now, plus the chosen model when it is not in that list, plus
 * nothing else. When the source does not answer, the last saved list stands in so the pickers never empty out.
 */
export function mergeAgentModelOptionList(input: {
  fetched: readonly string[] | null;
  chosen?: string;
  previous?: readonly string[];
}): string[] {
  const base = input.fetched ?? input.previous ?? [];
  const models = [...base];
  const chosen = input.chosen?.trim();
  if (chosen && !models.includes(chosen)) models.push(chosen);
  return [...new Set(models)].sort((left, right) => left.localeCompare(right));
}

/** Builds the whole options map. A source that throws is treated as unavailable, never as an empty answer. */
export async function refreshAgentModelOptions(
  input: AgentModelOptionsInput,
): Promise<Record<string, string[]>> {
  const options: Record<string, string[]> = {};
  for (const agentId of input.agentIds) {
    let fetched: string[] | null = null;
    try {
      const catalog = await input.fetchModels(agentId);
      if (catalog && catalog.models.length > 0) fetched = [...catalog.models];
    } catch {
      fetched = null;
    }
    options[agentId] = mergeAgentModelOptionList({
      fetched,
      chosen: input.chosenModels?.[agentId],
      previous: input.previous?.[agentId],
    });
  }
  return options;
}

export interface ResolveAgentModelCatalogInput {
  agentId: AgentId;
  settings: Pick<AppSettings, 'directApi'>;
  /** Whether this agent can run through the gateway, whose list is what a proxied run can use. */
  supportsProxy: boolean;
  /** The gateway's cached model list, or null when the proxy is not running or did not answer. */
  proxyModels: () => Promise<ProviderModelCatalog | null>;
  /** The Direct API catalog for a provider, or null when it cannot be reached. */
  directModels: (provider: ProviderId) => Promise<ProviderModelCatalog | null>;
}

/**
 * Picks the list for one agent: the gateway's when the agent can run through it and it answers, the person's own
 * Direct API catalog when it is set to the agent's provider, and null when neither has anything to say.
 */
export async function resolveAgentModelCatalog(
  input: ResolveAgentModelCatalogInput,
): Promise<ProviderModelCatalog | null> {
  if (input.supportsProxy) {
    const proxied = await input.proxyModels().catch(() => null);
    if (proxied && proxied.models.length > 0) return proxied;
  }
  const provider = DIRECT_PROVIDER_FOR_AGENT[input.agentId];
  if (provider && input.settings.directApi.enabled && input.settings.directApi.provider === provider) {
    const direct = await input.directModels(provider).catch(() => null);
    if (direct && direct.models.length > 0) return direct;
  }
  return null;
}