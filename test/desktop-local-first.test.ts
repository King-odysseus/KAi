import { describe, expect, it } from 'vitest';
import { createDefaultSettings, localFirstConnection, localFirstHelperConnection, LOCAL_FIRST_POLICY } from '@kai/contracts';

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
});
