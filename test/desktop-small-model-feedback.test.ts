import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { failureSignature, hidesFailure } from '../apps/desktop/src/main/check-progress';
import { buildProjectContext } from '../apps/desktop/src/main/context-builder';
import { instructionsForTask, withBuildException } from '../apps/desktop/src/main/execution-rules';
import { DesktopProjectToolRuntime, shellNote } from '../apps/desktop/src/main/project-tools';
import { startWorkingMemory } from '../apps/desktop/src/main/working-memory';

// Each case here is something seen in a real run where a model on the person's own hardware went round in circles.

const failedRun = [
  ' ❯ src/Settings.test.jsx (79 tests | 1 failed) 224ms',
  '   × shows an error when saving fails 220ms',
  'TestingLibraryElementError: Unable to find an accessible element with the role "textbox"',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 78 passed (79)',
].join('\n');

describe('a failed check hidden by a pipe', () => {
  it('is seen for what it is', () => {
    for (const command of [
      'npm test -- src/Settings.test.jsx 2>&1 | tail -50',
      'npm test -- src/Settings.test.jsx 2>&1 | grep -E "Test Files|Tests"',
      'npm test -- src/Settings.test.jsx 2>&1 | grep -B10 "Unable to find"',
      'cd app && npx vitest run 2>&1 | head -100',
      'python manage.py test tasks 2>&1; echo done',
    ]) expect(hidesFailure(command, 0, failedRun), command).toBe(true);
    expect(hidesFailure('pytest -q | tail -3', 0, '== 2 failed, 10 passed in 3.10s ==')).toBe(true);
    expect(hidesFailure('npm run build | tail -5', 0, "src/a.ts(1,1): error TS2304: Cannot find name 'x'.")).toBe(true);
    expect(failureSignature('run_command', { exitCode: 0, hiddenFailure: true, stdout: failedRun })).toBeDefined();
  });

  it('is not seen where nothing failed, or nothing was run', () => {
    expect(hidesFailure('npm test 2>&1 | tail -5', 0, ' Test Files  1 passed (1)\n      Tests  79 passed (79)')).toBe(false);
    // Reading a test file shows the words without running anything.
    expect(hidesFailure('grep -n "TypeError" src/Settings.test.jsx | head', 0, 'TypeError: expected')).toBe(false);
    expect(hidesFailure('cat src/a.test.js | head', 0, failedRun)).toBe(false);
    // Without a pipe the exit code speaks for itself.
    expect(hidesFailure('npm test', 0, failedRun)).toBe(false);
    expect(hidesFailure('npm test | tail', 1, failedRun)).toBe(false);
  });
});

describe('what a small model is told by the tools', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });
  const project = async () => { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-feedback-')); directories.push(directory); return directory; };

  it('refuses an edit that would change nothing', async () => {
    const root = await project();
    await fs.writeFile(path.join(root, 'a.js'), 'const a = 1;\n');
    const runtime = new DesktopProjectToolRuntime(root);
    for (const [name, input] of [
      ['multi_edit', { path: 'a.js', edits: [{ old_text: 'const a = 1;', new_text: 'const a = 1;' }] }],
      ['replace_in_file', { path: 'a.js', old_text: 'a = 1', new_text: 'a = 1' }],
      ['write_file', { path: 'a.js', content: 'const a = 1;\n' }],
    ] as const) {
      const result = await runtime.execute(name, input);
      expect(result.ok, name).toBe(false);
      expect(JSON.stringify(result.output)).toContain('nothing would change');
    }
  });

  it('says which shell commands run in', () => {
    const runtime = new DesktopProjectToolRuntime(os.tmpdir());
    const run = runtime.toolDefinitions().find((definition) => (definition as { name: string }).name === 'run_command') as { description: string };
    if (process.platform === 'win32') expect(run.description).toMatch(/Git Bash|cmd\.exe/);
    expect(shellNote('linux')).toBe('');
  });

  it('keeps the failing check in memory after other commands, and says when a file is being reworked', async () => {
    const root = await project();
    const memory = startWorkingMemory({});
    for (let edit = 0; edit < 3; edit += 1) memory.observe('multi_edit', { path: 'a.test.js' }, {}, true);
    memory.observe('run_command', { command: 'npm test | tail' }, { exitCode: 0, hiddenFailure: true, stdout: failedRun }, true);
    memory.observe('run_command', { command: 'ls src' }, { exitCode: 0, stdout: 'a.js' }, true);
    const folded = await memory.fold(root, 10_000, '');
    expect(folded).toContain('Still failing: npm test | tail');
    expect(folded).toContain('Unable to find');
    expect(folded).toContain('a.test.js 3 times');
    memory.observe('run_command', { command: 'npm test | tail' }, { exitCode: 0, stdout: 'ok' }, true);
    expect(await memory.fold(root, 10_000, '')).not.toContain('Still failing');
  });
});

describe('the instructions for one task of a build', () => {
  it('leaves out sessions, memory and committing, and keeps the rules about code and the build', () => {
    const rules = withBuildException(instructionsForTask([
      '# Standing rules', '1. **Read first.**', '## Commit & Push', 'Always push.', '## Code style', 'Use the existing helpers.',
      '# Cognitive1 Workflow', 'Start a session.', '## Required Session Steps', 'Call session_start.',
    ].join('\n')));
    expect(rules).toContain('Read first');
    expect(rules).toContain('Use the existing helpers');
    expect(rules).toContain('Exception for build tasks');
    for (const gone of ['Always push', 'Start a session', 'session_start']) expect(rules).not.toContain(gone);
  });

  it('leaves out notes from other work and the list of skills', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-task-context-'));
    try {
      await fs.mkdir(path.join(root, '.kai'), { recursive: true });
      await fs.writeFile(path.join(root, '.kai', 'ARCHITECT.md'), '## An old plan for other work\n');
      await fs.writeFile(path.join(root, 'AGENTS.md'), '## Naming\nUse plain names.\n## Session Checklist\nEnd your session.\n');
      const whole = await buildProjectContext(root, {});
      const task = await buildProjectContext(root, { forTask: instructionsForTask });
      expect(whole.text).toContain('An old plan');
      expect(task.text).toContain('Use plain names');
      expect(task.text).not.toContain('An old plan');
      expect(task.text).not.toContain('End your session');
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
