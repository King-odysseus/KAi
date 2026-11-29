import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIpcInput, type BuildView, type ModelChoice } from '@kai/contracts';
import { progressOf, type FeatureBuilder, type FeatureProgress } from '../apps/desktop/src/main/feature-builder';
import { overProjectLimit, projectSpend } from '../apps/desktop/src/main/project-budget';
import { DesktopProjectRunner, featureRequest } from '../apps/desktop/src/main/project-runner';
import { ProjectStateStore } from '../apps/desktop/src/main/project-state-store';
import { collectPaidRuns, type ExternalPaidRun } from '../apps/desktop/src/main/usage-budget';

const models: ModelChoice = { mode: 'own-with-cloud', cloud: { execution: 'api', api: { provider: 'deepseek', model: 'cloud' } } };
const directories: string[] = [];
const runners: DesktopProjectRunner[] = [];
afterEach(async () => {
  for (const runner of runners.splice(0)) runner.dispose();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 })));
});

const paid = (usd: number, projectId = 'p1', at = Date.now()): ExternalPaidRun => ({ conversationId: 'c', projectId, title: 't', provider: 'deepseek', model: 'm', timestamp: at, usd, inputTokens: 1, outputTokens: 1, priced: true });
const done: FeatureProgress = { at: 'finished', passed: true, reason: null, commits: [{ hash: 'abc', message: 'Built' }], uncommitted: false };
const failed: FeatureProgress = { at: 'finished', passed: false, reason: '“Add it”: the check did not pass.', commits: [], uncommitted: false };

/** A builder that answers each feature's looks from a script, ending on the last entry. */
async function setup(script: Record<string, FeatureProgress[]>, options: { runs?: ExternalPaidRun[]; notReady?: string } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-project-'));
  directories.push(directory);
  const begun: string[] = [];
  let queue: FeatureProgress[] = [];
  const builder = {
    begin: vi.fn(async (_project: string, request: string) => {
      const title = /feature of the project: (.*)/.exec(request)![1]!;
      begun.push(title);
      queue = [...script[title]!];
    }),
    look: vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0]!)),
    approveBrief: vi.fn(async () => undefined),
    approveTasks: vi.fn(async (_project: string, _models: ModelChoice, _help: number | null | undefined) => undefined),
    commit: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  } satisfies FeatureBuilder;
  const notes = vi.fn(async (_project: string, _text: string) => undefined);
  const runs = options.runs ?? [];
  const store = new ProjectStateStore(directory);
  const runner = new DesktopProjectRunner(store, { builder, paidRuns: async () => runs, notReady: async () => options.notReady ?? null, writeNotes: notes, pollMs: 2 });
  runners.push(runner);
  const view = () => runner.view('p1');
  const until = async (test: (state: Awaited<ReturnType<typeof view>>) => boolean) => {
    await vi.waitFor(async () => expect(test(await view())).toBe(true), { timeout: 15_000 });
    return view();
  };
  const features = async (list: Array<[string, string[]]>) => runner.setFeatures('p1', list.map(([title, needs]) => ({ id: `feature_${title}`, title, summary: `About ${title}`, dependsOn: needs.map((need) => `feature_${need}`) })));
  const start = (supervision: 'ask' | 'continue' = 'continue', maxHours: number | null = null) => runner.start('p1', { supervision, models, maxHours }, 1);
  return { runner, store, builder, begun, notes, runs, view, until, features, start };
}

