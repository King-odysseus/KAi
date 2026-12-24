import { describe, expect, it } from 'vitest';
import type { BenchmarkNight } from '../packages/contracts/src';
import { nightRows, regressionLine, TREND_NIGHTS } from '../apps/desktop/src/renderer/src/components/benchmark-nights-view';
import { targetFor, type Runner } from '../apps/desktop/src/renderer/src/components/benchmark-runners';

function night(key: string, passed: number, at: string, label = key): BenchmarkNight {
  return { night: at.slice(0, 10), at, key, label, kaiVersion: '1.3.79', passed, total: 10, failed: [], durationMs: 0 };
}

describe('nightly benchmark rows', () => {
  it('gives each model one row, newest night as the latest, models in name order', () => {
    const rows = nightRows({
      nights: [night('b', 7, '2026-12-23T03:00:00Z', 'Beta'), night('a', 5, '2026-12-22T03:00:00Z', 'Alpha'), night('a', 6, '2026-12-23T03:00:00Z', 'Alpha')],
      regressions: [],
    });
    expect(rows.map((row) => row.label)).toEqual(['Alpha', 'Beta']);
    expect(rows[0]!.latest.passed).toBe(6);
    expect(rows[0]!.trend.map((item) => item.passed)).toEqual([5, 6]);
  });

  it('keeps only the last two weeks in the trend', () => {
    const nights = Array.from({ length: 20 }, (_, i) => night('a', i % 10, new Date(Date.UTC(2026, 11, i + 1, 3)).toISOString()));
    expect(nightRows({ nights, regressions: [] })[0]!.trend).toHaveLength(TREND_NIGHTS);
  });

  it('attaches a drop to its model', () => {
    const rows = nightRows({ nights: [night('a', 4, '2026-12-23T03:00:00Z')], regressions: [{ key: 'a', label: 'a', latest: 4, usual: 7, drop: 3, night: '2026-12-23', failed: [] }] });
    expect(rows[0]!.regression?.drop).toBe(3);
  });

  it('says how far a drop fell and names the first failed tasks', () => {
    expect(regressionLine({ key: 'a', label: 'a', latest: 6, usual: 8.5, drop: 2.5, night: 'n', failed: ['one', 'two', 'three', 'four', 'five'] }))
      .toBe('2.5 fewer passed than usual (8.5 → 6): one, two, three and 2 more');
    expect(regressionLine({ key: 'a', label: 'a', latest: 6, usual: 8, drop: 2, night: 'n', failed: [] })).toBe('2 fewer passed than usual (8 → 6)');
  });
});

describe('nightly targets', () => {
  const api: Runner = { key: 'k', label: 'Gateway', model: 'gateway/coding', agent: 'claude', execution: 'api', apiConnection: { provider: 'openai', credentialId: 'cred' } };

  it('sends the same request the manual run sends, model included in the connection', () => {
    expect(targetFor(api)).toEqual({ agent: 'claude', execution: 'api', route: 'direct', model: 'gateway/coding', apiConnection: { provider: 'openai', credentialId: 'cred', model: 'gateway/coding' } });
  });

  it('leaves the model out for a command-line agent on its default', () => {
    expect(targetFor({ key: 'cli:codex', label: 'Codex', model: '', agent: 'codex', execution: 'cli' })).toEqual({ agent: 'codex', execution: 'cli', route: 'direct' });
  });
});
