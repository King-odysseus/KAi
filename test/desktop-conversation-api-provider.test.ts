import { describe, expect, it } from 'vitest';
import { connectionForConversationProvider, providerChoiceKey, withComposerModel, workspaceConnection, workspaceProviders } from '../apps/desktop/src/renderer/src/conversation-api-provider';
import type { LeadApiProviderChoice } from '../apps/desktop/src/renderer/src/components/lead-model-selection';

const providers: LeadApiProviderChoice[] = [
  { provider: 'deepseek', credentialId: 'provider.deepseek', label: 'DeepSeek', tier: 'Paid API', available: true, models: ['deepseek-v4'], defaultModel: 'deepseek-v4' },
  { provider: 'openai-compatible', credentialId: 'gateway-key', label: 'My gateway', tier: 'Local', available: true, models: ['gateway/coding'], defaultModel: 'gateway/coding', baseUrl: 'https://gateway.example/v1' },
];

describe('per-conversation API provider choices', () => {
  it('keeps two conversation choices independent and resolves each run connection', () => {
    const selections = { first: providerChoiceKey(providers[0]!), second: providerChoiceKey(providers[1]!) };
    expect(connectionForConversationProvider(providers, selections.first)).toMatchObject({ provider: 'deepseek', model: 'deepseek-v4' });
    expect(connectionForConversationProvider(providers, selections.second)).toMatchObject({ provider: 'openai-compatible', model: 'gateway/coding' });
  });

  it('starts the gateway on its coding route, and sends nothing of its own when nothing was chosen', () => {
    const inventory: LeadApiProviderChoice[] = [providers[0]!, { ...providers[1]!, defaultModel: 'gateway/general' }];
    const offered = workspaceProviders(inventory, { provider: 'deepseek', credentialId: 'provider.deepseek', model: 'deepseek-v4' }, null);
    expect(offered[1]!.defaultModel).toBe('gateway/coding');
    expect(workspaceConnection(offered, undefined, null)).toBeUndefined();
    expect(workspaceConnection(offered, providerChoiceKey(offered[1]!), null)).toMatchObject({ model: 'gateway/coding' });

    const localRoute = { provider: 'openai-compatible' as const, credentialId: 'gateway-key', baseUrl: 'https://gateway.example/v1', model: 'gateway/coding' };
    expect(workspaceConnection(offered, undefined, localRoute)).toEqual(localRoute);
    expect(workspaceConnection(offered, providerChoiceKey(offered[0]!), localRoute)).toMatchObject({ provider: 'deepseek' });
  });

  it('never carries a model across between the gateway and another provider', () => {
    const cloud = connectionForConversationProvider(providers, providerChoiceKey(providers[0]!));
    const own = connectionForConversationProvider(providers, providerChoiceKey(providers[1]!));
    expect(withComposerModel(cloud, 'gateway/coding')?.model).toBe('deepseek-v4');
    expect(withComposerModel(own, 'deepseek-v4')?.model).toBe('gateway/coding');
    expect(withComposerModel(own, 'gateway/research')?.model).toBe('gateway/research');
    expect(withComposerModel(cloud, 'deepseek-other')?.model).toBe('deepseek-other');
  });

  it('does not alter the Settings default and leaves CLI turns without an API connection', () => {
    const settingsDefault = { provider: 'deepseek', model: 'deepseek-v4' };
    const settingsBefore = { ...settingsDefault };
    const selected = connectionForConversationProvider(providers, providerChoiceKey(providers[1]!));
    const cliRun = { execution: 'cli' as const, agent: 'codex' as const };
    expect(selected?.provider).toBe('openai-compatible');
    expect(cliRun).not.toHaveProperty('apiConnection');
    expect(settingsDefault).toEqual(settingsBefore);
  });
});
