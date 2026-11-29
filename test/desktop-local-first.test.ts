import { describe, expect, it } from 'vitest';
import { createDefaultSettings, directProviderPreset, localFirstConnection, localFirstHelperConnection, LOCAL_FIRST_POLICY } from '@kai/contracts';

describe('local-first routing policy', () => {
  it('defines one route for each product surface', () => {
    expect(LOCAL_FIRST_POLICY).toEqual({
      workspace: { model: 'gateway/coding', purpose: 'tools' },
      lead: { model: 'gateway/coding', purpose: 'tools' },
      studio: { model: 'gateway/general', purpose: 'structured-output' },
      learn: { model: 'gateway/general', purpose: 'structured-output' },
      crew: { model: 'gateway/coding', purpose: 'tools' },
    });
  });

  it('keeps saved choices and cloud routing when the policy is off', () => {
    const settings = createDefaultSettings();
    settings.localFirst = false;
    settings.gatewayOwnHardware = true;
    settings.gatewayAwayUrl = 'https://relay.example/v1';
    const saved = { ...settings.learningTutor, provider: 'deepseek' as const, model: 'deepseek-v4-pro' };
    expect(localFirstConnection(settings, 'learn', saved)).toEqual(saved);
    expect(localFirstHelperConnection(settings, 'learn')).toEqual(settings.learningTutor);
  });

  it('defaults unchosen helpers to the configured own gateway and preserves explicitly saved helpers', () => {
    const settings = createDefaultSettings();
    settings.gatewayOwnHardware = true;
    settings.gatewayAwayUrl = 'https://relay.example/v1';
    expect(localFirstHelperConnection(settings, 'learn')).toMatchObject({
      provider: 'openai-compatible', baseUrl: 'https://relay.example/v1', model: 'gateway/general', enabled: true,
    });
    settings.localFirstHelperChoices = ['learningTutor'];
    expect(localFirstHelperConnection(settings, 'learn')).toEqual(settings.learningTutor);
  });

  it('routes every surface through its policy only while enabled and never replaces a saved connection', () => {
    const settings = createDefaultSettings();
    settings.gatewayOwnHardware = true;
    settings.gatewayAwayUrl = 'https://gateway.example/v1';
    const saved = { ...settings.directApi, provider: 'deepseek' as const, model: 'saved-model' };
    for (const surface of Object.keys(LOCAL_FIRST_POLICY) as Array<keyof typeof LOCAL_FIRST_POLICY>) {
      expect(localFirstConnection(settings, surface, null)).toMatchObject({
        provider: 'openai-compatible', model: LOCAL_FIRST_POLICY[surface].model,
      });
      expect(localFirstConnection(settings, surface, saved)).toEqual(saved);
    }
    settings.localFirst = false;
    for (const surface of Object.keys(LOCAL_FIRST_POLICY) as Array<keyof typeof LOCAL_FIRST_POLICY>) {
      expect(localFirstConnection(settings, surface, null)).toBeNull();
      expect(localFirstConnection(settings, surface, saved)).toEqual(saved);
    }
  });
});

describe('the key sent to your own gateway', () => {
  it('is never the key of a paid provider chosen in Settings', () => {
    const defaults = createDefaultSettings();
    const settings = {
      ...defaults,
      localFirst: true,
      gatewayOwnHardware: true,
      gatewayAwayUrl: 'https://gateway.example/v1',
      gatewayCredentialId: undefined,
      directApi: { ...defaults.directApi, provider: 'deepseek' as const, credentialId: 'provider.deepseek' },
    };
    expect(localFirstConnection(settings, 'workspace', null)?.credentialId).toBe(directProviderPreset('openai-compatible').credentialId);
  });
});
