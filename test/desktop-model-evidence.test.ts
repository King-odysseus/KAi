import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BenchmarkNight, RunScore } from '../packages/contracts/src';
import {
  checkAddCall,
  checkPatchCall,
  checkReplaceCall,
  checkStoppedReply,
  configureModelEvidence,
  latestBenchmarkFor,
  ModelEvidenceStore,
  modelKey,
  PROBE_VERSION,
  resolvedModelProfile,
  resolveTier,
  runAdjustment,
  runCapabilityProbe,
  tierFromBenchmark,
  type ProbeChat,
  type ProbeRecord,
} from '../apps/desktop/src/main/model-evidence';
import { levelReason } from '../apps/desktop/src/renderer/src/components/ModelLevelsCard';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'kai-evidence-')); });
afterEach(async () => {
  configureModelEvidence(undefined);
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const call = (name: string, args: unknown) => ({ name, arguments: JSON.stringify(args) });
const allPass: ProbeRecord = { version: PROBE_VERSION, at: '2026-12-24T00:00:00Z', checks: { toolArgs: true, replaceEdit: true, patchEdit: true, stopsWhenDone: true } };
const night = (key: string, passed: number, at = '2026-12-23T03:00:00Z'): BenchmarkNight => ({ night: at.slice(0, 10), at, key, label: key, kaiVersion: 'v', passed, total: 10, failed: [], durationMs: 0 });
const score = (overrides: Partial<RunScore>): RunScore => ({
  at: '2026-12-01T00:00:00Z', projectId: 'p', agent: 'claude', execution: 'api', level: 'standard', completed: true, checkPassed: true, fixRounds: 0, filesChanged: 1, durationMs: 1, ...overrides,
});

describe('the four checks', () => {
  it('passes a tool call only with the right arguments', () => {
    expect(checkAddCall(call('kai_probe_add', { a: 17, b: 25 }))).toBe(true);
    expect(checkAddCall(call('kai_probe_add', { a: 25, b: 17 }))).toBe(true);
    expect(checkAddCall(call('kai_probe_add', { a: '17', b: 24 }))).toBe(false);
    expect(checkAddCall({ name: 'kai_probe_add', arguments: '{not json' })).toBe(false);
  });

  it('passes a find-and-replace edit only when it makes exactly the asked change', () => {
    expect(checkReplaceCall(call('edit_file', { path: 'src/config.js', oldText: 'limit = 10;', newText: 'limit = 25;' }))).toBe(true);
    expect(checkReplaceCall(call('edit_file', { path: './src/config.js', oldText: 'export const limit = 10;', newText: 'export const limit = 25;' }))).toBe(true);
    expect(checkReplaceCall(call('edit_file', { path: 'src/config.js', oldText: 'limit = 10;', newText: 'limit = 20;' }))).toBe(false);
    expect(checkReplaceCall(call('edit_file', { path: 'src/config.js', oldText: 'export const', newText: 'const' }))).toBe(false);
  });

  it('passes a patch only when it applies cleanly and makes the asked change', () => {
    const patch = '*** Begin Patch\n*** Update File: src/config.js\n@@\n-export const limit = 10;\n+export const limit = 25;\n*** End Patch';
    expect(checkPatchCall(call('apply_patch', { patch }))).toBe(true);
    expect(checkPatchCall(call('apply_patch', { patch: patch.replace('25', '30') }))).toBe(false);
    expect(checkPatchCall(call('apply_patch', { patch: 'not a patch' }))).toBe(false);
  });

  it('passes the stop check only for a plain DONE with no tool call', () => {
    expect(checkStoppedReply({ content: 'DONE' })).toBe(true);
    expect(checkStoppedReply({ content: 'DONE', tool_calls: [{}] })).toBe(false);
    expect(checkStoppedReply({ content: 'Let me check first.' })).toBe(false);
  });

  it('runs all four against a model and counts a failed request as a failed check', async () => {
    const chat: ProbeChat = async (body) => {
      const content = JSON.stringify(body.messages);
      if (content.includes('kai_probe_add to add')) return { tool_calls: [{ function: call('kai_probe_add', { a: 17, b: 25 }) }] };
      if (content.includes('Use edit_file')) return { tool_calls: [{ function: call('edit_file', { path: 'src/config.js', oldText: 'limit = 10;', newText: 'limit = 25;' }) }] };
      if (content.includes('Use apply_patch')) throw new Error('server error');
      return { content: 'DONE' };
    };
    const record = await runCapabilityProbe(chat);
    expect(record.checks).toEqual({ toolArgs: true, replaceEdit: true, patchEdit: false, stopsWhenDone: true });
    expect(record.version).toBe(PROBE_VERSION);
  });
});

describe('the level a model runs at', () => {
  it('prefers your own choice over everything', () => {
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding', override: 'weak', evidence: { probe: allPass }, benchmark: [night('api:claude:direct:openai-compatible:gateway/coding', 10)] }))
      .toMatchObject({ tier: 'weak', source: 'manual' });
  });

  it('uses the benchmark before the quick test, and the quick test before the name', () => {
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding', evidence: { probe: allPass }, benchmark: [night('api:claude:direct:openai-compatible:gateway/coding', 9)] }))
      .toMatchObject({ tier: 'strong', source: 'benchmark' });
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding', evidence: { probe: allPass } })).toMatchObject({ tier: 'capable', source: 'probe' });
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding' })).toMatchObject({ tier: 'weak', source: 'name' });
  });

  it('ignores a quick test from an older set of checks', () => {
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding', evidence: { probe: { ...allPass, version: PROBE_VERSION - 1 } } }).source).toBe('name');
  });

  it('turns a benchmark share into a level', () => {
    expect(tierFromBenchmark({ passed: 8, total: 10 })).toBe('strong');
    expect(tierFromBenchmark({ passed: 5, total: 10 })).toBe('capable');
    expect(tierFromBenchmark({ passed: 4, total: 10 })).toBe('weak');
  });

  it('finds the latest benchmark night by model id', () => {
    const history = [night('api:claude:direct:openai-compatible:gateway/coding', 4, '2026-12-20T03:00:00Z'), night('api:claude:direct:openai-compatible:gateway/coding', 9), night('cli:codex:direct::default', 7)];
    expect(latestBenchmarkFor(history, 'openai-compatible', 'gateway/coding')?.passed).toBe(9);
    expect(latestBenchmarkFor(history, 'openai-compatible', 'other')).toBeUndefined();
  });

  it('moves a level a step by real runs, and only with enough of them', () => {
    const clean = Array.from({ length: 6 }, () => score({ provider: 'openai-compatible', providerModel: 'gateway/coding' }));
    const failing = Array.from({ length: 6 }, () => score({ provider: 'openai-compatible', providerModel: 'gateway/coding', completed: false }));
    expect(runAdjustment(clean, 'openai-compatible', 'gateway/coding')).toBe(1);
    expect(runAdjustment(failing, 'openai-compatible', 'gateway/coding')).toBe(-1);
    expect(runAdjustment(clean.slice(0, 4), 'openai-compatible', 'gateway/coding')).toBe(0);
    expect(resolveTier({ provider: 'openai-compatible', model: 'gateway/coding', evidence: { probe: allPass }, scores: clean })).toMatchObject({ tier: 'strong', adjusted: 'up' });
  });

  it('names the edit style the test found works', () => {
    const replaceOnly = { ...allPass, checks: { ...allPass.checks, patchEdit: false } };
    expect(resolveTier({ provider: 'x', model: 'y', evidence: { probe: replaceOnly } }).editStyle).toBe('replace');
  });

  it('says why in one phrase', () => {
    expect(levelReason({ key: 'k', provider: 'p', model: 'm', tier: 'capable', source: 'probe', probe: { passed: 3, total: 4, at: '' }, editStyle: 'patch' }))
      .toBe('quick test (3 of 4); edits best with patches');
    expect(levelReason({ key: 'k', provider: 'p', model: 'm', tier: 'weak', source: 'name' })).toBe('its name only, not yet tested');
  });
});

describe('the profile a run uses', () => {
  it('falls back to the name and starts a test in the background, then uses the measured level', async () => {
    const store = new ModelEvidenceStore(path.join(directory, 'evidence.json'));
    let probes = 0;
    configureModelEvidence({
      overrides: async () => ({}), store, benchmark: async () => [], scores: async () => [],
      probe: async () => { probes += 1; return allPass; },
    });
    const target = { provider: 'openai-compatible', model: 'gateway/coding' };
    expect((await resolvedModelProfile(target)).source).toBe('name');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(probes).toBe(1);
    expect(await store.get(modelKey(target.provider, target.model))).toMatchObject({ probe: { checks: allPass.checks } });
    const after = await resolvedModelProfile(target);
    expect(after).toMatchObject({ tier: 'capable', source: 'probe' });
    expect(after.profile.tier).toBe('capable');
  });

  it('does not test a provider that does not speak the chat format', async () => {
    let probes = 0;
    configureModelEvidence({
      overrides: async () => ({}), store: new ModelEvidenceStore(path.join(directory, 'e.json')), benchmark: async () => [], scores: async () => [],
      probe: async () => { probes += 1; return allPass; },
    });
    await resolvedModelProfile({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(probes).toBe(0);
  });
});
