import { describe, expect, it } from 'vitest';
import { checkTaskList } from '../apps/desktop/src/main/task-list-check';
import { reviseTasksPrompt } from '../apps/desktop/src/main/build-planner';

const task = (overrides: Partial<Parameters<typeof checkTaskList>[0][number]> = {}) => ({
  title: 'Add focused validation',
  instructions: 'Update the validation in the named source file and explain the expected result.',
  files: ['src/validate.ts'],
  check: 'npm run test -- test/validate.test.ts',
  onlyCheck: false,
  ...overrides,
});

describe('checkTaskList', () => {
  it('accepts a clean task list', () => {
    expect(checkTaskList([task()])).toEqual([]);
  });

  it('flags more than three change files, except on onlyCheck tasks', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
    expect(checkTaskList([task({ files })])[0]?.reason).toContain('more than 3 files');
    expect(checkTaskList([task({ files, onlyCheck: true })])).toEqual([]);
  });

  it('flags missing checks, short instructions, and tasks without a named file', () => {
    expect(checkTaskList([task({ check: '' })].map((item) => ({ ...item, files: [], instructions: 'This is short.' })))).toHaveLength(3);
  });

  it('flags duplicate check and file combinations', () => {
    expect(checkTaskList([task(), task({ title: 'Repeat validation' })]).some(({ reason }) => reason.includes('repeats'))).toBe(true);
  });

  it('flags more than twelve tasks', () => {
    expect(checkTaskList(Array.from({ length: 13 }, (_, i) => task({ title: `Task ${i}` }))).some(({ title }) => title === 'Task list')).toBe(true);
  });

  it('flags several separate asks and whole-suite checks', () => {
    const asks = 'Change a.ts and then change b.ts, also change c.ts, 1. add d.ts 2. add e.ts';
    const concerns = checkTaskList([task({ instructions: asks, check: 'npm test' })]);
    expect(concerns.some(({ reason }) => reason.includes('several separate asks'))).toBe(true);
    expect(concerns.some(({ reason }) => reason.includes('whole-suite'))).toBe(true);
    expect(checkTaskList([task({ instructions: asks, check: 'npm test', onlyCheck: true })])).not.toContainEqual(expect.objectContaining({ reason: expect.stringContaining('whole-suite') }));
  });

  it('returns serious concerns first and caps the result at eight', () => {
    const noisy = task({ files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'], instructions: 'also and then 1. 2.' });
    const concerns = checkTaskList(Array.from({ length: 13 }, (_, i) => ({ ...noisy, title: `Task ${i}` })));
    expect(concerns).toHaveLength(8);
    expect(concerns[0]?.title).toBe('Task list');
  });
});

describe('reviseTasksPrompt', () => {
  it('includes the concerns, previous reply, task shape, and constrained repair instructions', () => {
    const prompt = reviseTasksPrompt('{"tasks":[]}', [{ title: 'Wide task', reason: 'It names too many files.' }]);
    expect(prompt).toContain('"tasks":');
    expect(prompt).toContain('Wide task');
    expect(prompt).toContain('It names too many files.');
    expect(prompt).toContain('{"tasks":[]}');
    expect(prompt).toContain('split broad tasks into the smallest independently checkable steps');
    expect(prompt).toContain('Do not read the project or add scope');
    expect(prompt).toContain('BUILD_REPLY');
    expect(prompt).toContain('END_BUILD_REPLY');
  });
});
