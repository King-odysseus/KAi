import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { HARD_BENCHMARK_TASKS, HARD_REFERENCE_ANSWERS, hardBenchmarkFiles } from '../apps/desktop/src/main/benchmark-hard-set';

const run = promisify(execFile);

describe('hard benchmark calibration', () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  });

  async function writeTask(directory: string, slug: string, answers?: Record<string, string>): Promise<void> {
    const task = HARD_BENCHMARK_TASKS.find((item) => item.slug === slug)!;
    // An answer may add a file the task does not ship with.
    for (const [name, content] of Object.entries({ ...task.files, ...answers })) {
      const target = path.join(directory, 'tasks', slug, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, 'utf8');
    }
    // The tasks are ES modules, as the project's own package file says.
    await fs.writeFile(path.join(directory, 'package.json'), hardBenchmarkFiles()['package.json']!, 'utf8');
  }

  async function passes(directory: string, slug: string): Promise<boolean> {
    try {
      await run('node', ['--test', `tasks/${slug}`], { cwd: directory, timeout: 20_000 });
      return true;
    } catch {
      return false;
    }
  }

  it('every immutable check fails on the shipped code and passes with its reference answer', async () => {
    expect(HARD_BENCHMARK_TASKS).toHaveLength(10);
    expect(Object.keys(HARD_REFERENCE_ANSWERS).sort()).toEqual(HARD_BENCHMARK_TASKS.map((item) => item.slug).sort());
    for (const item of HARD_BENCHMARK_TASKS) {
      const baseline = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-hard-baseline-'));
      const solved = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-hard-solved-'));
      directories.push(baseline, solved);
      await writeTask(baseline, item.slug);
      await writeTask(solved, item.slug, HARD_REFERENCE_ANSWERS[item.slug] as Record<string, string>);
      expect(await passes(baseline, item.slug), `${item.slug} must fail before edits`).toBe(false);
      expect(await passes(solved, item.slug), `${item.slug} reference answer must pass, including existing tests`).toBe(true);
      expect((await fs.readFile(path.join(solved, 'tasks', item.slug, 'check.test.js'), 'utf8')))
        .toBe(item.files['check.test.js']);
    }
  }, 120_000);
});
