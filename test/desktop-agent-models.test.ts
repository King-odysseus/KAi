import { describe, expect, it } from 'vitest';
import type { ProviderModelCatalog } from '@kai/contracts';
import { appSettingsV1Schema, createDefaultSettings } from '../packages/contracts/src';
import {
  DIRECT_PROVIDER_FOR_AGENT,
  mergeAgentModelOptionList,
  refreshAgentModelOptions,
  resolveAgentModelCatalog,
} from '../apps/desktop/src/main/agent-models';

function catalog(models: string[], source: 'live' | 'preset' = 'live'): ProviderModelCatalog {
  return {
    provider: 'openai-compatible',
    models,
    source,
    fetchedAt: new Date().toISOString(),
    error: null,
  };
}

describe('mergeAgentModelOptionList', () => {
  it('offers what the source lists, sorted and without duplicates', () => {
    expect(mergeAgentModelOptionList({ fetched: ['b-model', 'a-model', 'a-model'] })).toEqual(['a-model', 'b-model']);
  });

  it('keeps the chosen model even when the fetched list does not contain it', () => {
    expect(mergeAgentModelOptionList({ fetched: ['a-model'], chosen: 'my-own-model' })).toEqual(['a-model', 'my-own-model']);
    // Already listed: no second entry for it.
    expect(mergeAgentModelOptionList({ fetched: ['my-own-model', 'a-model'], chosen: 'my-own-model' })).toEqual(['a-model', 'my-own-model']);
  });

  it('falls back to the last saved list when the source does not answer', () => {
    expect(mergeAgentModelOptionList({ fetched: null, previous: ['old-model'], chosen: 'chosen-model' })).toEqual(['chosen-model', 'old-model']);
  });

  it('still shows the chosen model when nothing was ever fetched', () => {
    expect(mergeAgentModelOptionList({ fetched: null, chosen: 'only-model' })).toEqual(['only-model']);
    expect(mergeAgentModelOptionList({ fetched: null })).toEqual([]);
  });
});

describe('refreshAgentModelOptions', () => {
  it('returns the fetched ids for each agent', async () => {
    const options = await refreshAgentModelOptions({
      agentIds: ['claude', 'codex'],
      fetchModels: async (agentId) => catalog(agentId === 'claude' ? ['claude-opus-5'] : ['gpt-6-astra']),
    });
    expect(options).toEqual({ claude: ['claude-opus-5'], codex: ['gpt-6-astra'] });
  });

  it('keeps the chosen model beside the fetched list', async () => {
    const options = await refreshAgentModelOptions({
      agentIds: ['codex'],
      fetchModels: async () => catalog(['gpt-6-astra']),
      chosenModels: { codex: 'gpt-5.5' },
    });
    expect(options.codex).toEqual(['gpt-5.5', 'gpt-6-astra']);
  });

  it('treats a source that throws or returns nothing as unavailable and keeps the previous list', async () => {
    const options = await refreshAgentModelOptions({
      agentIds: ['claude', 'codex', 'gemini'],
      fetchModels: async (agentId) => {
        if (agentId === 'claude') throw new Error('proxy is down');
        if (agentId === 'codex') return catalog([]);
        return null;
      },
      previous: { claude: ['old-claude'], codex: ['old-codex'] },
      chosenModels: { gemini: 'gemini-3.8-pro' },
    });
    expect(options.claude).toEqual(['old-claude']);
    expect(options.codex).toEqual(['old-codex']);
    expect(options.gemini).toEqual(['gemini-3.8-pro']);
  });
});

describe('agentModelOptions setting', () => {
  it('defaults to an empty map, and settings saved before it existed still load', () => {
    const defaults = createDefaultSettings();
    expect(defaults.agentModelOptions).toEqual({});
    const legacy: Record<string, unknown> = { ...defaults };
    delete legacy.agentModelOptions;
    expect(appSettingsV1Schema.parse(legacy).agentModelOptions).toEqual({});
  });
});

describe('resolveAgentModelCatalog', () => {
  const settings = createDefaultSettings();

  it('prefers the gateway list when the agent can run through it', async () => {
    const resolved = await resolveAgentModelCatalog({
      agentId: 'claude',
      settings,
      supportsProxy: true,
      proxyModels: async () => catalog(['gateway-model']),
      directModels: async () => catalog(['direct-model']),
    });
    expect(resolved?.models).toEqual(['gateway-model']);
  });

  it('falls back to the direct provider when the gateway does not answer', async () => {
    const resolved = await resolveAgentModelCatalog({
      agentId: 'claude',
      settings: { ...settings, directApi: { ...settings.directApi, provider: 'anthropic' } },
      supportsProxy: true,
      proxyModels: async () => null,
      directModels: async () => catalog(['claude-direct']),
    });
    expect(resolved?.models).toEqual(['claude-direct']);
  });

  it('skips the gateway entirely for an agent that cannot use it', async () => {
    let proxyAsked = false;
    const resolved = await resolveAgentModelCatalog({
      agentId: 'gemini',
      settings,
      supportsProxy: false,
      proxyModels: async () => {
        proxyAsked = true;
        return catalog(['gateway-model']);
      },
      directModels: async () => catalog([]),
    });
    expect(proxyAsked).toBe(false);
    expect(resolved).toBeNull();
  });

  it('only uses the direct list when Direct API is set to the agent\'s own provider', async () => {
    expect(DIRECT_PROVIDER_FOR_AGENT.claude).toBe('anthropic');
    expect(DIRECT_PROVIDER_FOR_AGENT.codex).toBe('openai');
    expect(DIRECT_PROVIDER_FOR_AGENT.gemini).toBe('google');
    // The default Direct API is openai, so claude has no direct source and codex does.
    const claude = await resolveAgentModelCatalog({
      agentId: 'claude',
      settings,
      supportsProxy: false,
      proxyModels: async () => null,
      directModels: async () => catalog(['should-not-appear']),
    });
    const codex = await resolveAgentModelCatalog({
      agentId: 'codex',
      settings,
      supportsProxy: false,
      proxyModels: async () => null,
      directModels: async () => catalog(['codex-model']),
    });
    expect(claude).toBeNull();
    expect(codex?.models).toEqual(['codex-model']);
  });

  it('ignores a disabled Direct API', async () => {
    const resolved = await resolveAgentModelCatalog({
      agentId: 'codex',
      settings: { ...settings, directApi: { ...settings.directApi, enabled: false } },
      supportsProxy: false,
      proxyModels: async () => null,
      directModels: async () => catalog(['codex-model']),
    });
    expect(resolved).toBeNull();
  });
});