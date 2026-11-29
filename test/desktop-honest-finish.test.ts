import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });

async function project(files: Record<string, string>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-honest-'));
  directories.push(root);
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  const runtime = new DesktopProjectToolRuntime(root);
  runtime.conversationId = 'conv_1';
  return runtime;
}
const plan = (...states: Array<[string, 'pending' | 'active' | 'done']>) => ({ items: states.map(([text, state]) => ({ text, state })) });

describe('a to-do list that tells the truth', () => {
  it('refuses once to tick a change that was never made, and allows it after one', async () => {
    const runtime = await project({ 'a.txt': 'one\n' });
    expect((await runtime.execute('update_plan', plan(['Add the date', 'active'], ['Look at the tests', 'pending']))).ok).toBe(true);
    const refused = await runtime.execute('update_plan', plan(['Add the date', 'done'], ['Look at the tests', 'pending']));
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.output)).toContain('nothing has been changed');
    // A step that only looks at something needs no change.
    expect((await runtime.execute('update_plan', plan(['Add the date', 'active'], ['Look at the tests', 'done']))).ok).toBe(true);
    expect((await runtime.execute('replace_in_file', { path: 'a.txt', old_text: 'one', new_text: 'two' })).ok).toBe(true);
    expect((await runtime.execute('update_plan', plan(['Add the date', 'done'], ['Look at the tests', 'done']))).ok).toBe(true);
  });
});

describe('checking before saying done', () => {
  it('asks once, only when files changed and the project has a check', async () => {
    const runtime = await project({ 'a.txt': 'one\n', 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
    expect(await runtime.checkReminder()).toBeNull();
    await runtime.execute('replace_in_file', { path: 'a.txt', old_text: 'one', new_text: 'two' });
    expect(await runtime.checkReminder()).toContain('have not checked them');
    expect(await runtime.checkReminder()).toBeNull();
  });

  it('says nothing after a command has run, or where there is nothing to run', async () => {
    const checked = await project({ 'a.txt': 'one\n', 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
    await checked.execute('replace_in_file', { path: 'a.txt', old_text: 'one', new_text: 'two' });
    await checked.execute('run_command', { command: 'node -e "process.exit(0)"' });
    expect(await checked.checkReminder()).toBeNull();

    const plain = await project({ 'a.txt': 'one\n' });
    await plain.execute('replace_in_file', { path: 'a.txt', old_text: 'one', new_text: 'two' });
    expect(await plain.checkReminder()).toBeNull();
  });
});
