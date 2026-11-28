import { describe, expect, it } from 'vitest';
import { ChangeGuard, isTestPath, isTestTask, weakerTestNotes } from '../apps/desktop/src/main/change-guard';

describe('guard rails for a task about tests', () => {
  it('knows a task about tests from one that is not', () => {
    expect(isTestTask('Find one small part of this project that has no test. Add a test for it, run the tests.')).toBe(true);
    expect(isTestTask('Write unit tests for the parser.')).toBe(true);
    expect(isTestTask('Fix the login bug and make the tests pass.')).toBe(false);
    expect(isTestTask('Add a settings page.')).toBe(false);
  });

  it('tells test files from app files', () => {
    for (const file of ['a/b.test.tsx', 'a/b.spec.js', 'test/a.ts', 'src/__tests__/a.js', 'tasks/test_models.py']) expect(isTestPath(file)).toBe(true);
    for (const file of ['src/components/WorkScopeSelector.jsx', 'desktop/main/ipc/index.ts', 'src/latest/a.ts']) expect(isTestPath(file)).toBe(false);
  });

  it('asks about app code, once per file, and leaves tests alone', () => {
    const guard = new ChangeGuard(true);
    expect(guard.unagreedChanges('replace_in_file', { path: 'src/Selector.jsx' })).toEqual(['src/Selector.jsx']);
    expect(guard.unagreedChanges('write_file', { path: 'src/Selector.test.jsx' })).toEqual([]);
    expect(guard.unagreedChanges('read_file', { path: 'src/Selector.jsx' })).toEqual([]);
    expect(guard.unagreedChanges('write_file', { path: '.kai/plan.json' })).toEqual([]);
    guard.allow(['src/Selector.jsx']);
    expect(guard.unagreedChanges('multi_edit', { path: './src/Selector.jsx' })).toEqual([]);
  });

  it('sees an app file edited in place by a shell command', () => {
    const guard = new ChangeGuard(true);
    expect(guard.unagreedChanges('run_command', { command: 'sed -i "152a export * from x" desktop/main/ipc/index.ts' })).toEqual(['desktop/main/ipc/index.ts']);
    expect(guard.unagreedChanges('run_command', { command: "sed -i 's/a/b/' src/a.test.js" })).toEqual([]);
    expect(guard.unagreedChanges('run_command', { command: "sed -n '150,154p' desktop/main/ipc/index.ts" })).toEqual([]);
    expect(guard.unagreedChanges('run_command', { command: 'npx vitest run src/a.test.js' })).toEqual([]);
  });

  it('holds a task to its file list, whatever the task is about', () => {
    const guard = new ChangeGuard(false, ['src/parser.ts', 'test/']);
    expect(guard.unagreedChanges('write_file', { path: 'src/parser.ts' })).toEqual([]);
    expect(guard.unagreedChanges('create_file', { path: 'test/new/parser.test.ts' })).toEqual([]);
    expect(guard.unagreedChanges('multi_edit', { path: './SRC/Parser.ts' })).toEqual([]);
    expect(guard.unagreedChanges('write_file', { path: 'src/parser.ts.bak' })).toEqual(['src/parser.ts.bak']);
    expect(guard.unagreedChanges('move_file', { from: 'src/parser.ts', to: 'src/other.ts' })).toEqual(['src/other.ts']);
    expect(guard.unagreedChanges('write_file', { path: '.kai/plans/a.json' })).toEqual([]);
    guard.allow(['src/other.ts']);
    expect(guard.unagreedChanges('delete_file', { path: 'src/other.ts' })).toEqual([]);
  });

  it('lets the file list decide in a task about tests', () => {
    const guard = new ChangeGuard(true, ['src/selector.js']);
    expect(guard.unagreedChanges('write_file', { path: 'src/selector.js' })).toEqual([]);
    expect(guard.unagreedChanges('write_file', { path: 'src/selector.test.js' })).toEqual(['src/selector.test.js']);
  });

  it('stays out of other tasks', () => {
    expect(new ChangeGuard(false).unagreedChanges('write_file', { path: 'src/a.js' })).toEqual([]);
  });

  it('says when a test lost a check or was skipped', () => {
    const lost = '@@ -1,3 +1,2 @@\n-    expect(taskMatchesScope({ project_id: 0 }, \'operations\')).toBe(false)\n   other()';
    expect(weakerTestNotes('src/a.test.js', lost).join(' ')).toContain('fewer assertion');
    expect(weakerTestNotes('src/a.test.js', "@@ -1 +1 @@\n-it('x', () => {\n+it.skip('x', () => {").join(' ')).toContain('skipped');
    expect(weakerTestNotes('src/a.js', lost)).toEqual([]);
    expect(weakerTestNotes('src/a.test.js', '@@ -1 +1,2 @@\n+  expect(1).toBe(1)')).toEqual([]);
  });
});
