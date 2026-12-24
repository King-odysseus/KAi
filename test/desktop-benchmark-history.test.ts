import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BenchmarkNight, BenchmarkTarget, EvalResult, EvalRunInput } from '../packages/contracts/src';
import {
  BenchmarkHistoryStore,
  BenchmarkNightRunner,
  benchmarkTargetKey,
  nightOf,
  regressionFor,
  summarizeNight,
  type BenchmarkNightPorts,
  type BenchmarkNightSettings,
} from '../apps/desktop/src/main/benchmark-history';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'kai-bench-history-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const target: BenchmarkTarget = { agent: 'claude', execution: 'api', route: 'direct', model: 'gateway/coding', apiConnection: { provider: 'openai-compatible' } as BenchmarkTarget['apiConnection'] };

function result(passed: boolean, overrides: Partial<EvalResult> = {}): EvalResult {
  return {
    id: 'r', caseId: 'c', projectId: 'p', agent: 'claude', execution: 'api', route: 'direct', startedAt: '2026-12-24T03:00:00.000Z',
    durationMs: 1_000, agentCompleted: true, passed, checkExitCode: passed ? 0 : 1, filesChanged: 1, outputTail: '', ...overrides,
  };
}

function night(passed: number, at: string, overrides: Partial<BenchmarkNight> = {}): BenchmarkNight {
  return { night: at.slice(0, 10), at, key: 'k', label: 'model', kaiVersion: '1.3.79', passed, total: 10, failed: [], durationMs: 0, ...overrides };
}

describe('benchmark nights', () => {
  it('gives one target the same key however its label reads, and different models different keys', () => {
    expect(benchmarkTargetKey(target)).toBe(benchmarkTargetKey({ ...target }));
    expect(benchmarkTargetKey(target)).not.toBe(benchmarkTargetKey({ ...target, model: 'gateway/large' }));
    expect(benchmarkTargetKey({ ...target, model: undefined })).toContain('default');
  });

  it('names the local day', () => {
    expect(nightOf(new Date(2026, 0, 5, 3, 0))).toBe('2026-01-05');
  });

  it('counts passes, lists failures by name and adds up time and cost', () => {
    const summary = summarizeNight(target, [
      { name: 'Fix the invoice', result: result(true, { costUsd: 0.5, durationMs: 2_000 }) },
      { name: 'Add the route', result: result(false, { costUsd: 0.25 }) },
    ], new Date('2026-12-24T03:00:00.000Z'), '1.3.79');
    expect(summary).toMatchObject({ passed: 1, total: 2, failed: ['Add the route'], durationMs: 3_000, costUsd: 0.75, kaiVersion: '1.3.79' });
  });

  it('leaves cost out when nothing was paid', () => {
    expect(summarizeNight(target, [{ name: 'a', result: result(true) }], new Date(), 'v').costUsd).toBeUndefined();
  });
});

describe('regressions', () => {
  it('flags a night two tasks below the usual', () => {
    const history = [night(8, '2026-12-20T03:00:00Z'), night(8, '2026-12-21T03:00:00Z'), night(9, '2026-12-22T03:00:00Z'), night(6, '2026-12-23T03:00:00Z', { failed: ['a', 'b'] })];
    expect(regressionFor(history, 'k')).toMatchObject({ latest: 6, usual: 8, drop: 2, failed: ['a', 'b'] });
  });

  it('does not flag a one-task dip', () => {
    const history = [night(8, '2026-12-20T03:00:00Z'), night(8, '2026-12-21T03:00:00Z'), night(8, '2026-12-22T03:00:00Z'), night(7, '2026-12-23T03:00:00Z')];
    expect(regressionFor(history, 'k')).toBeNull();
  });

  it('needs three earlier nights before it judges', () => {
    expect(regressionFor([night(9, '2026-12-21T03:00:00Z'), night(9, '2026-12-22T03:00:00Z'), night(1, '2026-12-23T03:00:00Z')], 'k')).toBeNull();
  });

  it('does not compare nights with a different number of tasks', () => {
    const history = [night(8, '2026-12-20T03:00:00Z'), night(8, '2026-12-21T03:00:00Z'), night(8, '2026-12-22T03:00:00Z'), night(6, '2026-12-23T03:00:00Z', { total: 12 })];
    expect(regressionFor(history, 'k')).toBeNull();
  });

  it('uses only the last seven earlier nights as the usual', () => {
    const old = Array.from({ length: 5 }, (_, i) => night(2, `2026-12-0${i + 1}T03:00:00Z`));
    const recent = Array.from({ length: 7 }, (_, i) => night(5, `2026-12-1${i}T03:00:00Z`));
    expect(regressionFor([...old, ...recent, night(4, '2026-12-23T03:00:00Z')], 'k')).toBeNull();
  });
});

