import type { BenchmarkTarget, EvalRunInput } from '@kai/contracts';
import { unwrap } from '../types';
import { providerChoiceKey, workspaceProviders } from '../conversation-api-provider';
import { buildLeadModelInventory } from './lead-model-selection';

export type Runner = Pick<EvalRunInput, 'agent' | 'execution' | 'apiConnection'> & { key: string; label: string; model: string };

/** Everything that can be asked to do the benchmark: each ready API provider and each ready command-line agent. */
export async function runners(): Promise<Runner[]> {
  const [settings, credentials, agents] = await Promise.all([
    window.kaiDesktop.getSettings().then(unwrap),
    window.kaiDesktop.credentialStatus().then(unwrap),
    window.kaiDesktop.agentCapabilities().then(unwrap),
  ]);
  const inventory = buildLeadModelInventory({ settings, credentialIds: credentials.ids, agents });
  const api = workspaceProviders(inventory.apiProviders, settings.directApi, null)
    .filter((item) => item.available)
    .map((item): Runner => ({
      key: providerChoiceKey(item),
      label: `${item.label} (${item.tier})`,
      model: item.defaultModel,
      agent: 'claude',
      execution: 'api',
      apiConnection: { provider: item.provider, credentialId: item.credentialId, ...(item.baseUrl ? { baseUrl: item.baseUrl } : {}) },
    }));
  const cli = inventory.cliAgents
    .filter((item) => item.available)
    .map((item): Runner => ({ key: `cli:${item.agent}`, label: `${item.label} (command line)`, model: '', agent: item.agent, execution: 'cli' }));
  return [...api, ...cli];
}

/** What the nightly benchmark stores for a runner: the same request the manual run sends. */
export function targetFor(runner: Runner, model = runner.model): BenchmarkTarget {
  const chosen = model.trim();
  return {
    agent: runner.agent,
    execution: runner.execution,
    route: 'direct',
    ...(chosen ? { model: chosen } : {}),
    ...(runner.apiConnection ? { apiConnection: { ...runner.apiConnection, ...(chosen ? { model: chosen } : {}) } } : {}),
  };
}
