import { describe, expect, it } from 'vitest';
import type { PersistedEvent } from '../packages/contracts/src';
import { RunMeasures } from '../apps/desktop/src/main/run-measures';

const base = { schemaVersion: 1 as const, id: 'e', taskId: 't', timestamp: '2026-01-01T00:00:00.000Z', agent: 'claude' as const };
const call = (name: string, status: 'started' | 'completed' | 'failed', input?: unknown, output?: unknown) =>
  ({ ...base, type: 'tool.call', name, status, input, output }) as PersistedEvent;
const lifecycle = (detail: string) => ({ ...base, type: 'agent.lifecycle', status: 'running', detail }) as PersistedEvent;
const notice = (message: string) => ({ ...base, type: 'notice', message }) as PersistedEvent;

describe('local run measures', () => {
  it('counts steps, re-reads, missed edits, checks, folds and waiting', () => {
    const measures = new RunMeasures(0);
    measures.record(lifecycle('Waiting for your hardware: loading the model.'), 1_000);
    measures.record(lifecycle('Waiting for your hardware: loading the model.'), 30_000);
    measures.record(call('read_file', 'started', { path: 'a.ts' }), 61_000);
    measures.record(call('read_file', 'completed', { path: 'a.ts' }), 61_000);
    measures.record(call('read_file', 'completed', { path: 'a.ts' }), 62_000);
    // Another part of the same file is not a re-read.
    measures.record(call('read_file', 'completed', { path: 'a.ts', start_line: 200 }), 63_000);
    measures.record(call('replace_in_file', 'failed', { path: 'a.ts' }, { error: 'The exact old_text was not found in a.ts.' }), 64_000);
    measures.record(call('run_command', 'completed', { command: 'ls src' }, { exitCode: 0 }), 65_000);
    measures.record(call('run_command', 'failed', { command: 'npx vitest run a.test.ts' }, { exitCode: 1 }), 66_000);
    measures.record(call('run_command', 'failed', { command: 'npm test' }, { error: 'Not allowed.', blocked: true }), 67_000);
    measures.record(notice('Compacted this run: its earlier steps became a summary.'), 68_000);

    expect(measures.summary(360_000)).toBe(
      'This run: 7 steps in 6 min (1 min waiting for the hardware) · 1 file read, 1 re-read · 1 edit missed · 1 check run, 1 failed · history folded once',
    );
  });

  it('says nothing for a run with no tools, and leaves out what did not happen', () => {
    const measures = new RunMeasures(0);
    measures.record(lifecycle('Starting.'), 10);
    expect(measures.summary(5_000)).toBeUndefined();
    measures.record(call('list_files', 'completed'), 20);
    expect(measures.summary(5_000)).toBe('This run: 1 step in 5 s');
  });

  it('says how soon replies started, usually and at worst', () => {
    const measures = new RunMeasures(0);
    measures.record(call('list_files', 'completed'), 20);
    for (const wait of [4_000, 90_000, 6_000]) measures.firstWord(wait);
    expect(measures.summary(120_000)).toBe('This run: 1 step in 2 min · replies started after 6 s (longest 2 min)');
  });
});
