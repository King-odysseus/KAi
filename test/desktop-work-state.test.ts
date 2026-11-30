import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workState } from '../apps/desktop/src/main/work-state';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let root: string;
const git = (...args: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' }); };
const write = (file: string, text: string): Promise<void> => writeFile(path.join(root, file), text);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kai-work-state-'));
  git('init');
  await write('a.txt', 'one');
  git('add', '-A');
  git('commit', '-m', 'start');
});

afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

describe('what a run has done to the files', () => {
  it('is unchanged by committing what was already there, or by KAI\'s own notes', async () => {
    await write('a.txt', 'two');
    await write('new.txt', 'new');
    const before = (await workState(root))!;
    await mkdir(path.join(root, '.kai'));
    await write('.kai/plan.json', '{}');
    expect((await workState(root, before.base))!.files).toBe(before.files);
    git('add', 'a.txt', 'new.txt');
    git('commit', '-m', 'save');
    expect((await workState(root, before.base))!.files).toBe(before.files);
  });

  it('changes with an edit, a new file and a deletion', async () => {
    const before = (await workState(root))!;
    await write('a.txt', 'edited');
    const edited = (await workState(root, before.base))!.files;
    expect(edited).not.toBe(before.files);
    await write('b.txt', 'new');
    const added = (await workState(root, before.base))!.files;
    expect(added).not.toBe(edited);
    await rm(path.join(root, 'a.txt'));
    expect((await workState(root, before.base))!.files).not.toBe(added);
  });

  it('cannot be told outside a Git project', async () => {
    const plain = await mkdtemp(path.join(tmpdir(), 'kai-no-git-'));
    expect(await workState(plain)).toBeNull();
    await rm(plain, { recursive: true, force: true });
  });
});
