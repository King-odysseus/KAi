import { describe, expect, it } from 'vitest';
import { BUILD_MODES, buildChoice, createDefaultSettings, defaultBuildMode, runsOnOwnHardware, type AppSettings, type RoleTarget } from '@kai/contracts';

const cloud: RoleTarget = { execution: 'api', api: { provider: 'deepseek', credentialId: 'provider.deepseek', model: 'deepseek-model' } };
const agent: RoleTarget = { execution: 'cli', agent: 'claude' };
const withGateway = (): AppSettings => ({
  ...createDefaultSettings(),
  gatewayOwnHardware: true,
  gatewayAwayUrl: 'https://gateway.example/v1',
  gatewayCredentialId: 'gateway-key',
});
const roles = (choice: ReturnType<typeof buildChoice>) => {
  if (!('roles' in choice)) throw new Error(choice.unavailable);
  return choice.roles;
};

describe('Build with me: where the models run', () => {
  it('keeps everything on your own hardware in that mode, whatever was chosen for cloud work', () => {
    const settings = withGateway();
    const chosen = roles(buildChoice('own', { settings, cloud, own: cloud }));
    expect(chosen.rescue).toBeNull();
    for (const target of [chosen.planner, chosen.worker]) {
      expect(runsOnOwnHardware(target, settings)).toBe(true);
      expect(target.api).toMatchObject({ credentialId: 'gateway-key', model: 'gateway/coding' });
    }
  });

  it('plans and rescues in the cloud and builds on your own hardware when both are used', () => {
    const chosen = roles(buildChoice('own-with-cloud', { settings: withGateway(), cloud }));
    expect(chosen.planner).toEqual(cloud);
    expect(chosen.rescue).toEqual(cloud);
    expect(chosen.worker.api?.model).toBe('gateway/coding');
  });

  it('works with no hardware of your own, for a command-line agent or a provider', () => {
    const settings = createDefaultSettings();
    expect(roles(buildChoice('cloud', { settings, cloud: agent })).worker).toEqual(agent);
    expect(defaultBuildMode({ settings, cloud })).toBe('cloud');
    expect(buildChoice('own', { settings, cloud })).toMatchObject({ unavailable: expect.stringContaining('own hardware') });
    expect(buildChoice('own-with-cloud', { settings, cloud })).toMatchObject({ unavailable: expect.any(String) });
  });

  it('never calls a model on your own hardware the cloud one, and never treats a relay as your own', () => {
    const settings = withGateway();
    const gateway = roles(buildChoice('own', { settings })).worker;
    expect(buildChoice('cloud', { settings, cloud: gateway })).toMatchObject({ unavailable: expect.stringContaining('cloud') });
    const relay: RoleTarget = { execution: 'api', api: { provider: 'deepseek', baseUrl: 'http://127.0.0.1:9000/v1', model: 'm' } };
    expect(runsOnOwnHardware(relay, settings)).toBe(false);
    expect(runsOnOwnHardware(agent, settings)).toBe(false);
  });

  it('uses a local model server when there is no gateway', () => {
    const settings = createDefaultSettings();
    const own: RoleTarget = { execution: 'api', api: { provider: 'lmstudio', baseUrl: 'http://127.0.0.1:8080/v1', model: 'local' } };
    expect(roles(buildChoice('own', { settings, own })).worker).toEqual(own);
  });

  it('starts with both when both are ready', () => {
    expect(defaultBuildMode({ settings: withGateway(), cloud })).toBe('own-with-cloud');
    expect(defaultBuildMode({ settings: withGateway() })).toBe('own');
    expect(BUILD_MODES).toHaveLength(3);
  });
});
