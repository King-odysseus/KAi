import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });
function project(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-feedback-'));
  folders.push(root);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  const tools = new DesktopProjectToolRuntime(root);
  tools.outputLimit = 4000;
  return { root, tools };
}
const notice = (result: { output: unknown }): string => String((result.output as { kaiNotice?: string }).kaiNotice ?? '');
const failure = (result: { output: unknown }): string => String((result.output as { error?: string }).error ?? '');

describe('local model edit feedback', () => {
  it('shows a short closest region with exact numbered lines on failed replacements', async () => {
    const { tools } = project({ 'a.txt': 'first\nconst value = 2;\nlast\n' });
    const result = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'const value = 1;', new_text: 'x' });
    expect(result.ok).toBe(false);
    expect(failure(result)).toContain('Closest lines 2-2:\n2: const value = 2;');
  });

  it('keeps CRLF edits and reports syntax damage after a successful edit', async () => {
    const { root, tools } = project({ 'a.ts': 'const value = 1;\r\n' });
    const result = await tools.execute('replace_in_file', { path: 'a.ts', old_text: '1;', new_text: ';' });
    expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf8')).toBe('const value = ;\r\n');
    expect(notice(result)).toMatch(/line \d+: .*(expected|unexpected)/i);
  });

  it('accepts valid TSX and JSON with comments', async () => {
    const { tools } = project({ 'view.tsx': 'export const View = () => <div />;\n', 'tsconfig.json': '{\n// comment\n"compilerOptions": {}\n}\n' });
    const tsx = await tools.execute('write_file', { path: 'view.tsx', content: 'export const View = () => <span />;\n' });
    const json = await tools.execute('write_file', { path: 'tsconfig.json', content: '{\n// retained\n"compilerOptions": {"strict": true}\n}\n' });
    expect(notice(tsx)).toBe('');
    expect(notice(json)).toBe('');
  });

  it('does not warn for a file already broken before the edit', async () => {
    const { tools } = project({ 'broken.js': 'const = ;\n' });
    const result = await tools.execute('replace_in_file', { path: 'broken.js', old_text: 'const', new_text: 'let' });
    expect(notice(result)).toBe('');
  });

  it('finds the right lines in a very large file without stalling', async () => {
    const lines = Array.from({ length: 12_000 }, (_, index) => `export const value${index} = compute(${index}, 'padding text to widen the line');`);
    lines[9_000] = 'export function totalPrice(items) {';
    lines[9_001] = '  return items.reduce((sum, item) => sum + item.price, 0);';
    const { tools } = project({ 'big.js': lines.join('\n') });
    const started = Date.now();
    const result = await tools.execute('replace_in_file', { path: 'big.js', old_text: 'export function totalPrice(list) {\n  return list.reduce((sum, item) => sum + item.price, 0);', new_text: 'x' });
    expect(failure(result)).toContain('Closest lines 9001-9002:');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('says when nothing is close, and where each repeat is', async () => {
    const { tools } = project({ 'a.js': 'let a = 1;\nlet a = 1;\n' });
    const missing = await tools.execute('replace_in_file', { path: 'a.js', old_text: '<section aria-label="Totals">', new_text: 'x' });
    expect(failure(missing)).toContain('read the file again');
    const twice = await tools.execute('replace_in_file', { path: 'a.js', old_text: 'let a = 1;', new_text: 'x' });
    expect(failure(twice)).toContain('lines 1, 2');
  });

  it('matches spacing differences, preserves replace_all, and refuses an identical resend', async () => {
    const { root, tools } = project({ 'a.txt': 'value = 1;   \nvalue = 1;   \n' });
    const spaced = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'value = 1;\n', new_text: 'value = 2;\n' });
    expect(spaced.ok).toBe(false); // Two equivalent locations are ambiguous.
    const all = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'value = 1;', new_text: 'value = 2;', replace_all: true });
    expect(all.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('value = 2;   \nvalue = 2;   \n');

    await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'missing line', new_text: 'x' });
    const repeated = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'missing line', new_text: 'y' });
    expect(failure(repeated)).toContain('You already sent exactly this text');
    const changedText = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'other missing line', new_text: 'x' });
    expect(failure(changedText)).not.toContain('You already sent exactly this text');
  });

  it('keeps real trailing spaces outside a spacing-adjusted replacement', async () => {
    const { root, tools } = project({ 'a.txt': 'value = 1;   \n' });
    const result = await tools.execute('replace_in_file', { path: 'a.txt', old_text: 'value = 1;\n', new_text: 'value = 2;' });
    expect(result.ok).toBe(true);
    expect(notice(result)).toContain('Matched old_text ignoring spacing differences');
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('value = 2;   \n');
  });

  it('gives the closest-lines hint to a model that is not on the person’s own hardware too', async () => {
    const { tools } = project({ 'a.js': 'const value = 2;\n' });
    tools.outputLimit = undefined;
    const missed = await tools.execute('replace_in_file', { path: 'a.js', old_text: 'const value = 1;', new_text: 'x' });
    expect(failure(missed)).toContain('The exact old_text was not found in a.js.');
    expect(failure(missed)).toContain('Closest lines 1-1:\n1: const value = 2;');
    expect(notice(await tools.execute('write_file', { path: 'a.js', content: 'const = ;\n' }))).toBe('');
  });

  it('does not syntax check non-code files and warns after repeated large rewrites', async () => {
    const big = `// ${'x'.repeat(5_000)}\n`;
    const { tools } = project({ 'large.ts': big });
    // Each write changes a little: writing the same content again is refused as an edit that changes nothing.
    expect(notice(await tools.execute('write_file', { path: 'large.ts', content: `${big}// one` }))).toBe('');
    expect(notice(await tools.execute('write_file', { path: 'large.ts', content: `${big}// two` }))).toContain('replace_in_file or multi_edit');
    const text = await tools.execute('write_file', { path: 'note.txt', content: 'not syntax {{{' });
    expect(notice(text)).toBe('');
  });
});