describe('the history store', () => {
  it('keeps nights and drops ones older than ninety days', async () => {
    const store = new BenchmarkHistoryStore(path.join(directory, 'history.json'), () => new Date('2026-12-24T00:00:00Z'));
    await store.add(night(5, '2026-08-01T03:00:00Z'));
    await store.add(night(6, '2026-12-23T03:00:00Z'));
    expect((await store.list()).map((item) => item.passed)).toEqual([6]);
  });

  it('reads an unreadable file as empty', async () => {
    expect(await new BenchmarkHistoryStore(path.join(directory, 'missing.json')).list()).toEqual([]);
  });
});

describe('the night runner', () => {
  function ports(overrides: Partial<BenchmarkNightPorts> & { settings?: BenchmarkNightPorts['settings'] } = {}) {
    let lastRunAt: string | undefined;
    const runs: EvalRunInput[] = [];
    const settings: BenchmarkNightSettings = { enabled: true, at: '03:00', targets: [target] };
    const value: BenchmarkNightPorts = {
      settings: async () => settings,
      cases: async () => [{ projectId: 'p', caseId: 'c1', name: 'One' }, { projectId: 'p', caseId: 'c2', name: 'Two' }],
      runEval: async (input) => { runs.push(input); return result(input.caseId === 'c1'); },
      busy: () => false,
      lastRunAt: async () => lastRunAt,
      setLastRunAt: async (at) => { lastRunAt = at; },
      kaiVersion: '1.3.79',
      now: () => new Date(2026, 11, 24, 3, 30),
      sleep: async () => undefined,
      ...overrides,
    };
    return { value, runs, get lastRunAt() { return lastRunAt; }, set lastRunAt(at: string | undefined) { lastRunAt = at; } };
  }

  it('only starts the clock the first time it is switched on', async () => {
    const fake = ports();
    const runner = new BenchmarkNightRunner(new BenchmarkHistoryStore(path.join(directory, 'h.json')), fake.value);
    expect(await runner.tick()).toBeNull();
    expect(fake.runs).toHaveLength(0);
    expect(fake.lastRunAt).toBeDefined();
  });

  it('runs every task for every target once the night is due, and records it', async () => {
    const fake = ports();
    fake.lastRunAt = new Date(2026, 11, 23, 3, 30).toISOString();
    const store = new BenchmarkHistoryStore(path.join(directory, 'h.json'), () => new Date(2026, 11, 24, 4, 0));
    const outcome = await new BenchmarkNightRunner(store, fake.value).tick();
    expect(fake.runs.map((run) => run.caseId)).toEqual(['c1', 'c2']);
    expect(fake.runs[0]).toMatchObject({ model: 'gateway/coding', execution: 'api', apiConnection: { provider: 'openai-compatible' } });
    expect(outcome?.nights[0]).toMatchObject({ passed: 1, total: 2, failed: ['Two'] });
    expect(await store.list()).toHaveLength(1);
  });

  it('does nothing when switched off or before the time comes round', async () => {
    const off = ports({ settings: async () => ({ enabled: false, at: '03:00', targets: [target] }) });
    off.lastRunAt = '2026-01-01T00:00:00.000Z';
    expect(await new BenchmarkNightRunner(new BenchmarkHistoryStore(path.join(directory, 'a.json')), off.value).tick()).toBeNull();
    const early = ports();
    early.lastRunAt = new Date(2026, 11, 24, 3, 10).toISOString();
    expect(await new BenchmarkNightRunner(new BenchmarkHistoryStore(path.join(directory, 'b.json')), early.value).tick()).toBeNull();
    expect(off.runs.length + early.runs.length).toBe(0);
  });

  it('waits while a person is running something', async () => {
    let busyChecks = 0;
    const fake = ports({ busy: () => ++busyChecks < 3 });
    await new BenchmarkNightRunner(new BenchmarkHistoryStore(path.join(directory, 'h.json')), fake.value).runNight();
    expect(busyChecks).toBeGreaterThanOrEqual(3);
    expect(fake.runs).toHaveLength(2);
  });

  it('refuses a second run while one is going', async () => {
    let release: () => void = () => undefined;
    const fake = ports({ runEval: () => new Promise((resolve) => { release = () => resolve(result(true)); }) });
    const runner = new BenchmarkNightRunner(new BenchmarkHistoryStore(path.join(directory, 'h.json')), fake.value);
    const first = runner.runNight();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(runner.runNight()).rejects.toThrow('already running');
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await first;
  });
});
