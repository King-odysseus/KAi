import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSettings, modelHostOf } from '../packages/contracts/src';
import { configureGatewayAddress, resetGatewayAddressCache, resolveGatewayAddress } from '../apps/desktop/src/main/gateway-address';

describe('gateway ownership and addressing', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetGatewayAddressCache(); });

  it('marks only an opted-in OpenAI-compatible gateway as own hardware', () => {
    const settings = { ...createDefaultSettings(), gatewayOwnHardware: true, directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' } };
    expect(modelHostOf({ provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' }, settings)).toBe('own-hardware');
    expect(modelHostOf({ provider: 'openai-compatible', baseUrl: 'https://other.example/v1' }, settings)).toBe('cloud');
    expect(modelHostOf({ provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' }, createDefaultSettings())).toBe('cloud');
  });

  it('recognises a saved gateway role while Direct API defaults to DeepSeek', async () => {
    const defaults = createDefaultSettings();
    const settings = {
      ...defaults,
      gatewayOwnHardware: true,
      gatewayAwayUrl: 'https://relay.example/v1',
      gatewayCredentialId: 'provider.gateway',
      directApi: { ...defaults.directApi, provider: 'deepseek' as const, baseUrl: 'https://api.deepseek.com/v1' },
    };
    const connection = { provider: 'openai-compatible' as const };
    expect(modelHostOf(connection, settings)).toBe('own-hardware');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('home gateway unavailable'); }));
    await expect(resolveGatewayAddress(connection, settings)).resolves.toEqual({ baseUrl: 'https://relay.example/v1', label: 'away' });
  });

  it('uses the home gateway when its quick health check succeeds', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      return new Response('Authentication credentials were not provided', { status: 401 });
    });
    vi.stubGlobal('fetch', fetch);
    const address = await resolveGatewayAddress(
      { provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' },
      { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayHomeUrl: 'http://192.168.1.20:8000/v1', directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' } },
      'should-not-be-sent',
    );
    expect(address).toEqual({ baseUrl: 'http://192.168.1.20:8000/v1', label: 'home', statusRoot: 'http://192.168.1.20:8000' });
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      'http://192.168.1.20:8000/v1/models',
      'http://192.168.1.20:8000/api/routing/queue/',
    ]);
  });

  it('keeps an own-hardware connection on Away when no Home address is configured', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const address = await resolveGatewayAddress(
      { provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' },
      { ...createDefaultSettings(), gatewayOwnHardware: true, directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' } },
    );
    expect(address).toEqual({ baseUrl: 'https://relay.example/v1', label: 'away' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the configured Away relay when Home is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const address = await resolveGatewayAddress(
      { provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' },
      { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayHomeUrl: 'http://192.168.1.20:8000/v1', directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible', baseUrl: 'https://relay.example/v1' } },
    );
    expect(address).toEqual({ baseUrl: 'https://relay.example/v1', label: 'away' });
  });

  it('checks home once a minute at most, and sends the key only to an address that has already answered as the gateway', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const seen: Array<{ url: string; authorization: string | null }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get('authorization');
      seen.push({ url: String(input), authorization });
      return authorization ? new Response('{}', { status: 200 }) : new Response('Authentication credentials were not provided', { status: 401 });
    }));
    const connection = { provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' };
    const settings = { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayHomeUrl: 'http://192.168.1.20:8000/v1', directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' } };
    await resolveGatewayAddress(connection, settings, 'gateway-key');
    await Promise.all(Array.from({ length: 10 }, () => resolveGatewayAddress(connection, settings, 'gateway-key')));
    expect(seen).toHaveLength(2);
    expect(seen.every((entry) => entry.authorization === null)).toBe(true);
    vi.setSystemTime(Date.now() + 61_000);
    const again = await resolveGatewayAddress(connection, settings, 'gateway-key');
    expect(again).toMatchObject({ label: 'home', statusRoot: 'http://192.168.1.20:8000' });
    expect(seen.slice(2).map((entry) => entry.authorization)).toEqual(['Bearer gateway-key', 'Bearer gateway-key']);
  });

  it('never sends the placeholder key', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetch = vi.fn(async () => new Response('Authentication credentials were not provided', { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    const connection = { provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' };
    const settings = { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayHomeUrl: 'http://192.168.1.20:8000/v1', directApi: { ...createDefaultSettings().directApi, provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' } };
    await resolveGatewayAddress(connection, settings, 'lm-studio');
    vi.setSystemTime(Date.now() + 61_000);
    await resolveGatewayAddress(connection, settings, 'lm-studio');
    expect(fetch.mock.calls.every(([, init]) => !new Headers((init as RequestInit | undefined)?.headers).has('authorization'))).toBe(true);
  });
});

describe('gateway address checks across restarts and while KAI is idle', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetGatewayAddressCache(); });
  const base = createDefaultSettings();
  const settings = { ...base, gatewayOwnHardware: true, gatewayHomeUrl: 'http://192.168.0.5:8000/v1', gatewayAwayUrl: 'https://relay.example/v1', directApi: { ...base.directApi, provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1' } };
  const connection = { provider: 'openai-compatible' as const };

  it('sends the key from the first check when the address was proven before the restart', async () => {
    const seen: Array<string | undefined> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push((init?.headers as Record<string, string> | undefined)?.Authorization);
      return new Response('[]', { status: 200 });
    }));
    configureGatewayAddress({ verified: ['http://192.168.0.5:8000/v1'] });
    await resolveGatewayAddress(connection, settings, 'real-key');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((header) => header === 'Bearer real-key')).toBe(true);
  });

  it('remembers an address once it answers as the gateway', async () => {
    const remembered: string[][] = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"Authentication credentials were not provided."}', { status: 401 })));
    configureGatewayAddress({ remember: (addresses) => remembered.push(addresses) });
    await resolveGatewayAddress(connection, settings, 'real-key');
    expect(remembered.at(-1)).toEqual(['http://192.168.0.5:8000/v1']);
  });

  it('asks nothing of the gateway for its own sake when no window is open, but a run still may', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('{"detail":"Authentication credentials were not provided."}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    configureGatewayAddress({ mayCheck: () => false });
    await resolveGatewayAddress(connection, settings, 'k');
    const first = fetchMock.mock.calls.length;
    vi.advanceTimersByTime(10 * 60_000);
    await resolveGatewayAddress(connection, settings, 'k');
    expect(fetchMock.mock.calls.length).toBe(first);
    await resolveGatewayAddress(connection, settings, 'k', { run: true });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(first);
  });
});
