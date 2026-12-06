import { describe, expect, it, vi } from 'vitest';
import type { ProviderModelCatalog } from '../packages/contracts/src';
import { MODEL_LIST_BACKOFF_MS, MODEL_LIST_TTL_MS, ModelListCache, retryAfterMs } from '../apps/desktop/src/main/model-list-cache';

const live: ProviderModelCatalog = { provider: 'openai-compatible', models: ['gateway/coding'], source: 'live', fetchedAt: '2026-12-06T10:00:00.000Z', error: null };
const failed: ProviderModelCatalog = { ...live, models: [], source: 'preset', error: 'The provider model list request failed (429)' };

describe('model list cache', () => {
  it('shares one ask between callers that arrive together, and reuses a live answer for a minute', async () => {
    let clock = 0;
    const cache = new ModelListCache(() => clock);
    const load = vi.fn(async () => live);
    await Promise.all(Array.from({ length: 20 }, () => cache.get('a', load)));
    expect(load).toHaveBeenCalledTimes(1);
    clock += MODEL_LIST_TTL_MS - 1;
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(1);
    clock += 2;
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('asks again at once for another server, or when the person presses Refresh', async () => {
    const cache = new ModelListCache(() => 0);
    const load = vi.fn(async () => live);
    await cache.get('a', load);
    await cache.get('b', load);
    await cache.get('a', load, { refresh: true });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('backs off 5, 10, 30 then 60 seconds after failures, and starts over after a live answer', async () => {
    let clock = 0;
    const cache = new ModelListCache(() => clock);
    const load = vi.fn(async () => failed);
    const waits: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const before = load.mock.calls.length;
      await cache.get('a', load);
      expect(load.mock.calls.length).toBe(before + 1);
      const wait = MODEL_LIST_BACKOFF_MS[Math.min(attempt, MODEL_LIST_BACKOFF_MS.length - 1)]!;
      waits.push(wait);
      clock += wait - 1;
      await cache.get('a', load);
      expect(load.mock.calls.length).toBe(before + 1);
      clock += 2;
    }
    expect(waits).toEqual([5_000, 10_000, 30_000, 60_000, 60_000]);
    load.mockImplementation(async () => live);
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(6);
    clock += 5_000;
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(6);
  });

  it('waits as long as Retry-After asks when that is longer than the back-off', async () => {
    let clock = 0;
    const cache = new ModelListCache(() => clock);
    const load = vi.fn(async (observe: (failure: { status?: number; retryAfterMs?: number }) => void) => { observe({ status: 429, retryAfterMs: 45_000 }); return failed; });
    await cache.get('a', load);
    clock += 44_000;
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(1);
    clock += 2_000;
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterMs('30')).toBe(30_000);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(30_000);
    expect(retryAfterMs(null)).toBeUndefined();
    expect(retryAfterMs('soon')).toBeUndefined();
  });
});
