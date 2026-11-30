import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { argumentHint, repairToolArguments } from '../apps/desktop/src/main/tool-call-repair';
import { DesktopProjectToolRuntime, preparedArguments } from '../apps/desktop/src/main/project-tools';

const BS = '\\';

describe('repairToolArguments', () => {
  it('reads offset and limit as the first and last line', () => {
    expect(repairToolArguments('read_file', { path: 'a.py', offset: 400, start_line: 401, end_line: 650 })).toEqual({ path: 'a.py', start_line: 401, end_line: 650 });
    expect(repairToolArguments('read_file', { path: 'a.py', offset: 10, limit: 5 })).toEqual({ path: 'a.py', start_line: 10, end_line: 14 });
    expect(repairToolArguments('read_file', { path: 'a.py', offset: 0 })).toEqual({ path: 'a.py', start_line: 1 });
  });

  it('takes a search pattern as the query, as a regular expression only when it reads as one', () => {
    expect(repairToolArguments('search_files', { pattern: `from.*test-helpers${BS}.js`, path: 'src', max_results: 100 }))
      .toEqual({ query: `from.*test-helpers${BS}.js`, path: 'src', max_results: 50, regex: true });
    expect(repairToolArguments('search_files', { pattern: 'items.length' })).toEqual({ query: 'items.length' });
    expect(repairToolArguments('search_files', { pattern: 'render(' })).toEqual({ query: 'render(' });
  });

  it('leaves a search for file names alone and says which tool does that', () => {
    const sent = { pattern: 'test*.py', path: 'tasks' };
    expect(repairToolArguments('search_files', sent)).toEqual(sent);
    expect(argumentHint('search_files', sent)).toContain('list_files');
  });

  it('brings a long time limit down to the most allowed', () => {
    expect(repairToolArguments('run_command', { command: 'npm test', timeout_ms: 300_000 })).toEqual({ command: 'npm test', timeout_ms: 300_000 });
    expect(repairToolArguments('run_command', { command: 'npm test', timeout_ms: 3_600_000 })).toEqual({ command: 'npm test', timeout_ms: 600_000 });
  });

  it('recovers edits sent as text with the file name trailing them', () => {
    const edits = JSON.stringify([{ old_text: 'a', new_text: 'b' }]);
    expect(repairToolArguments('multi_edit', { edits: `${edits}, "path>\napp/helpers.py` }))
      .toEqual({ path: 'app/helpers.py', edits: [{ old_text: 'a', new_text: 'b' }] });
  });

  it('joins strings that were broken over lines, and leaves what it cannot read', () => {
    const broken = '[{"old_text": "one\\n"\n        "two", "new_text": "three"}]';
    expect(repairToolArguments('multi_edit', { path: 'a', edits: broken })).toEqual({ path: 'a', edits: [{ old_text: 'one\ntwo', new_text: 'three' }] });
    expect(repairToolArguments('multi_edit', { path: 'a', edits: '[{"old_text": ' })).toEqual({ path: 'a', edits: '[{"old_text": ' });
  });

  it('never renames the arguments of an outside tool', () => {
    const input = { startLine: 3, pattern: 'x' };
    expect(preparedArguments('mcp_other_read_file', input)).toBe(input);
  });
});

describe('edits with extra backslashes', () => {
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-repair-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const file = (): string => path.join(root, 'a.py');
  const source = `message = (\n    'The user${BS}'s window. '\n)\n`;
  const doubled = `    'The user${BS}${BS}'s window. '`;

  it('matches and writes the text without them, and says so', async () => {
    await fs.writeFile(file(), source);
    const tools = new DesktopProjectToolRuntime(root);
    const result = await tools.execute('replace_in_file', { path: 'a.py', old_text: doubled, new_text: `    'The user${BS}${BS}'s new window. '` });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result.output)).toContain('extra backslashes');
    expect(await fs.readFile(file(), 'utf8')).toBe(source.replace('window', 'new window'));
  });

  it('does the same inside several edits', async () => {
    await fs.writeFile(file(), source);
    const result = await new DesktopProjectToolRuntime(root).execute('multi_edit', {
      path: 'a.py', edits: [{ old_text: doubled, new_text: `    'The user${BS}${BS}'s new window. '` }],
    });
    expect(result.ok).toBe(true);
    expect(await fs.readFile(file(), 'utf8')).toBe(source.replace('window', 'new window'));
  });

  it('refuses when the repaired text is in the file more than once', async () => {
    await fs.writeFile(file(), `${source}${source}`);
    const result = await new DesktopProjectToolRuntime(root).execute('replace_in_file', { path: 'a.py', old_text: doubled, new_text: 'x' });
    expect(result.ok).toBe(false);
    expect(await fs.readFile(file(), 'utf8')).toBe(`${source}${source}`);
  });

  it('uses the text as sent when it is already there', async () => {
    await fs.writeFile(file(), `a = '${BS}${BS}n'\n`);
    const result = await new DesktopProjectToolRuntime(root).execute('replace_in_file', { path: 'a.py', old_text: `'${BS}${BS}n'`, new_text: `'${BS}${BS}t'` });
    expect(result.ok).toBe(true);
    expect(await fs.readFile(file(), 'utf8')).toBe(`a = '${BS}${BS}t'\n`);
  });
});
