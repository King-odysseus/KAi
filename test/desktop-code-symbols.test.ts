import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findDefinitions, findUsages } from '../apps/desktop/src/main/code-symbols';

describe('code symbols', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kai-symbols-'));
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'test'), { recursive: true });
    await writeFile(path.join(root, 'src', 'defs.ts'), [
      'export const runTask = () => 1;',
      'export class Runner { execute() { return runTask(); } }',
      'export function useRun() { return runTask; }',
      'const alias = runTask;',
    ].join('\n'));
    await writeFile(path.join(root, 'src', 'import.ts'), "import { runTask } from './defs';\nrunTask();\n");
    await writeFile(path.join(root, 'test', 'run.test.ts'), 'runTask();\n');
    await writeFile(path.join(root, 'src', 'huge.ts'), `export const absent = 1;\n${'// filler\n'.repeat(500_000)}`);
    await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'dep', 'ignored.ts'), 'export const runTask = 1;');
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

  it('finds declaration forms before test files and finds whole-word uses including imports', async () => {
    const defs = await findDefinitions(root, 'runTask');
    expect(defs.matches.map((match) => [match.path, match.kind])).toEqual([['src/defs.ts', 'definition']]);
    const uses = await findUsages(root, 'runTask');
    expect(uses.matches.some((match) => match.path === 'src/import.ts' && match.text.startsWith('import'))).toBe(true);
    expect(uses.matches.some((match) => match.path === 'test/run.test.ts')).toBe(true);
    expect(uses.matches.every((match) => match.kind === 'use')).toBe(true);
    expect(uses.notice).toContain('src/huge.ts');
  });

  it('reports empty results, rejects non-identifiers and refuses paths outside the project', async () => {
    const missing = await findDefinitions(root, 'missingName');
    expect(missing.matches).toEqual([]);
    expect(missing.notice).toContain('searched');
    expect((await findUsages(root, 'not-a-name')).notice).toContain('valid identifier');
    expect((await findDefinitions(root, 'runTask', { path: '../outside.ts' })).notice).toContain('outside');
  });

  it('knows a call or an import from a definition', async () => {
    await writeFile(path.join(root, 'src', 'calls.ts'), [
      "import type { Shape } from './shape';",
      'if (check(value)) {',
      '  check(value).then(function () {',
      '  });',
      'export class Gate {',
      '  async check(value = String(1)): Promise<void> {',
      '  }',
      '}',
    ].join('\n'));
    expect((await findDefinitions(root, 'check', { path: 'src/calls.ts' })).matches.map((match) => match.line)).toEqual([6]);
    expect((await findDefinitions(root, 'Shape', { path: 'src/calls.ts' })).matches).toEqual([]);
  });

  it('honors result limits and cancellation', async () => {
    const limited = await findUsages(root, 'runTask', { limit: 1 });
    expect(limited.matches).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    const controller = new AbortController();
    controller.abort();
    const cancelled = await findUsages(root, 'runTask', { signal: controller.signal });
    expect(cancelled.truncated).toBe(true);
    expect(cancelled.notice).toContain('cancelled');
  });
});
