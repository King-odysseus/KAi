import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createParallelSession } from '../apps/desktop/src/main/parallel-session';
import { copyReferencedKaiFiles, runWritingHelpers, type WritingHelperPorts } from '../apps/desktop/src/main/writing-helpers';

vi.setConfig({ testTimeout: 180_000 });

const run = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
});

async function temporary(label: string): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), `kai-hc-${label}-`)));
  directories.push(directory);
  return directory;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'core.autocrlf=false', ...args], { cwd })).stdout;
}

const read = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null);

/** A project like the migration one: committed app, uncommitted backend work, and the contract in ignored .kai/. */
async function project(): Promise<string> {
  const root = await temporary('repo');
  await git(root, 'init', '-q');
  await writeFile(path.join(root, '.gitignore'), '.kai/\n.venv/\n');
  await writeFile(path.join(root, 'README.md'), '# app\n');
  await git(root, 'add', '-A');
  await git(root, 'commit', '-q', '-m', 'initial');
  await writeFile(path.join(root, 'README.md'), '# app, being migrated\n');
  await mkdir(path.join(root, 'backend'), { recursive: true });
  await writeFile(path.join(root, 'backend', 'settings.py'), 'DEBUG = True\n');
  await mkdir(path.join(root, '.kai'), { recursive: true });
  await writeFile(path.join(root, '.kai', 'migration-contract.md'), '# API contract\nGET /api/ledger\n');
  await writeFile(path.join(root, '.kai', 'private-notes.md'), 'not named in any prompt\n');
  return root;
}

const PROMPT = 'Build the Django backend in backend/. Follow the API contract in .kai/migration-contract.md, exactly.';

describe("a writing helper's copy of the project", () => {
  it("has the parent's uncommitted and new files, but not ignored ones, from git alone", async () => {
    const root = await project();
    const session = (await createParallelSession(root, `hc-${Date.now()}`, await temporary('copies')))!;
    try {
      const folder = await session.checkout('helper-1');
      expect(await read(path.join(folder, 'README.md'))).toBe('# app, being migrated\n');
      expect(await read(path.join(folder, 'backend', 'settings.py'))).toBe('DEBUG = True\n');
      expect(await read(path.join(folder, '.kai', 'migration-contract.md'))).toBeNull();
    } finally {
      await session.dispose();
    }
  });

  it('gets the .kai/ files its prompt names, and no others', async () => {
    const root = await project();
    const session = (await createParallelSession(root, `hc-${Date.now()}`, await temporary('copies')))!;
    try {
      const folder = await session.checkout('helper-1');
      expect(await copyReferencedKaiFiles(root, folder, PROMPT)).toEqual(['.kai/migration-contract.md']);
      expect(await read(path.join(folder, '.kai', 'migration-contract.md'))).toBe('# API contract\nGET /api/ledger\n');
      expect(await read(path.join(folder, '.kai', 'private-notes.md'))).toBeNull();
      // The copied notes are not the helper's work: they stay out of what it commits.
      expect(await session.filesChanged(await session.commit('helper-1', 'nothing yet'))).toEqual([]);
    } finally {
      await session.dispose();
    }
  });

  it('copies nothing from outside .kai/, nor a file that is not there', async () => {
    const root = await project();
    const folder = await temporary('folder');
    expect(await copyReferencedKaiFiles(root, folder, 'Read .kai/../README.md and .kai/missing.md and `.kai\\migration-contract.md`.')).toEqual(['.kai/migration-contract.md']);
    expect(await read(path.join(folder, 'README.md'))).toBeNull();
  });
});

describe('a round of writing helpers', () => {
  const tasks = [{ id: 'helper-1', prompt: PROMPT, model: undefined }, { id: 'helper-2', prompt: 'Build the frontend', model: undefined }];

  it('shares what each prompt names before the helper starts', async () => {
    const root = await project();
    const shared: string[] = [];
    const seen: Array<string | null> = [];
    const ports: WritingHelperPorts = {
      prepare: () => createParallelSession(root, `hc-${Date.now()}`, path.join(tmpdir(), 'kai-hc-round')),
      share: async (folder, prompt) => { shared.push(...await copyReferencedKaiFiles(root, folder, prompt)); },
      run: async (_prompt, _model, folder) => {
        seen.push(await read(path.join(folder!, '.kai', 'migration-contract.md')));
        return { answer: 'done', costUsd: 0 };
      },
      check: async () => null,
    };
    await runWritingHelpers(tasks, ports, new AbortController().signal);
    expect(shared).toEqual(['.kai/migration-contract.md']);
    expect(seen.sort()).toEqual(['# API contract\nGET /api/ledger\n', null].sort());
  });

  it("ends every helper when the parent is stopped, and merges nothing", async () => {
    const stop = new AbortController();
    const signals: AbortSignal[] = [];
    let integrated = false;
    const ports: WritingHelperPorts = {
      prepare: async () => ({
        checkout: async (id) => `/copy/${id}`,
        commit: async (id) => `commit-${id}`,
        filesChanged: async () => ['x.ts'],
        integrate: async () => { integrated = true; return { conflicts: [], applied: [], skipped: [], integrationCommit: 'm' }; },
        dispose: async () => undefined,
      }),
      // A helper that only ends when it is told to stop, as runTaskQuery's nested run does on the parent's Stop.
      run: (_prompt, _model, _folder, task) => new Promise((resolve) => {
        signals.push(stop.signal);
        task?.onProgress?.('Waiting for the gateway: another job is using it.');
        stop.signal.addEventListener('abort', () => resolve({ answer: '', costUsd: 0 }), { once: true });
      }),
      check: async () => null,
    };
    const progress: string[] = [];
    const round = runWritingHelpers(tasks.map((task) => ({ ...task, onProgress: (text: string) => progress.push(`${task.id}: ${text}`) })), ports, stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop.abort();
    const { outcomes } = await round;
    expect(signals).toHaveLength(2);
    expect(progress.sort()).toEqual(['helper-1: Waiting for the gateway: another job is using it.', 'helper-2: Waiting for the gateway: another job is using it.']);
    expect(outcomes.map((outcome) => outcome.error)).toEqual(['Stopped: the run that started this helper was stopped.', 'Stopped: the run that started this helper was stopped.']);
    expect(integrated).toBe(false);
  });
});
