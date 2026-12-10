import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boardCardSchema, crewTaskSchema, parseIpcInput, type ModelChoice, type RoleRun, type TaskQueue } from '@kai/contracts';
import type { FeatureBuilder, FeatureProgress } from '../apps/desktop/src/main/feature-builder';
import { explainPrompt, leadPrompt, leadReplyProblem, parseLeadReply } from '../apps/desktop/src/main/feature-planner';
import { featuresFromCards, featuresFromCrewTasks } from '../apps/desktop/src/main/feature-sources';
import { DesktopProjectRunner } from '../apps/desktop/src/main/project-runner';
import { ProjectStateStore } from '../apps/desktop/src/main/project-state-store';
import { DesktopTaskQueue, type TaskQueuePorts } from '../apps/desktop/src/main/task-queue';

const directories: string[] = [];
const runners: DesktopProjectRunner[] = [];
afterEach(async () => {
  for (const runner of runners.splice(0)) runner.dispose();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 })));
});
const folder = async () => { const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-lead-')); directories.push(directory); return directory; };

describe('taking a feature list from elsewhere', () => {
  const card = (id: string, patch: Record<string, unknown> = {}) => boardCardSchema.parse({ id, title: `Card ${id}`, kind: 'page', createdAt: 'now', updatedAt: 'now', ...patch });

  it('makes one feature of a story, leaves out finished cards, and keeps what depends on what', () => {
    const features = featuresFromCards([
      card('done', { status: 'done' }),
      card('b', { story: '## Boards\nAs a person I keep boards', dependsOn: ['a', 'done'] }),
      card('c', { story: '## Boards\nAs a person I keep boards', acceptance: ['Cards can be added'] }),
      card('a', { title: 'Sign in' }),
    ]);
    expect(features.map((feature) => feature.title)).toEqual(['Sign in', 'Boards']);
    expect(features[1]!.dependsOn).toEqual([features[0]!.id]);
    expect(features[1]!.summary).toContain('Must: Cards can be added');
  });

  it('never makes a circle, and keeps a Crew run’s parts as features', () => {
    const round = featuresFromCards([card('x', { dependsOn: ['y'] }), card('y', { dependsOn: ['x'] })]);
    expect(round[0]!.dependsOn).toEqual([]);
    expect(round[1]!.dependsOn).toEqual([round[0]!.id]);
    const task = (id: string, patch: Record<string, unknown> = {}) => crewTaskSchema.parse({ id, title: `Task ${id}`, role: 'builder', updatedAt: '2026-01-01T00:00:00.000Z', ...patch });
    const features = featuresFromCrewTasks([
      task('1', { status: 'accepted', phase: 'Phase 1' }), task('2', { phase: 'Phase 2', dependsOn: ['1'] }), task('3', { phase: 'Phase 2' }), task('4', { dependsOn: ['3'] }), task('5', { status: 'skipped' }),
    ]);
    expect(features.map((feature) => feature.title)).toEqual(['Phase 2', 'Task 4']);
    expect(features[1]!.dependsOn).toEqual([features[0]!.id]);
  });
});

describe('the Lead settling a question', () => {
  const choices = [{ id: 'retry', label: 'Try it again' }, { id: 'skip', label: 'Skip it' }];

  it('reads an answer, advice, or a decision to leave it to the person', () => {
    const reply = (value: unknown) => `LEAD_REPLY\n${JSON.stringify(value)}\nEND_LEAD_REPLY`;
    expect(parseLeadReply(reply({ choice: 'retry' }), choices)).toEqual({ choiceId: 'retry', text: null });
    expect(parseLeadReply(reply({ advice: 'Use the old table.' }), choices)).toEqual({ choiceId: null, text: 'Use the old table.' });
    for (const nothing of [reply({ leave: true }), reply({ choice: 'nonsense' }), 'no markers', 'LEAD_REPLY\n{{{\nEND_LEAD_REPLY']) expect(parseLeadReply(nothing, choices)).toBeNull();
    expect(leadPrompt('Which?', null, choices)).toContain('- retry: Try it again');
  });

  it('says what was wrong with an unreadable reply, and nothing about a readable one', () => {
    const reply = (value: unknown) => `LEAD_REPLY\n${JSON.stringify(value)}\nEND_LEAD_REPLY`;
    expect(leadReplyProblem(reply({ choice: 'retry' }), choices)).toBeNull();
    expect(leadReplyProblem(reply({ advice: 'Use the old table.' }), choices)).toBeNull();
    expect(leadReplyProblem(reply({ leave: true }), choices)).toBeNull();
    expect(leadReplyProblem('no markers', choices)).toBe('it had no LEAD_REPLY/END_LEAD_REPLY block');
    expect(leadReplyProblem('LEAD_REPLY\n{{{\nEND_LEAD_REPLY', choices)).toBe('the JSON between the markers could not be read');
    expect(leadReplyProblem(reply({ choice: 'nonsense' }), choices)).toBe('the choice was not one of the listed ids');
    expect(leadReplyProblem(reply({ choice: 'nonsense', advice: '' }), choices)).toBe('the choice was not one of the listed ids');
  });

  const failed: FeatureProgress = { at: 'finished', passed: false, reason: 'No.', commits: [], uncommitted: false };
  const done: FeatureProgress = { at: 'finished', passed: true, reason: null, commits: [], uncommitted: false };
  const models: ModelChoice = { mode: 'own', cloud: null };

  async function run(looks: FeatureProgress[][], answer: { choiceId: string | null; text: string | null } | null) {
    const requests: string[] = [];
    let queue: FeatureProgress[] = [];
    const builder: FeatureBuilder = {
      begin: async (_project, request) => { requests.push(request); queue = [...looks[Math.min(requests.length, looks.length) - 1]!]; },
      look: async () => (queue.length > 1 ? queue.shift()! : queue[0]!),
      approveBrief: async () => undefined, approveTasks: async () => undefined, commit: async () => undefined, stop: async () => undefined,
    };
    const lead = vi.fn(async () => answer);
    const runner = new DesktopProjectRunner(new ProjectStateStore(await folder()), { builder, lead, paidRuns: async () => [], notReady: async () => null, writeNotes: async () => undefined, pollMs: 2 });
    runners.push(runner);
    await runner.setFeatures('p1', [{ id: 'feature_a', title: 'A', summary: '', dependsOn: [] }]);
    await runner.start('p1', { supervision: 'lead', models, maxHours: null }, 1);
    await vi.waitFor(async () => expect((await runner.view('p1')).run!.state).not.toBe('running'), { timeout: 15_000 });
    return { state: await runner.view('p1'), requests, lead };
  }

  it('tries again with the Lead’s advice, and asks the person if it fails again', async () => {
    const { state, requests, lead } = await run([[failed], [failed]], { choiceId: null, text: 'Use the old table.' });
    expect(lead).toHaveBeenCalledTimes(1);
    expect(requests[1]).toContain('Answered: Use the old table.');
    expect(state.questions.map((question) => question.answer?.by ?? 'waiting')).toEqual(['lead', 'waiting']);
    expect(state.run!.stopReason).toBe('questions');
  });

  it('finishes when the second try works, and never lets the Lead skip a feature', async () => {
    const worked = await run([[failed], [done]], { choiceId: 'retry', text: null });
    expect(worked.state.run!.stopReason).toBe('finished');
    const skipping = await run([[failed]], { choiceId: 'skip', text: null });
    expect(skipping.state.plan.features[0]!.state).toBe('set-aside');
    expect(skipping.state.questions[0]!.answer).toBeNull();
  });
});

describe('writing a task yourself', () => {
  const worker: RoleRun = { agent: 'claude', execution: 'cli', route: 'direct', model: 'small' };
  const task = { id: 't1', title: 'Add it', instructions: 'Add the field.', allowedFiles: ['src/a.js'], checkCommand: 'npm test', state: 'pending' as const, reason: null, conversationId: null };
  const queue: TaskQueue = { schemaVersion: 1, id: 'q1', projectId: 'p1', sourceConversationId: 's1', state: 'draft', settings: { ...worker, autonomy: 'autoEdit', reviewer: worker }, tasks: [task], currentTaskId: null, updatedAt: 'now' };

  async function setup(ports: Partial<TaskQueuePorts>) {
    const service = new DesktopTaskQueue(await folder(), { auto: {} as never, createConversation: async () => ({ id: 'c' }), checkpoint: async () => ({ ref: 'before', untracked: [], createdAt: 'now' }), ...ports });
    await service.save(queue);
    return service;
  }

  it('keeps the starting point, and passes the work only when its check and review do', async () => {
    let passes = false;
    let changed = false;
    let verdict: 'pass' | 'changes' = 'changes';
    const service = await setup({
      check: async () => ({ passed: passes, output: 'expected 2, got 1' }),
      changes: async () => (changed ? [{ path: 'src/a.js', diff: '+x' }] : []),
      review: async () => ({ verdict, summary: 's', problems: verdict === 'changes' ? ['Name it due.'] : [], model: 'big', costUsd: 0.02 }),
    });
    await expect(service.judge('q1', 't1', 1)).rejects.toThrow('Take the task first');
    const claimed = await service.claim('q1', 't1');
    expect(claimed.tasks[0]).toMatchObject({ state: 'parked', checkpoint: { ref: 'before' }, reason: expect.stringContaining('Yours to write.') });
    expect((await service.judge('q1', 't1', 1)).tasks[0]!.reason).toContain('expected 2, got 1');
    passes = true;
    expect((await service.judge('q1', 't1', 1)).tasks[0]!.reason).toContain('Nothing has been changed');
    changed = true;
    const reviewed = await service.judge('q1', 't1', 1);
    expect(reviewed.tasks[0]).toMatchObject({ state: 'parked', reason: expect.stringContaining('Name it due.') });
    expect(reviewed.helpUsd).toBeCloseTo(0.02);
    verdict = 'pass';
    const passed = await service.judge('q1', 't1', 1);
    expect(passed.tasks[0]).toMatchObject({ state: 'passed', reason: 'Written by you.', changedFiles: ['src/a.js'] });
    expect(passed.state).toBe('finished');
    await expect(service.claim('q1', 't1')).rejects.toThrow('cannot be taken');
  });

  it('asks for a lesson about the step, or about what changed', () => {
    expect(explainPrompt({ title: 'Add', instructions: 'i', check: 'npm test' }, [])).toContain('Nothing has been changed yet');
    expect(explainPrompt({ title: 'Add', instructions: 'i', check: 'npm test' }, [{ path: 'a.js', diff: '+x' }])).toContain('File: a.js');
    expect(() => parseIpcInput('build:explain', { projectId: 'p', taskId: 't' })).not.toThrow();
    expect(() => parseIpcInput('project-build:import', { projectId: 'p', from: { kind: 'crew', runId: 'r' } })).not.toThrow();
    expect(() => parseIpcInput('project-build:import', { projectId: 'p', from: { kind: 'file', path: 'x' } })).toThrow();
  });
});
