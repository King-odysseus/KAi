import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectProjectStart, startProject } from '../apps/desktop/src/main/project-start';

const exec = promisify(execFile);
const roots: string[] = [];
async function folder(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-project-start-'));
  roots.push(root);
  return root;
}
async function git(root: string, ...args: string[]): Promise<void> {
  await exec('git', args, { cwd: root, windowsHide: true });
}
async function setGitIdentity(root: string): Promise<void> {
  await git(root, 'config', 'user.name', 'Test Person');
  await git(root, 'config', 'user.email', 'test@example.test');
  await git(root, 'config', 'commit.gpgsign', 'false');
}
// A name for the commits, so the test does not depend on how this machine's Git is set up.
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test Person', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test Person', GIT_COMMITTER_EMAIL: 'test@example.test' });
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });

// Real Git commands, which outrun the 5 s default when the whole suite is running.
describe('starting a project', { timeout: 30_000 }, () => {
  it('inspects a plain folder without changing it and respects ignore and private-file rules', async () => {
    const root = await folder();
    await fs.writeFile(path.join(root, '.gitignore'), 'cache/\n');
    await fs.writeFile(path.join(root, 'app.ts'), 'export {};');
    await fs.mkdir(path.join(root, 'cache'));
    await fs.writeFile(path.join(root, 'cache', 'data.json'), '{}');
    await fs.writeFile(path.join(root, '.env'), 'secret');
    const found = await inspectProjectStart(root);
    expect(found.state).toBe('no-git');
    expect(found.willCommit).toContain('app.ts');
    expect(found.willCommit).not.toContain('cache/data.json');
    expect(found.leftOut).toContain('.env');
    expect(await fs.access(path.join(root, '.git')).then(() => true, () => false)).toBe(false);
  });

  it('starts an empty folder on main and makes a first commit', async () => {
    const root = await folder();
    const started = await startProject(root);
    expect('hash' in started).toBe(true);
    if (!('hash' in started)) return;
    expect(started.committed).toEqual(['README.md', '.gitignore']);
    expect((await exec('git', ['branch', '--show-current'], { cwd: root })).stdout.trim()).toBe('main');
    expect((await exec('git', ['log', '-1', '--format=%s'], { cwd: root })).stdout.trim()).toBe('Start the project');
    expect((await inspectProjectStart(root)).state).toBe('ready');
  });

  it('adds only the inspected files and leaves an existing commit alone', async () => {
    const root = await folder();
    await git(root, 'init', '--initial-branch=main');
    await setGitIdentity(root);
    await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    await fs.writeFile(path.join(root, 'keep.txt'), 'keep');
    await fs.writeFile(path.join(root, 'ignored.txt'), 'ignore');
    await fs.writeFile(path.join(root, '.env'), 'secret');
    const found = await inspectProjectStart(root);
    expect(found.state).toBe('no-commit');
    expect(found.willCommit).toContain('keep.txt');
    expect(found.willCommit).not.toContain('ignored.txt');
    expect(found.leftOut).toContain('.env');
    const started = await startProject(root);
    expect('hash' in started).toBe(true);
    if ('hash' in started) {
      expect(started.committed).toEqual(expect.arrayContaining(['keep.txt', '.gitignore']));
      expect(started.committed).not.toContain('.env');
      expect(started.committed).not.toContain('ignored.txt');
    }
    expect((await exec('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: root })).stdout).not.toContain('.env');
  });

  it('does nothing when the repository already has a commit', async () => {
    const root = await folder();
    await git(root, 'init', '--initial-branch=main');
    await setGitIdentity(root);
    await fs.writeFile(path.join(root, 'start.txt'), 'start');
    await git(root, 'add', 'start.txt');
    await git(root, 'commit', '-m', 'Existing');
    const before = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
    expect(await startProject(root)).toEqual({ note: 'This project already has a commit.' });
    expect((await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()).toBe(before);
  });

  it('commits every file of a large folder, and refuses a key file that is already staged', async () => {
    const root = await folder();
    await fs.mkdir(path.join(root, 'src', 'build'), { recursive: true });
    await Promise.all(Array.from({ length: 620 }, (_, index) => fs.writeFile(path.join(root, 'src', `file${index}.ts`), 'export {};')));
    await fs.writeFile(path.join(root, 'src', 'build', 'kept.ts'), 'export {};');
    const found = await inspectProjectStart(root);
    expect(found.moreFiles).toBe(121);
    const started = await startProject(root);
    expect('hash' in started && started.committed.length).toBe(622);
    expect((await exec('git', ['ls-files'], { cwd: root })).stdout).toContain('src/build/kept.ts');

    const other = await folder();
    await git(other, 'init', '--initial-branch=main');
    await fs.writeFile(path.join(other, '.env'), 'secret');
    await git(other, 'add', '-f', '.env');
    expect(await startProject(other)).toEqual({ note: expect.stringContaining('already staged') });
  }, 60_000);
});
