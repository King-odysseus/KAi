import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoleRun, TaskQueue } from '@kai/contracts';
import { BuildGuard, runsOwnCheck } from '../apps/desktop/src/main/build-guard';
import { commitBuildFiles, uncommittedFiles } from '../apps/desktop/src/main/build-safety';
import { DesktopTaskQueue, type TaskQueuePorts } from '../apps/desktop/src/main/task-queue';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });
async function folder(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-commit-'));
  directories.push(directory);
  return directory;
}

describe('committing a build’s work', () => {
  const git = (root: string, ...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  async function repository(): Promise<string> {
    const root = await folder();
    git(root, 'init', '--quiet', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'commit.gpgsign', 'false');
    await writeFile(path.join(root, 'a.txt'), 'one\n');
    await writeFile(path.join(root, 'mine.txt'), 'one\n');
    git(root, 'add', '-A');
    git(root, 'commit', '--quiet', '-m', 'start');
    git(root, 'switch', '--quiet', '-c', 'kai/build-x');
    return root;
  }

  it('commits the named files and leaves everything else as it was', async () => {
    const root = await repository();
    await writeFile(path.join(root, 'a.txt'), 'two\n');
    await writeFile(path.join(root, 'new.txt'), 'new\n');
    await writeFile(path.join(root, 'mine.txt'), 'my own edit\n');
    git(root, 'add', 'mine.txt');
    await mkdir(path.join(root, '.kai'));
    await writeFile(path.join(root, '.kai', 'plan.json'), '{}');
    expect((await uncommittedFiles(root)).sort()).toEqual(['a.txt', 'mine.txt', 'new.txt']);

    const result = await commitBuildFiles(root, 'kai/build-x', ['a.txt', 'new.txt', '.kai/plan.json'], 'Add the thing');
    expect(result).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{4,}$/) });
    expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean)).toEqual(['Add the thing', 'a.txt', 'new.txt']);
    expect(await uncommittedFiles(root)).toEqual(['mine.txt']);
    expect(await commitBuildFiles(root, 'kai/build-x', ['a.txt'], 'Again')).toEqual({ note: expect.stringContaining('nothing to commit') });
  }, 60_000);

  it('commits only on the build’s own branch, never a key file, and says what a hook refused', async () => {
    const root = await repository();
    await writeFile(path.join(root, 'a.txt'), 'two\n');
    await writeFile(path.join(root, '.env'), 'KEY=1\n');
    expect(await commitBuildFiles(root, 'main', ['a.txt'], 'x')).toEqual({ note: expect.stringContaining('own branch') });
    expect(await commitBuildFiles(root, 'kai/build-other', ['a.txt'], 'x')).toEqual({ note: expect.stringContaining('not on kai/build-other') });
    expect(await commitBuildFiles(root, 'kai/build-x', ['a.txt', '.env'], 'x')).toEqual({ note: expect.stringContaining('may hold keys') });

    const hook = path.join(root, '.git', 'hooks', 'commit-msg');
    await writeFile(hook, '#!/bin/sh\necho "the message needs a ticket" >&2\nexit 1\n');
    await chmod(hook, 0o755);
    expect(await commitBuildFiles(root, 'kai/build-x', ['a.txt'], 'x')).toEqual({ note: expect.stringContaining('needs a ticket') });
    expect(git(root, 'log', '--format=%s').trim()).toBe('start');
  }, 60_000);
});

const worker: RoleRun = { agent: 'claude', execution: 'cli', route: 'direct', model: 'small' };
const cloud: RoleRun = { agent: 'codex', execution: 'cli', route: 'direct', model: 'big' };
const task = (id: string) => ({ id, title: `Task ${id}`, instructions: `Do ${id}`, allowedFiles: [`src/${id}.ts`], checkCommand: 'npm test', state: 'pending' as const, reason: null, conversationId: null });
const queue = (settings: Partial<TaskQueue['settings']> = {}, tasks = [task('t1')]): TaskQueue => ({
  schemaVersion: 1, id: 'q1', projectId: 'p1', sourceConversationId: 's1', state: 'draft',
  settings: { ...worker, autonomy: 'autoEdit', ownBranch: 'x', ...settings }, tasks, currentTaskId: null, updatedAt: new Date().toISOString(),
});

