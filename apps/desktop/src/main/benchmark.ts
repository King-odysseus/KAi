import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BENCHMARK_TASKS, benchmarkFiles } from './benchmark-set';
import type { DesktopEvals } from './evals';
import { commitAll } from './git-worktrees';

export interface BenchmarkPorts {
  /** Records the benchmark folder as a project and returns its id. */
  registerProject(directory: string, name: string): Promise<string>;
  evals: Pick<DesktopEvals, 'overview' | 'saveCase' | 'deleteCase'>;
}

export const BENCHMARK_PROJECT_NAME = 'KAI benchmark';

/**
 * Puts the starter benchmark in place: a small project of its own in KAI's data folder, with one saved eval per task.
 * Safe to call again. A task that has not changed keeps its results; one a newer KAI has changed starts afresh.
 */
export class DesktopBenchmark {
  constructor(private readonly directory: string, private readonly ports: BenchmarkPorts) {}

  async setUp(): Promise<{ projectId: string }> {
    for (const [name, content] of Object.entries(benchmarkFiles())) {
      const target = path.join(this.directory, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, 'utf8');
    }
    const baseRef = await commitAll(this.directory, 'KAI starter benchmark');
    const projectId = await this.ports.registerProject(this.directory, BENCHMARK_PROJECT_NAME);
    const saved = (await this.ports.evals.overview(projectId)).cases;
    for (const task of BENCHMARK_TASKS) {
      const existing = saved.find((item) => item.name === task.name);
      if (existing && existing.prompt === task.prompt && existing.check === task.check) continue;
      if (existing) await this.ports.evals.deleteCase(projectId, existing.id);
      await this.ports.evals.saveCase({
        projectId,
        name: task.name,
        prompt: task.prompt,
        check: task.check,
        baseRef,
        // The model may read its check, but what decides the result is the check as it was shipped.
        protect: [`tasks/${task.slug}/check.test.js`],
      });
    }
    return { projectId };
  }
}
