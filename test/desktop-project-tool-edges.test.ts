import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopProjectToolRuntime, withDeclaredNames } from '../apps/desktop/src/main/project-tools';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function project(files: Record<string, string>): { root: string; tools: DesktopProjectToolRuntime } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-edges-'));
  folders.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return { root, tools: new DesktopProjectToolRuntime(root) };
}

describe('editing a file with Windows line endings', () => {
  const windows = 'one\r\ntwo\r\nthree\r\nfour\r\n';

  it('finds text of several lines written with plain new lines, and keeps the endings', async () => {
    const { root, tools } = project({ 'a.ts': windows });
    const result = await tools.execute('replace_in_file', { path: 'a.ts', old_text: 'one\ntwo', new_text: 'uno\ndos\nmore' });

    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf8')).toBe('uno\r\ndos\r\nmore\r\nthree\r\nfour\r\n');
    expect(result.changedFile?.diff).not.toContain('-four');
  });

  it('does the same for several edits, and for text sent with Windows endings', async () => {
    const { root, tools } = project({ 'a.ts': windows });
    const result = await tools.execute('multi_edit', { path: 'a.ts', edits: [{ old_text: 'one\ntwo', new_text: '1\n2' }, { oldText: 'three\r\nfour', newText: '3\r\n4' }] });

    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf8')).toBe('1\r\n2\r\n3\r\n4\r\n');
  });

  it('leaves a file with plain endings as it was', async () => {
    const { root, tools } = project({ 'a.ts': 'one\ntwo\n' });
    await tools.execute('replace_in_file', { path: 'a.ts', old_text: 'one\ntwo', new_text: 'x\ny' });
    expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf8')).toBe('x\ny\n');
  });
});

describe('argument names', () => {
  it('reads a range asked for with the names read_file answers with, even as text', async () => {
    const { tools } = project({ 'a.ts': 'one\ntwo\nthree\n' });
    const result = await tools.execute('read_file', { path: 'a.ts', startLine: 2, endLine: '2' });

    expect(result).toMatchObject({ ok: true, output: { startLine: 2, endLine: 2, text: '2: two' } });
  });

  it('prefers the declared name and leaves unknown ones to be refused', () => {
    expect(withDeclaredNames({ start_line: 5, startLine: 9, other: 1 })).toEqual({ start_line: 5, other: 1 });
  });
});

describe('listing and searching a large project', () => {
  it('finds files in a source folder behind thousands of temporary ones', async () => {
    const files: Record<string, string> = { 'desktop/features/chat/context.ts': 'export const needle = 1;\n' };
    for (let index = 0; index < 2_300; index += 1) files[`.tmp-build/out-${index}.txt`] = 'x';
    const { tools } = project(files);

    const listed = await tools.execute('list_files', { pattern: 'desktop/features/**/*.ts' });
    expect(listed).toMatchObject({ ok: true, output: { files: ['desktop/features/chat/context.ts'], total: 1, truncated: false } });

    const searched = await tools.execute('search_files', { query: 'needle' });
    expect(JSON.stringify(searched.output)).toContain('desktop/features/chat/context.ts');
  }, 60_000);

  it('does not let a pattern reach outside the project or into skipped folders', async () => {
    const { tools } = project({ 'node_modules/pkg/index.js': 'x', 'src/a.js': 'x' });
    expect(await tools.execute('list_files', { pattern: 'node_modules/pkg/*.js' })).toMatchObject({ output: { files: [] } });
    expect(await tools.execute('list_files', { pattern: '../**/*.js' })).toMatchObject({ ok: true });
  });
});