describe('building a project feature by feature', () => {
  it('works down the list in the order the needs allow, and finishes', async () => {
    const { features, start, until, begun, builder, notes } = await setup({
      Boards: [{ at: 'planning' }, { at: 'brief' }, { at: 'tasks' }, { at: 'building' }, done],
      SignIn: [{ at: 'brief' }, { at: 'tasks' }, done],
    });
    await features([['Boards', ['SignIn']], ['SignIn', []]]);
    await start();
    const end = await until((state) => state.run?.state === 'finished');
    expect(begun).toEqual(['SignIn', 'Boards']);
    expect(end.plan.features.map((feature) => [feature.state, feature.commits.length])).toEqual([['done', 1], ['done', 1]]);
    expect(builder.approveBrief).toHaveBeenCalled();
    // No project budget, so each build keeps its own usual limit.
    expect(builder.approveTasks.mock.calls[0]![2]).toBeUndefined();
    expect(notes.mock.calls.at(-1)![1]).toContain('[x] SignIn (done)');
  });

  it('waits for the person at each brief when asked to', async () => {
    const { features, start, until, builder, runner } = await setup({ SignIn: [{ at: 'brief' }] });
    await features([['SignIn', []]]);
    await start('ask');
    const waiting = await until((state) => state.run?.state === 'waiting');
    expect(waiting.run!.message).toContain('Read the brief for “SignIn”');
    expect(builder.approveBrief).not.toHaveBeenCalled();
    await runner.stop('p1');
    expect((await runner.view('p1')).plan.features[0]!.state).toBe('planned');
  });

  it('sets a failing feature aside with a question, carries on with what does not need it, and goes on once answered', async () => {
    const { features, start, until, begun, runner } = await setup({ SignIn: [failed], Boards: [done], Search: [done] });
    await features([['SignIn', []], ['Boards', ['SignIn']], ['Search', []]]);
    await start();
    const stopped = await until((state) => state.run?.state === 'stopped');
    expect(stopped.run!.stopReason).toBe('questions');
    expect(begun).toEqual(['SignIn', 'Search']);
    expect(stopped.plan.features.map((feature) => feature.state)).toEqual(['set-aside', 'planned', 'done']);
    const question = stopped.questions[0]!;
    expect(question.holds).toMatchObject({ kind: 'feature', id: 'feature_SignIn' });
    expect(question.choices.map((choice) => choice.label)).toEqual(['Try it again', 'Skip it', 'Leave it for me']);
    const report = await runner.report('p1');
    expect(report.next[0]).toContain('Answer the question');

    await runner.answer('p1', question.id, { choiceId: null, text: 'Use the old table.' }, 1);
    await until((state) => state.run?.stopReason === 'questions' && begun.filter((title) => title === 'SignIn').length === 2);
    await expect(runner.answer('p1', question.id, { choiceId: 'retry', text: null }, 1)).rejects.toThrow('no longer waiting');
  });

  it('turns a Planner’s question into one for the person when nobody is there', async () => {
    const { features, start, until, runner, begun, builder } = await setup({ Invite: [{ at: 'questions', questions: [{ text: 'Email or link?', options: ['Email', 'Link'] }] }] });
    await features([['Invite', []]]);
    await start();
    const stopped = await until((state) => state.run?.state === 'stopped');
    expect(stopped.questions[0]).toMatchObject({ question: 'Email or link?', choices: [{ label: 'Email' }, { label: 'Link' }, { id: 'skip' }] });
    await runner.answer('p1', stopped.questions[0]!.id, { choiceId: 'option2', text: null }, 1);
    await until(() => begun.length === 2);
    const state = await runner.view('p1');
    expect(featureRequest(state.plan.features[0]!, state.plan.features, state.questions)).toContain('Asked: Email or link? Answered: Link');
    expect(builder.begin.mock.calls[1]![1]).toContain('Answered: Link');
  });

  it('stops at the project’s limit before starting anything paid, and says why', async () => {
    const spent: ExternalPaidRun[] = [];
    const { features, start, until, builder, runner } = await setup({ SignIn: [done] }, { runs: spent });
    await features([['SignIn', []]]);
    await runner.setBudget('p1', 5);
    spent.push(paid(6, 'p1', Date.now() + 1_000));
    await start();
    const stopped = await until((state) => state.run?.state === 'stopped');
    expect(stopped.run).toMatchObject({ stopReason: 'budget', message: expect.stringContaining('$5.00 is used up') });
    expect(builder.begin).not.toHaveBeenCalled();
  });

  it('gives a build what is left of the project’s limit, and refuses once it is gone', async () => {
    const spent: ExternalPaidRun[] = [];
    const { features, start, until, builder, runner } = await setup({ SignIn: [{ at: 'tasks' }, done], Boards: [done] }, { runs: spent });
    await features([['SignIn', []], ['Boards', []]]);
    await runner.setBudget('p1', 5);
    spent.push(paid(2, 'p1', Date.now() + 1_000), paid(9, 'other', Date.now() + 1_000));
    builder.commit.mockImplementation(async () => undefined);
    builder.approveTasks.mockImplementation(async () => { spent.push(paid(4, 'p1', Date.now() + 1_000)); });
    await start();
    const stopped = await until((state) => state.run?.state === 'stopped');
    expect(builder.approveTasks.mock.calls[0]![2]).toBe(3);
    expect(stopped.run!.stopReason).toBe('budget');
    expect(stopped.plan.features[0]).toMatchObject({ state: 'done', costUsd: 4 });
    expect(stopped.plan.features[1]!.state).toBe('planned');
  });

  it('commits a finished feature that was left uncommitted', async () => {
    const { features, start, until, builder } = await setup({ SignIn: [{ ...done, uncommitted: true } as FeatureProgress, done] });
    await features([['SignIn', []]]);
    await start();
    await until((state) => state.run?.state === 'finished');
    expect(builder.commit).toHaveBeenCalledTimes(1);
  });

  it('refuses a folder that is not ready, a second start, and a list that makes no sense', async () => {
    const blocked = await setup({}, { notReady: 'This folder needs a Git repository.' });
    await blocked.features([['A', []]]);
    await expect(blocked.start()).rejects.toThrow('needs a Git repository');
    await expect(blocked.features([['A', ['Missing']]])).rejects.toThrow('not in the list');
    await expect(blocked.features([['A', ['A']]])).rejects.toThrow('not in the list, or on itself');

    const twice = await setup({ A: [{ at: 'building' }] });
    await twice.features([['A', []]]);
    await twice.start();
    await expect(twice.start()).rejects.toThrow('already being built');
    await twice.until((state) => state.run?.message === 'Building “A”');
    await expect(twice.features([])).rejects.toThrow('is being built');
  });

  it('says a run was closed when it is looked at after a restart, and starts nothing by itself', async () => {
    const first = await setup({ A: [{ at: 'building' }] });
    await first.features([['A', []]]);
    await first.start();
    await first.until((state) => state.run?.message === 'Building “A”');
    first.runner.dispose();
    const after = await first.runner.view('p1');
    expect(after.run).toMatchObject({ state: 'stopped', stopReason: 'stopped', message: expect.stringContaining('KAI closed') });
    expect(after.plan.features[0]!.state).toBe('planned');
  });

  it('stops at the time limit', async () => {
    const { features, start, until, builder } = await setup({ A: [{ at: 'building' }] });
    await features([['A', []]]);
    await start('continue', 0.0000001);
    const stopped = await until((state) => state.run?.state === 'stopped');
    expect(stopped.run!.stopReason).toBe('time');
    expect(builder.begin.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('what a build says about itself', () => {
  const view = (patch: Record<string, unknown>, queue: Record<string, unknown> | null = null): BuildView => ({ session: { step: 'describe', planning: null, error: null, questions: [], tasks: [], messages: [], brief: null, ...patch } as never, queue: queue as never });
  const task = (state: string, patch: Record<string, unknown> = {}) => ({ title: 'T', state, reason: null, changedFiles: ['a.ts'], commit: null, ...patch });

  it('reads a session as where its feature stands', () => {
    expect(progressOf({ session: null, queue: null })).toEqual({ at: 'idle' });
    expect(progressOf(view({ planning: 'c1' }))).toEqual({ at: 'planning' });
    expect(progressOf(view({ step: 'brief' }))).toEqual({ at: 'brief' });
    expect(progressOf(view({ step: 'tasks', tasks: [{}] }))).toEqual({ at: 'tasks' });
    expect(progressOf(view({ error: 'It broke.' }))).toEqual({ at: 'failed', reason: 'It broke.' });
    expect(progressOf(view({ step: 'build' }, { state: 'running', tasks: [] }))).toEqual({ at: 'building' });
    expect(progressOf(view({ step: 'report' }, { state: 'finished', tasks: [task('passed', { commit: { hash: 'h', message: 'm' } }), task('passed')] })))
      .toEqual({ at: 'finished', passed: true, reason: null, commits: [{ hash: 'h', message: 'm' }], uncommitted: true });
    expect(progressOf(view({ step: 'report' }, { state: 'parked', tasks: [task('set-aside', { reason: 'No.' })] }))).toMatchObject({ at: 'finished', passed: false, reason: '“T”: No.' });
  });
});

describe('a project’s spending', () => {
  it('counts only that project, only since its budget began, and refuses once the limit is gone', () => {
    const since = '2026-01-02T00:00:00.000Z';
    const runs = [paid(1, 'p1', Date.parse('2026-01-01')), paid(2, 'p1', Date.parse('2026-01-03')), paid(4, 'p2', Date.parse('2026-01-03'))];
    const spend = projectSpend({ schemaVersion: 1, projectId: 'p1', limitUsd: 3, since }, 'p1', runs);
    expect(spend).toMatchObject({ spentUsd: 2, leftUsd: 1 });
    expect(overProjectLimit(spend)).toBeNull();
    expect(overProjectLimit(projectSpend({ schemaVersion: 1, projectId: 'p1', limitUsd: 2, since }, 'p1', runs))).toContain('$2.00 is used up');
    expect(overProjectLimit(projectSpend(null, 'p1', runs))).toBeNull();
    expect(overProjectLimit(projectSpend({ schemaVersion: 1, projectId: 'p1', limitUsd: null, since }, 'p1', runs))).toBeNull();
  });

  it('records the project each paid run was spent on', () => {
    const conversation = { id: 'c', projectId: 'p1', title: 't', events: [{ type: 'cost.update', provider: 'deepseek', model: 'm', amountUsd: 0.5, timestamp: '2026-01-01T00:00:00Z' }] };
    expect(collectPaidRuns([conversation as never])[0]).toMatchObject({ projectId: 'p1', usd: 0.5 });
  });

  it('accepts the messages the screens send, and nothing looser', () => {
    expect(() => parseIpcInput('project-build:budget', { projectId: 'p1', limitUsd: null })).not.toThrow();
    expect(() => parseIpcInput('project-build:start', { projectId: 'p1', supervision: 'continue', models, maxHours: null })).not.toThrow();
    expect(() => parseIpcInput('project-build:answer', { projectId: 'p1', questionId: 'q', choiceId: null, text: '' })).toThrow();
  });
});
