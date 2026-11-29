import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIpcInput, type AgentRunRequest, type EvalCase, type EvalResult } from '@kai/contracts';
import { DesktopBenchmark } from '../apps/desktop/src/main/benchmark';
import { HARD_BENCHMARK_TASKS } from '../apps/desktop/src/main/benchmark-hard-set';
import { DesktopEvals, EvalStore } from '../apps/desktop/src/main/evals';
import { runCheckCommand } from '../apps/desktop/src/main/verification';
import { benchmarkScores } from '../apps/desktop/src/renderer/src/components/benchmark-score';

vi.setConfig({ testTimeout: 120_000 });
const git = promisify(execFile);

describe('the model benchmark', () => {
  const directories: string[] = [];
  const temporary = async () => {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'kai-bench-')));
    directories.push(directory);
    return directory;
  };
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))); });

  async function setup(agent: (cwd: string, request: AgentRunRequest) => Promise<void>, extra: { timeLimitMs?: number; cancel?: () => void } = {}) {
    const folder = path.join(await temporary(), 'starter');
    const requests: AgentRunRequest[] = [];
    const evals = new DesktopEvals(new EvalStore(await temporary()), {
      project: async (id) => ({ id, name: id === 'project_hard' ? 'KAI benchmark (harder)' : 'KAI benchmark', path: id === 'project_hard' ? path.join(path.dirname(folder), 'harder') : folder }),
      createConversation: async () => 'conv_eval',
      runAgent: async (request, cwd) => {
        requests.push(request);
        await agent(cwd, request);
        return { conversation: {} as never, status: 'completed', output: '' };
      },
      runCheck: async (cwd, command) => {
        const check = await runCheckCommand(cwd, command);
        return { exitCode: check.exitCode, output: check.output };
      },
      ...extra,
    });
    const benchmark = new DesktopBenchmark(folder, { evals, registerProject: async (_directory, name) => name.includes('(harder)') ? 'project_hard' : 'project_bench' });
    await benchmark.setUp();
    return { folder, evals, benchmark, requests };
  }
  const first = async (evals: DesktopEvals): Promise<EvalCase> => (await evals.overview('project_bench')).cases[0]!;
  const input = (caseId: string) => ({ projectId: 'project_bench', caseId, agent: 'claude' as const, execution: 'api' as const, route: 'direct' as const, apiConnection: { provider: 'deepseek' as const, model: 'a-model' } });

  it('makes ten saved tasks in its own repository, and keeps them when set up again', async () => {
    const { folder, evals, benchmark } = await setup(async () => undefined);
    const cases = (await evals.overview('project_bench')).cases;
    expect(cases).toHaveLength(10);
    expect((await git('git', ['status', '--porcelain'], { cwd: folder })).stdout.trim()).toBe('');
    await benchmark.setUp();
    expect((await evals.overview('project_bench')).cases.map((item) => item.id)).toEqual(cases.map((item) => item.id));
  });

  it('sets up a separate harder project and protects every test file', async () => {
    const { evals } = await setup(async () => undefined);
    const cases = (await evals.overview('project_hard')).cases;
    expect(cases).toHaveLength(10);
    for (const item of HARD_BENCHMARK_TASKS) {
      const saved = cases.find((candidate) => candidate.name === item.name)!;
      expect(saved.check).toBe(item.check);
      expect(saved.protect?.sort()).toEqual(Object.keys(item.files).filter((file) => file.endsWith('.test.js')).map((file) => `tasks/${item.slug}/${file}`).sort());
    }
  });

  it('runs on the chosen provider, and cannot be passed by rewriting the check', async () => {
    const { evals, requests } = await setup(async (cwd) => {
      await fs.writeFile(path.join(cwd, 'tasks', '01-paging', 'check.test.js'), "import { test } from 'node:test';\ntest('anything', () => {});\n");
    });
    const result = await evals.run(input((await first(evals)).id));
    expect(requests[0]!.apiConnection).toMatchObject({ provider: 'deepseek', model: 'a-model' });
    expect(result).toMatchObject({ passed: false, provider: 'deepseek', filesChanged: 1 });
  });

  it('passes a task that was really solved', async () => {
    const { evals } = await setup(async (cwd) => {
      await fs.writeFile(path.join(cwd, 'tasks', '01-paging', 'paging.js'), 'export function pageItems(items, page, size) { return items.slice((page - 1) * size, page * size); }\n');
    });
    expect((await evals.run(input((await first(evals)).id))).passed).toBe(true);
  });

  it('stops a task that runs past the limit and does not count it', async () => {
    let release: () => void = () => undefined;
    const cancel = vi.fn(() => release());
    const { evals } = await setup(() => new Promise<void>((resolve) => { release = resolve; }), { timeLimitMs: 50, cancel });
    const result = await evals.run(input((await first(evals)).id));
    expect(cancel).toHaveBeenCalledWith('conv_eval');
    expect(result).toMatchObject({ passed: false, agentCompleted: false });
    expect(result.error).toContain('time limit');
  });

  it('refuses a protected file outside the project, and extra fields on setup', () => {
    expect(() => parseIpcInput('evals:save-case', { projectId: 'p', name: 'n', prompt: 'p', check: 'c', protect: ['../outside'] })).toThrow();
    expect(() => parseIpcInput('evals:setup-benchmark', { folder: 'elsewhere' })).toThrow();
  });

  it('scores each model from its latest try, and opens the unattended gate at eight of ten', () => {
    const cases = Array.from({ length: 10 }, (_, index) => ({ id: `c${index}` })) as unknown as EvalCase[];
    const result = (caseId: string, passed: boolean, startedAt: string, model = 'm') => ({ caseId, passed, startedAt, durationMs: 60_000, execution: 'api', provider: 'p', model, agent: 'claude' }) as unknown as EvalResult;
    const results = [
      ...cases.map((item, index) => result(item.id, index < 8, '2026-01-02')),
      result('c0', false, '2026-01-01'),
      result('c0', true, '2026-01-01', 'other'),
      result('gone', true, '2026-01-03'),
    ];
    const [best, partial] = benchmarkScores(cases, results);
    expect(best).toMatchObject({ label: 'p · m', passed: 8, tried: 10, meetsGate: true, durationMs: 600_000 });
    expect(partial).toMatchObject({ label: 'p · other', passed: 1, tried: 1, meetsGate: false });
  });
});
