import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aftercare, editedPaths, formatterFor, runFormatter, withAftercare } from '../apps/desktop/src/main/edit-aftercare';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';
import type { DiagnosticsResult } from '../apps/desktop/src/main/type-diagnostics';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'kai-aftercare-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const clean = (): DiagnosticsResult => ({ ok: true, source: 'tsc', total: 0, diagnostics: [], truncated: false });
const failing = (file: string): DiagnosticsResult => ({
  ok: true, source: 'tsc', total: 1, truncated: false,
  diagnostics: [{ file, line: 3, column: 7, severity: 'error', code: 'TS2322', message: "Type 'string' is not assignable to type 'number'." }],
});

describe('finding the project formatter', () => {
  it('uses Prettier only when the project has it installed and configured', async () => {
    expect(formatterFor(root, 'src/a.ts')).toBeUndefined();
    await writeFile(path.join(root, '.prettierrc'), '{}');
    expect(formatterFor(root, 'src/a.ts')).toBeUndefined();
    await mkdir(path.join(root, 'node_modules', 'prettier', 'bin'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '');
    expect(formatterFor(root, 'src/a.ts')?.name).toBe('prettier');
    expect(formatterFor(root, 'image.png')).toBeUndefined();
  });

  it('knows gofmt, ruff and rustfmt by their project files', async () => {
    await writeFile(path.join(root, 'go.mod'), 'module x');
    await writeFile(path.join(root, 'pyproject.toml'), '[tool.ruff]\nline-length = 100\n');
    await writeFile(path.join(root, 'Cargo.toml'), '[package]');
    expect(formatterFor(root, 'main.go')?.name).toBe('gofmt');
    expect(formatterFor(root, 'app.py')?.name).toBe('ruff format');
    expect(formatterFor(root, 'lib.rs')?.name).toBe('rustfmt');
  });

  it('treats a missing tool or a hang as not formatted, never as a failed edit', async () => {
    expect(await runFormatter(root, { name: 'none', command: 'kai-no-such-formatter', args: [] })).toBe(false);
    const hang = { name: 'hang', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'], env: { ELECTRON_RUN_AS_NODE: '1' } };
    expect(await runFormatter(root, hang, 200)).toBe(false);
  });

  it('runs the formatter on the edited file', async () => {
    const script = path.join(root, 'fmt.js');
    await writeFile(script, "require('fs').writeFileSync(process.argv[2], 'formatted\\n')");
    await writeFile(path.join(root, 'a.txt'), 'messy');
    expect(await runFormatter(root, { name: 'fmt', command: process.execPath, args: [script, path.join(root, 'a.txt')], env: { ELECTRON_RUN_AS_NODE: '1' } })).toBe(true);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('formatted\n');
  });
});

describe('checking after an edit', () => {
  it('names the files an edit changed', () => {
    expect(editedPaths('replace_in_file', { path: 'src/a.ts' })).toEqual(['src/a.ts']);
    expect(editedPaths('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** Delete File: old.ts\n*** End Patch' })).toEqual(['src/a.ts']);
    expect(editedPaths('move_file', { from: 'a', to: 'b' })).toEqual([]);
    expect(editedPaths('read_file', { path: 'a' })).toEqual([]);
  });

  it('reports errors in the edited file with the edit, and says so when it is clean', async () => {
    const bad = await aftercare(root, ['src/a.ts'], { format: false, check: true, runCheck: async () => failing('src/a.ts') });
    expect(bad.errors).toHaveLength(1);
    const output = withAftercare({ ok: true, path: 'src/a.ts' }, bad) as Record<string, unknown>;
    expect(output.errorsAfterEdit).toEqual(["src/a.ts:3:7 Type 'string' is not assignable to type 'number'."]);
    expect(output.fixNow).toContain('Fix them now');
    const good = await aftercare(root, ['src/a.ts'], { format: false, check: true, runCheck: async () => clean() });
    expect(withAftercare({ path: 'src/a.ts' }, good)).toMatchObject({ checkedAfterEdit: 'No errors in the edited files.' });
  });

  it('skips a check that takes too long, and says it will not be tried again', async () => {
    const slow = async (_root: string, options: { signal?: AbortSignal } = {}) => new Promise<DiagnosticsResult>((resolve) => {
      options.signal?.addEventListener('abort', () => resolve(clean()));
    });
    const care = await aftercare(root, ['src/a.ts'], { format: false, check: true, runCheck: slow, checkTimeoutMs: 50 });
    expect(care).toMatchObject({ tooSlow: true, checked: false, errors: [] });
    expect(care.note).toContain('skipped for the rest of this run');
    let asked = 0;
    await aftercare(root, ['src/a.ts'], { format: false, check: true, checkTooSlow: true, runCheck: async () => { asked += 1; return clean(); } });
    expect(asked).toBe(0);
  });

  it('adds nothing when the project has no checker', async () => {
    const none = await aftercare(root, ['src/a.ts'], { format: false, check: true });
    expect(none).toMatchObject({ checked: false, errors: [] });
    expect(withAftercare({ path: 'src/a.ts' }, none)).toEqual({ path: 'src/a.ts' });
  });

  it('is off in the tool runtime until a run turns it on', async () => {
    await writeFile(path.join(root, 'a.txt'), 'one\n');
    const runtime = new DesktopProjectToolRuntime(root);
    const result = await runtime.execute('replace_in_file', { path: 'a.txt', old_text: 'one', new_text: 'two' });
    expect(result.ok).toBe(true);
    expect(result.output).not.toHaveProperty('checkedAfterEdit');
  });
});
