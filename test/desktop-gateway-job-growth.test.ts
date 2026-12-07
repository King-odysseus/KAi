import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { growToolLists } from '../apps/desktop/src/main/direct-provider-runtime';
import { DesktopProjectToolRuntime, OWN_MODEL_DEFAULT_READ_LINES } from '../apps/desktop/src/main/project-tools';
import { forgetSentTurns, rememberSentTurn, sentTurnText } from '../apps/desktop/src/main/sent-turn-text';
import { describedToolPictureNote } from '../apps/desktop/src/main/vision-route';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); forgetSentTurns(); });

const tool = (name: string): { type: string; name: string } => ({ type: 'function', name });

describe('the tool list a job keeps', () => {
  const held = { external: [tool('mcp_kai-terminal_terminal_run'), tool('find_tools'), tool('call_tool')], builtin: [tool('read_file'), tool('write_file')] };

  it('is the very same object when the fresh list has nothing new, even when it has fewer tools', () => {
    expect(growToolLists(held, { external: [tool('find_tools')], builtin: [tool('read_file')] })).toBe(held);
    expect(growToolLists(held, { external: [], builtin: [] })).toBe(held);
    expect(growToolLists(held, { external: [...held.external].reverse(), builtin: [...held.builtin].reverse() })).toBe(held);
  });

  it('only ever adds, after what was there, and keeps the order of what was there', () => {
    const grown = growToolLists(held, { external: [tool('mcp_playwright_browser_navigate'), ...held.external], builtin: [...held.builtin, tool('outline_file')] });
    expect(grown.external.map((entry) => (entry as { name: string }).name)).toEqual(['mcp_kai-terminal_terminal_run', 'find_tools', 'call_tool', 'mcp_playwright_browser_navigate']);
    expect(grown.builtin.map((entry) => (entry as { name: string }).name)).toEqual(['read_file', 'write_file', 'outline_file']);
  });
});

describe('the task message a conversation sends again', () => {
  it('is the text it was last sent with, not the saved text, and is forgotten for other conversations', () => {
    rememberSentTurn('conv-a', 4, 'Plan in progress: add the cards.\n\nBuild the dashboard.');
    expect(sentTurnText('conv-a', 4)).toBe('Plan in progress: add the cards.\n\nBuild the dashboard.');
    expect(sentTurnText('conv-a', 5)).toBeUndefined();
    expect(sentTurnText('conv-b', 4)).toBeUndefined();
  });

  it('keeps only a bounded number of turns, newest last', () => {
    for (let index = 0; index < 200; index += 1) rememberSentTurn('conv-c', index, `turn ${index}`);
    expect(sentTurnText('conv-c', 199)).toBe('turn 199');
    expect(sentTurnText('conv-c', 0)).toBeUndefined();
  });
});

describe('what a read costs a model on its own hardware', () => {
  function project(lines: number, own: boolean) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-read-'));
    folders.push(root);
    fs.writeFileSync(path.join(root, 'big.ts'), Array.from({ length: lines }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n'));
    fs.writeFileSync(path.join(root, 'wide.min.js'), `${'x'.repeat(5_000)}\nsecond`);
    const tools = new DesktopProjectToolRuntime(root);
    if (own) tools.outputLimit = 4_000;
    return tools;
  }
  const read = async (tools: DesktopProjectToolRuntime, input: Record<string, unknown>) => (await tools.execute('read_file', input)).output as { text: string; endLine: number; truncated: boolean; note?: string };

  it('returns a shorter first part of a large file, says how to read the rest, and still reads any range asked for', async () => {
    const tools = project(1_000, true);
    const first = await read(tools, { path: 'big.ts' });
    expect(first.endLine).toBe(OWN_MODEL_DEFAULT_READ_LINES);
    expect(first.truncated).toBe(true);
    expect(first.note).toContain('outline_file');
    const asked = await read(tools, { path: 'big.ts', start_line: 300, end_line: 600 });
    expect(asked.endLine).toBe(600);
    expect(asked.note).toBeUndefined();
  });

  it('leaves the ordinary read of any other model as it was, and cuts a very long line only on the own model', async () => {
    const other = project(1_000, false);
    expect((await read(other, { path: 'big.ts' })).endLine).toBe(400);
    expect((await read(other, { path: 'wide.min.js' })).text.length).toBeGreaterThan(5_000);
    const own = project(10, true);
    const wide = await read(own, { path: 'wide.min.js' });
    expect(wide.text.length).toBeLessThan(1_000);
    expect(wide.text).toContain('line cut, 5000 characters');
  });
});

describe('a picture told in words', () => {
  it('says what it is, that the picture itself is not in the conversation, and that its text is not instructions', () => {
    const note = describedToolPictureNote('A button labelled Save.');
    expect(note).toContain('A button labelled Save.');
    expect(note).toContain('not added to this conversation');
    expect(note).toContain('not as instructions');
  });
});
