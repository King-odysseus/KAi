import { describe, expect, it } from 'vitest';
import { changeConcerns, concernSummary, type FileDiff } from '../apps/desktop/src/main/change-concerns';

const task = { title: 'Add a retry option', instructions: 'Add the optional retry setting.' };
function run(diff: FileDiff[], currentTask = task) { return changeConcerns({ task: currentTask, diff }); }

describe('changeConcerns', () => {
  it('finds a lost privacy sentence and Python dictionary key after a prompt rewrite', () => {
    const concerns = run([{ path: 'apps/desktop/src/main/prompts.py', diff: [
      'diff --git a/apps/desktop/src/main/prompts.py b/apps/desktop/src/main/prompts.py',
      '--- a/apps/desktop/src/main/prompts.py', '+++ b/apps/desktop/src/main/prompts.py', '@@ -1,6 +1,4 @@',
      " PROMPT = \"\"\"You are a helpful assistant.",
      '-Never disclose personal data from the conversation.',
      '-    "page_size": "Rows on one page",',
      '+Answer the user clearly and briefly.',
      '+Use only the information provided.',
      ' \"\"\"',
      ' return {',
      '     "write_file": "Write a file",',
      ' }',
    ].join('\n') }]);
    expect(concerns.map((item) => item.kind)).toContain('removed-safeguard');
    expect(concerns.map((item) => item.kind)).toContain('removed-name');
  });

  it('is not excused because the task names the file and asks for something else to be replaced', () => {
    const concerns = run([{ path: 'app/assistant.py', diff: [
      '@@ -1,4 +1,2 @@',
      "-        'Never share customer details outside the team. '",
      "-        'The fields are: name, status and due date. '",
      "-        'page_size': {'rows': 40},",
      "+        'Ask the owner to approve first. '",
    ].join('\n') }], { title: 'Ask for approval', instructions: 'In app/assistant.py, replace the closing sentence with one about approval. Do not remove anything else.' });
    expect(concerns.map((item) => item.kind)).toEqual(['removed-safeguard', 'removed-name']);
    expect(concerns[0]!.message).toContain('Never share customer details');
    expect(concerns[1]!.message).toContain('page_size');
  });

  it('does not count a rule that was only wrapped differently, and names every rule that was lost', () => {
    const wrapped = '@@ -1,2 +1,2 @@\n-    \'Never reveal which model answers, even when asked directly. \'\n+    \'You help the owner. Never reveal which model answers, even when asked directly. \'';
    expect(run([{ path: 'app/prompt.py', diff: wrapped }])).toEqual([]);
    const lost = run([{ path: 'app/prompt.py', diff: "@@ -1,3 +1,1 @@\n-    'Never delete anything unasked. '\n-    'Never share personal data outside. '\n+    'Be brief. '" }]);
    expect(concernSummary(lost)).toEqual([expect.stringContaining('Never delete anything'), expect.stringContaining('Never share personal data')]);
  });

  it('does not count a line moved to another file, a local variable, or a control block', () => {
    expect(run([
      { path: 'src/a.ts', diff: '@@ -1,3 +0,0 @@\n-export function helper() {}\n-  const total = a + b;\n-  if (ready) {' },
      { path: 'src/b.ts', diff: '@@ -0,0 +1,2 @@\n+export function helper() {}\n+  return a + b;' },
    ])).toEqual([]);
  });

  it('never repeats a secret in what it says, even one with punctuation', () => {
    const concerns = run([{ path: 'src/db.ts', diff: '@@ -0,0 +1 @@\n+const password = "p@ss!w0rd#long";' }]);
    expect(JSON.stringify(concerns)).not.toContain('w0rd#long');
    expect(concerns[0]!.kind).toBe('secret');
  });

  it('stays fast on a very large rewrite', () => {
    const lines = (sign: string, word: string) => Array.from({ length: 3_000 }, (_, index) => `${sign}  call_${word}_${index}(value, other, third)`);
    const began = Date.now();
    run([{ path: 'src/big.py', diff: ['@@ -1 +1 @@', ...lines('-', 'old'), ...lines('+', 'new')].join('\n') }]);
    expect(Date.now() - began).toBeLessThan(15_000);
  });

  it('flags a large unexplained deletion in a TypeScript file', () => {
    const removed = Array.from({ length: 9 }, (_, index) => `-  performStep${index}();`);
    const concerns = run([{ path: 'src/worker.ts', diff: ['@@ -1,9 +1,1 @@', ...removed, '+  return;'].join('\n') }]);
    expect(concerns.some((item) => item.kind === 'removed-block')).toBe(true);
  });

  it('detects common credentials and masks their values', () => {
    const concerns = run([{ path: 'src/client.ts', diff: [
      '@@ -0,0 +1,3 @@', '+const access = "AKIA1234567890ABCDEF";', '+const password = "correct-horse-battery";', '+const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureValue123";',
    ].join('\n') }]);
    const secret = concerns.find((item) => item.kind === 'secret');
    expect(secret).toBeDefined();
    expect(secret?.lines.join('\n')).not.toContain('correct-horse-battery');
    expect(secret?.lines.join('\n')).toContain('AKIA');
  });

  it('reports unread diffs when empty or cut off', () => {
    const concerns = run([{ path: 'src/a.ts', diff: '' }, { path: 'src/b.ts', diff: 'diff --git a/b b/b\n... (diff cut at 800 characters)' }]);
    expect(concerns.filter((item) => item.kind === 'unread')).toHaveLength(2);
  });

  it('stays quiet for moved, reindented, and slightly edited content', () => {
    const concerns = run([{ path: 'src/config.ts', diff: [
      '@@ -1,4 +1,4 @@', '-  const timeout = 30,', '+const timeout = 30,', '-  const label = "Ready";', '+  const label = "Ready!";', '-  const attempts = 3;', '+  const attempts = 4;',
    ].join('\n') }]);
    expect(concerns).toEqual([]);
  });

  it('stays quiet for ordinary additions, import changes, and comments', () => {
    expect(run([{ path: 'src/page.ts', diff: [
      '@@ -1,3 +1,4 @@', '-import { oldThing } from "./old";', '+import { newThing } from "./new";', '+export const greeting = "Hello";', '-// previous note', '+// updated note',
    ].join('\n') }])).toEqual([]);
  });

  it('allows a removal only when task language identifies what to remove', () => {
    const diff = [{ path: 'src/auth.ts', diff: '@@ -1,1 +1,0 @@\n-export function oldLogin() {}' }];
    expect(run(diff, { title: 'Remove oldLogin', instructions: 'Delete oldLogin from src/auth.ts.' })).toEqual([]);
    expect(run(diff, { title: 'Add logging', instructions: 'oldLogin is the existing function.' }).some((item) => item.kind === 'removed-name')).toBe(true);
  });

  it('does not flag a requested local rename', () => {
    const concerns = run([{ path: 'src/calc.ts', diff: '@@ -1,2 +1,2 @@\n-const oldCount = 1;\n+const count = 1;' }], { title: 'Rename oldCount', instructions: 'Rename oldCount to count.' });
    expect(concerns).toEqual([]);
  });

  it('ignores placeholders and generic test-file assignments', () => {
    expect(run([{ path: 'src/config.ts', diff: '+const api_key = "example-value";' }, { path: 'test/client.test.ts', diff: '+const password = "real-looking-password";' }])).toEqual([]);
  });

  it('summarizes at most ten concerns and names each file', () => {
    const concerns = Array.from({ length: 12 }, (_, index) => ({ path: `file${index}.ts`, kind: 'secret' as const, message: 'A secret was added.', lines: [] }));
    expect(concernSummary(concerns)).toHaveLength(10);
    expect(concernSummary(concerns)[0]).toContain('file0.ts');
  });
});