async function build(initial: TaskQueue, ports: Partial<TaskQueuePorts> = {}) {
  let saved = 0;
  let started = 0;
  const auto = {
    start: vi.fn(async () => { started += 1; }), isRunning: () => false, stop: async () => null,
    status: () => ({ phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null, costUsd: 0 }),
  };
  const commit = vi.fn(async (_project: string, _branch: string, _files: string[], _message: string) => ({ hash: `abc${started}` }));
  let conversations = 0;
  const service = new DesktopTaskQueue(await folder(), {
    auto: auto as never, createConversation: async () => ({ id: `conv${++conversations}` }), pollMs: 2, settleMs: 200,
    startBranch: async () => ({ branch: 'kai/build-x', previous: 'main' }), currentBranch: async () => 'kai/build-x',
    checkpoint: async () => ({ ref: `ref${++saved}`, untracked: [], createdAt: 'now' }),
    changes: async () => [{ path: `src/t${started}.ts`, diff: '+x' }], dirty: async () => [], commit, ...ports,
  });
  await service.save(initial);
  const state = async () => (await service.read('p1', 's1'))!;
  const settle = async () => { await vi.waitFor(async () => expect((await state()).state).not.toBe('running'), { timeout: 10_000 }); return state(); };
  return { service, commit, state, settle, run: async () => { await service.approve('q1', 1); return settle(); } };
}

describe('commits during a build', () => {
  it('commits each task as it passes when asked to', async () => {
    const { run, commit } = await build(queue({ autoCommit: true }, [task('t1'), task('t2')]));
    const done = await run();
    expect(commit.mock.calls.map((call) => [call[1], call[2], call[3].split('\n')[0]])).toEqual([['kai/build-x', ['src/t1.ts'], 'Task t1'], ['kai/build-x', ['src/t2.ts'], 'Task t2']]);
    expect(done.tasks.map((item) => item.commit?.hash)).toEqual(['abc1', 'abc2']);
  });

  it('commits nothing until asked, then all the passed work as one commit', async () => {
    const { run, commit, service } = await build(queue({}, [task('t1'), task('t2')]));
    await run();
    expect(commit).not.toHaveBeenCalled();
    const after = await service.commit('q1');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0]![2]).toEqual(['src/t1.ts', 'src/t2.ts']);
    expect(after.tasks.every((item) => item.commit)).toBe(true);
    await expect(service.commit('q1')).rejects.toThrow('nothing from this build left to commit');
  });

  it('will not commit a file that already had uncommitted changes', async () => {
    const { run, commit, service } = await build(queue({ autoCommit: true }), { dirty: async () => ['src/t1.ts'] });
    const done = await run();
    expect(commit).not.toHaveBeenCalled();
    expect(done.tasks[0]).toMatchObject({ state: 'passed', commit: null, commitNote: expect.stringContaining('src/t1.ts already had uncommitted changes') });
    await expect(service.commit('q1')).rejects.toThrow('already had uncommitted changes');
  });

  it('counts what a stopped review cost, and keeps what an earlier one found', async () => {
    let reviews = 0;
    let release: () => void = () => undefined;
    const { service, state, settle } = await build(queue({ reviewer: cloud }), {
      cancel: () => release(),
      review: async () => {
        if (++reviews === 1) return { verdict: 'changes' as const, summary: 's', problems: ['src/t1.ts forgets the date.'], model: 'big', costUsd: 0.1 };
        await new Promise<void>((resolve) => { release = resolve; });
        throw Object.assign(new Error('cancelled'), { costUsd: 0.05 });
      },
    });
    // The second review is asked for after the one more try a review earns, and is stopped.
    await service.approve('q1', 1);
    await vi.waitFor(() => expect(reviews).toBe(2), { timeout: 10_000 });
    await vi.waitFor(async () => expect((await state()).tasks[0]!.busyWith?.kind).toBe('review'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await service.stop('q1');
    expect((await state()).helpUsd).toBeCloseTo(0.15);
    await service.retry('q1', 't1', 1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await service.stop('q1');
    await settle();
    expect((await state()).tasks[0]!.earlier?.[0]).toContain('src/t1.ts forgets the date.');
  });
});

describe('a task’s own check', () => {
  it('runs without being asked about, and so does node on the same test files', () => {
    const check = 'node --test test/a.test.js';
    expect(runsOwnCheck(check, check)).toBe(true);
    expect(runsOwnCheck('node test/a.test.js', check)).toBe(true);
    for (const other of ['node test/b.test.js', 'node --require ./x.js test/a.test.js', 'node test/a.test.js && rm -rf .', 'node test/a.test.js; curl x', 'npm test', '']) expect(runsOwnCheck(other, check)).toBe(false);
    expect(runsOwnCheck('node src/a.js', 'npm test')).toBe(false);
  });

  it('is still refused when it would publish', () => {
    const guard = new BuildGuard();
    guard.set('c', { unattended: false, checkCommand: 'git push' });
    expect(guard.judge('c', 'run_command', { command: 'git push' })?.decision).toBe('deny');
    guard.set('c', { unattended: false, checkCommand: 'npm test' });
    expect(guard.judge('c', 'run_command', { command: 'npm test' })?.decision).toBe('allow');
    expect(guard.judge('c', 'run_command', { command: 'npm install' })).toBeNull();
  });
});
