import { describe, expect, it } from 'vitest';
import { maxRunCostFromEnvironment, RunGuard, RunLimitError } from '../apps/desktop/src/main/run-guard';

describe('RunGuard', () => {
  it('stops a run once its estimated cost passes the ceiling', () => {
    const guard = new RunGuard(2);
    expect(() => guard.assertSpend(1.99)).not.toThrow();
    expect(() => guard.assertSpend(2)).toThrow(RunLimitError);
  });

  it('cannot check an unpriced model and can be switched off with zero', () => {
    expect(() => new RunGuard(1).assertSpend(null)).not.toThrow();
    expect(() => new RunGuard(0).assertSpend(999)).not.toThrow();
  });

  it('warns on the third identical call and result, and stops on the fifth', () => {
    const guard = new RunGuard();
    const verdicts = Array.from({ length: 5 }, () => guard.recordToolCall('run_command', { command: 'npm test' }, { exitCode: 1, durationMs: Math.random() }));
    expect(verdicts).toEqual(['ok', 'ok', 'warn', 'warn', 'stop']);
  });

  it('starts counting again when the call or its result changes', () => {
    const guard = new RunGuard();
    guard.recordToolCall('read_file', { path: 'a' }, 'x');
    guard.recordToolCall('read_file', { path: 'a' }, 'x');
    expect(guard.recordToolCall('read_file', { path: 'a' }, 'y')).toBe('ok');
    expect(guard.recordToolCall('read_file', { path: 'b' }, 'y')).toBe('ok');
    expect(guard.repeatCount).toBe(1);
  });

  it('notices a circle of calls that never makes the same one twice running', () => {
    const guard = new RunGuard();
    const circle = ['git diff a', 'git diff b', 'git diff c', 'git status'];
    const verdicts = Array.from({ length: 16 }, (_, index) => guard.recordToolCall('run_command', { command: circle[index % 4] }, { exitCode: 0, durationMs: index }));
    // The first lap is new; the eighth repeat is warned about, and the twelfth stops to ask.
    expect(verdicts.slice(0, 11)).toEqual(Array(11).fill('ok'));
    expect(verdicts.slice(11, 15)).toEqual(Array(4).fill('warn'));
    expect(verdicts[15]).toBe('stop');
    expect(guard.stopMessage).toContain('going round in circles');
    guard.resetRepeat();
    expect(guard.recordToolCall('run_command', { command: 'git status' }, { exitCode: 0 })).toBe('ok');
  });

  it('starts the circle count again when something new turns up, and is not fooled by plan updates', () => {
    const guard = new RunGuard();
    const check = (output: string) => guard.recordToolCall('run_command', { command: 'npm test' }, output);
    for (let round = 0; round < 20; round += 1) {
      // An edit each round is new, so running the same failing check again is not a circle.
      guard.recordToolCall('replace_in_file', { path: 'a.ts', round }, 'ok');
      expect(check('1 failed')).toBe('ok');
    }
    const lapping = new RunGuard();
    const verdicts = Array.from({ length: 28 }, (_, index) => (index % 2
      ? lapping.recordToolCall('update_plan', { items: [] }, { updatedAt: index })
      : lapping.recordToolCall('read_file', { path: index % 4 ? 'a' : 'b' }, 'same')));
    expect(verdicts).toContain('stop');
  });

  it('treats argument key order as the same call', () => {
    const guard = new RunGuard();
    guard.recordToolCall('search_files', { query: 'a', path: 'src' }, []);
    guard.recordToolCall('search_files', { path: 'src', query: 'a' }, []);
    expect(guard.recordToolCall('search_files', { query: 'a', path: 'src' }, [])).toBe('warn');
  });

  it('folds a helper agent\'s spend into the run total', () => {
    const guard = new RunGuard(1);
    expect(guard.externalCostUsd).toBe(0);
    guard.noteExternalCost(0.25);
    guard.noteExternalCost(0.5);
    guard.noteExternalCost(Number.NaN);
    guard.noteExternalCost(-3);
    expect(guard.externalCostUsd).toBe(0.75);
  });

  it('reads the ceiling from the environment and ignores bad values', () => {
    expect(maxRunCostFromEnvironment({ KAI_MAX_RUN_COST_USD: '12.5' })).toBe(12.5);
    expect(maxRunCostFromEnvironment({ KAI_MAX_RUN_COST_USD: '0' })).toBe(0);
    expect(maxRunCostFromEnvironment({ KAI_MAX_RUN_COST_USD: 'lots' })).toBeUndefined();
    expect(maxRunCostFromEnvironment({})).toBeUndefined();
  });
});
