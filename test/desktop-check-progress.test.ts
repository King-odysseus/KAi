import { describe, expect, it } from 'vitest';
import { CheckProgress, failureSignature } from '../apps/desktop/src/main/check-progress';

const failing = (detail: string, duration = '7.98s') => ({
  exitCode: 1,
  stdout: ` \u001b[31m\u00d7\u001b[39m ${detail} 497ms\n Tests  2 failed | 12 passed (14)\n Start at  16:34:13\n Duration  ${duration}`,
  stderr: '',
});
const passing = { exitCode: 0, stdout: 'Tests  14 passed (14)', stderr: '' };
const run = (progress: CheckProgress, output: unknown, command = 'npx vitest run a.test.jsx') => progress.observe('run_command', { command }, output).kind;

describe('stuck detection', () => {
  it('reads the same failure as the same, whatever the timings say', () => {
    expect(failureSignature('run_command', failing('opens the menu', '7.98s'))).toBe(failureSignature('run_command', failing('opens the menu', '12.01s')));
    expect(failureSignature('run_command', failing('opens the menu'))).not.toBe(failureSignature('run_command', failing('groups the projects')));
    expect(failureSignature('run_command', passing)).toBeUndefined();
    expect(failureSignature('read_file', failing('opens the menu'))).toBeUndefined();
  });

  it('warns on the third and stops on the fourth', () => {
    const progress = new CheckProgress();
    expect([1, 2, 3, 4].map(() => run(progress, failing('opens the menu')))).toEqual(['ok', 'ok', 'warn', 'stuck']);
  });

  it('gives a matching hint on the second identical failure and keeps it in later notices', () => {
    const progress = new CheckProgress();
    progress.noteWrittenFile("import { render, screen, waitFor } from '@testing-library/react';\nvi.useFakeTimers();");
    const output = { ...failing('Test timed out after 5000ms'), stdout: 'FAIL Test timed out after 5000ms (Vitest)' };
    expect(run(progress, output)).toBe('ok');
    const second = progress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, output);
    expect(second.kind).toBe('ok');
    expect(second.notice).toContain('advanceTimers');
    const third = progress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, output);
    expect(third.kind).toBe('warn');
    expect(third.notice).toContain('shouldAdvanceTime');
    const fourth = progress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, output);
    expect(fourth.kind).toBe('stuck');
    expect(fourth.notice).toContain('advanceTimers');
  });

  it('does not add a hint for ordinary assertion failures, passing checks or timeouts without fake timers', () => {
    const progress = new CheckProgress();
    const assertion = failing('AssertionError: expected 1 to equal 2');
    expect(progress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, assertion).notice).toBeUndefined();
    expect(progress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, passing).notice).toBeUndefined();

    const timeoutProgress = new CheckProgress();
    const timeout = { ...failing('Test timed out after 5000ms'), stdout: 'FAIL Test timed out after 5000ms (Vitest)' };
    for (let index = 0; index < 3; index += 1) timeoutProgress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, timeout);
    expect(timeoutProgress.observe('run_command', { command: 'npx vitest run a.test.jsx' }, timeout).notice)
      .not.toContain('advanceTimers');
  });

  it('counts a run that swings between two failures', () => {
    const progress = new CheckProgress();
    const kinds = ['a', 'b', 'a', 'b', 'a', 'b', 'a'].map((name) => run(progress, failing(name)));
    expect(kinds.at(-1)).toBe('stuck');
  });

  it('forgets a failure once that command passes, with or without changing folder first', () => {
    const progress = new CheckProgress();
    for (let index = 0; index < 3; index += 1) run(progress, failing('x'));
    run(progress, passing, 'cd "C:\\some project" && npx vitest run a.test.jsx');
    expect(run(progress, failing('x'))).toBe('ok');
  });

  it('keeps counting when a different command passes in between', () => {
    const progress = new CheckProgress();
    for (let index = 0; index < 3; index += 1) {
      run(progress, failing('x'));
      run(progress, passing, 'npm run lint');
    }
    expect(run(progress, failing('x'))).toBe('stuck');
  });
});
