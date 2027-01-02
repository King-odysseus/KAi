import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentRunRequest, RoleRun, TaskQueue } from '@kai/contracts';
import { BuildGuard, EDITS_BEFORE_HELP, EDITS_BEFORE_STUCK, SAME_FAILURES_BEFORE_HELP } from '../apps/desktop/src/main/build-guard';
import { CheckProgress } from '../apps/desktop/src/main/check-progress';
import { notifyRepeatDetected } from '../apps/desktop/src/main/repeat-watch';
import { reviewPrompt } from '../apps/desktop/src/main/build-review';
import { BRIEF_MARK, buildHelper, workerPrompt } from '../apps/desktop/src/main/build-helper';
import { DesktopTaskQueue, type TaskQueuePorts } from '../apps/desktop/src/main/task-queue';

const worker: RoleRun = { agent: 'claude', execution: 'cli', route: 'direct', model: 'small' };
const cloud: RoleRun = { agent: 'codex', execution: 'cli', route: 'direct', model: 'big' };
const task = (id: string, files = [`src/${id}.ts`]) => ({ id, title: `Task ${id}`, instructions: `Do ${id}`, allowedFiles: files, checkCommand: 'npm test', state: 'pending' as const, reason: null, conversationId: null });
const queue = (settings: Partial<TaskQueue['settings']> = {}, tasks = [task('t1')]): TaskQueue => ({
  schemaVersion: 1, id: 'q1', projectId: 'p1', sourceConversationId: 's1', state: 'draft',
  settings: { ...worker, autonomy: 'autoEdit', ...settings }, tasks, currentTaskId: null, updatedAt: new Date().toISOString(),
});
const passes = { phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null, costUsd: 0.2 };
const fails = { phase: 'finished', checkStatus: 'failing', message: 'The check still fails.', waitDetail: null, costUsd: 0.1 };

describe('the build engine', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });

  async function setup(ends: Array<typeof passes>, initial = queue(), ports: Partial<TaskQueuePorts> = {}) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-engine-'));
    directories.push(directory);
    let started = 0;
    const auto = {
      start: vi.fn(async (_input: unknown) => { started += 1; }),
      isRunning: vi.fn((_id: string) => false),
      status: vi.fn((_id: string) => ends[Math.min(started, ends.length) - 1]),
      stop: vi.fn(async (_id: string) => null),
    };
    let conversations = 0;
    const service = new DesktopTaskQueue(directory, { auto: auto as never, createConversation: async () => ({ id: `conv${++conversations}` }), pollMs: 2, ...ports });
    await service.save(initial);
    const state = async () => (await service.read('p1', 's1'))!;
    const settle = async () => { await vi.waitFor(async () => expect((await state()).state).not.toBe('running'), { timeout: 10_000 }); return state(); };
    const run = async () => { await service.approve('q1', 1); return settle(); };
    const asked = () => auto.start.mock.calls.map((call) => call[0] as { prompt: string; model?: string; agent: string; maxCostUsd?: number });
    return { service, auto, state, run, settle, asked };
  }
  const advise = vi.fn(async () => ({ diagnosis: 'The test expects the old name.', approach: 'Rename it in both places.', suspect: 'test' as const, model: 'big', costUsd: 0.05 }));

  it('asks the cloud for a new approach, then lets it take over, and says what each step cost', async () => {
    const { run, asked } = await setup([fails, fails, passes], queue({ rescue: cloud, maxHelpUsd: 1 }), { advise });
    const done = await run();
    expect(done.state).toBe('finished');
    expect(asked()).toHaveLength(3);
    expect(asked()[0]!.prompt).toBe('Do t1');
    expect(asked()[1]).toMatchObject({ model: 'small', prompt: expect.stringContaining('Rename it in both places.') });
    expect(asked()[2]).toMatchObject({ agent: 'codex', model: 'big', maxCostUsd: 0.95 });
    expect(done.tasks[0]).toMatchObject({ state: 'passed', attempts: 3, help: [{ kind: 'advice', suspect: 'test', costUsd: 0.05 }, { kind: 'takeover', costUsd: 0.2 }] });
    expect(done.helpUsd).toBeCloseTo(0.25);
  });

  it('never calls for help without a helper, or past the spending limit', async () => {
    const without = await setup([fails], queue(), { advise });
    advise.mockClear();
    expect((await without.run()).state).toBe('parked');
    expect(without.asked()).toHaveLength(1);

    const broke = await setup([fails], queue({ rescue: cloud, maxHelpUsd: 0 }), { advise });
    expect((await broke.run()).state).toBe('parked');
    expect(broke.asked()).toHaveLength(1);
    expect(advise).not.toHaveBeenCalled();
  });

  it('never passes a try that removed a rule nobody asked to remove, even without a reviewer', async () => {
    const review = vi.fn(async () => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model: 'big', costUsd: 0.1 }));
    const removal = "@@ -1,2 +1,1 @@\n-  'Never share customer details outside the team. '\n+  'Be brief. '";
    const { run, asked } = await setup([passes], queue(), { review, checkpoint: points(), restore: async () => undefined, changes: async () => [{ path: 'src/t1.ts', diff: removal }] });
    const done = await run();
    expect(done.tasks[0]).toMatchObject({ state: 'needs-look', review: { verdict: 'changes', model: 'KAI' } });
    expect(done.tasks[0]!.reason).toContain('Never share customer details');
    // One more try to put it back, and no review is paid for while KAI can already see what is wrong.
    expect(asked()).toHaveLength(2);
    expect(asked()[1]!.prompt).toContain('Never share customer details');
    expect(review).not.toHaveBeenCalled();
  });

  it('leaves a removed rule to the cloud reviewer when there is one, and still holds a leaked secret', async () => {
    const review = vi.fn(async () => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model: 'big', costUsd: 0.1 }));
    const removal = "@@ -1,2 +1,1 @@\n-  'Never share customer details outside the team. '\n+  'Be brief. '";
    const judged = await setup([passes], queue({ reviewer: cloud }), { review, checkpoint: points(), restore: async () => undefined, changes: async () => [{ path: 'src/t1.ts', diff: removal }] });
    expect((await judged.run()).tasks[0]).toMatchObject({ state: 'passed', review: { verdict: 'pass', model: 'big' } });
    expect(review).toHaveBeenCalledTimes(1);
  });

  it('holds a task whose check passed before the work when no test was added', async () => {
    const proving = async (file: string) => (await setup([passes], queue(), { check: async () => ({ passed: true, output: 'ok' }), checkpoint: points(), changes: async () => [{ path: file, diff: '+x' }] })).run();
    expect((await proving('src/t1.ts')).tasks[0]).toMatchObject({ state: 'needs-look', reason: expect.stringContaining('no test was added') });
    expect((await proving('test/t1.test.ts')).tasks[0]!.state).toBe('passed');
    expect((await proving('app/tests/test_thing.py')).tasks[0]!.state).toBe('passed');
  });

  it('will not commit work that breaks the project\'s own checks', async () => {
    const test = { id: 'test' as const, command: 'npm test' };
    let runs = 0;
    const commit = vi.fn(async () => ({ hash: 'abc' }));
    const { run, service } = await setup([passes], queue({ autoCommit: true, ownBranch: 'work' }), {
      gates: async () => (++runs === 1 ? [{ gate: test, passed: true, output: 'ok' }] : [{ gate: test, passed: false, output: 'FAILED src/a.test.ts::reads the window' }]),
      startBranch: async () => ({ branch: 'kai/work' }), currentBranch: async () => 'kai/work', dirty: async () => [], commit,
      checkpoint: points(), changes: async () => [{ path: 'src/t1.ts', diff: '+x' }],
    });
    const done = await run();
    expect(done.tasks[0]).toMatchObject({ state: 'passed', commit: null, commitNote: expect.stringContaining('reads the window') });
    expect(done.gatesBefore).toEqual([{ ...test, passed: true, failures: [] }].map(({ id, command, passed, failures }) => ({ id, command, passed, failures })));
    await expect(service.commit('q1')).rejects.toThrow('npm test');
    expect(commit).not.toHaveBeenCalled();
  });

  it('says how the project\'s checks stand when a build without commits finishes', async () => {
    const test = { id: 'test' as const, command: 'npm test' };
    const { run } = await setup([passes], queue(), {
      gates: async () => [{ gate: test, passed: false, output: 'FAILED src/old.test.ts::was broken' }],
      checkpoint: points(), changes: async () => [{ path: 'src/t1.ts', diff: '+x' }],
    });
    expect((await run()).gateNote).toContain('no worse than before');
  });

  it('holds a passing task back when the review finds a problem, or when no review can be had', async () => {
    const review = vi.fn(async () => ({ verdict: 'changes' as const, summary: 'Not optional.', problems: ['src/t1.ts requires the field.'], model: 'small', costUsd: 0 }));
    const held = await setup([passes], queue({ reviewer: worker }), { review });
    const parked = await held.run();
    expect(parked.state).toBe('parked');
    expect(parked.tasks[0]).toMatchObject({ state: 'needs-look', review: { verdict: 'changes' } });
    expect(parked.tasks[0]!.reason).toContain('src/t1.ts requires the field.');

    const absent = await setup([passes], queue({ reviewer: worker }), { review: async () => { throw new Error('offline'); } });
    expect((await absent.run()).tasks[0]).toMatchObject({ state: 'needs-look', review: { verdict: 'unavailable' }, reason: expect.stringContaining('nobody has judged') });
  });

  const second: RoleRun = { agent: 'claude', execution: 'cli', route: 'direct', model: 'other' };
  const passing = (model: string) => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model, costUsd: 0 });

  it('asks the backup reviewer when the first one cannot be had', async () => {
    const review = vi.fn(async (_work: unknown, role: RoleRun) => { if (role.model === 'other') throw new Error('memory short'); return passing('small'); });
    const { run } = await setup([passes], queue({ reviewer: second, backupReviewer: worker }), { review });
    const done = await run();
    expect(done.tasks[0]).toMatchObject({ state: 'passed', review: { verdict: 'pass', model: 'small' } });
    expect(review.mock.calls.map((call) => call[1].model)).toEqual(['other', 'small']);
  });

  it('has a second reader judge work the rescue model wrote, and listens to it', async () => {
    const review = vi.fn(async (_work: unknown, role: RoleRun) => (role.model === 'other'
      ? { verdict: 'changes' as const, summary: 'Missing case.', problems: ['src/t1.ts forgets empty lists.'], model: 'other', costUsd: 0 }
      : passing('big')));
    const { run } = await setup([fails, fails, passes], queue({ reviewer: cloud, rescue: cloud, takeoverReviewer: second, maxHelpUsd: null }), { review, advise });
    const done = await run();
    expect(done.tasks[0]).toMatchObject({ state: 'needs-look', review: { verdict: 'changes', model: 'other' } });
    expect(review.mock.calls.map((call) => call[1].model)).toEqual(['big', 'other']);
  });

  it('asks no second reader about work the Worker wrote, and keeps the first review when the second cannot be had', async () => {
    const review = vi.fn(async (_work: unknown, role: RoleRun) => { if (role.model === 'other') throw new Error('offline'); return passing('big'); });
    const own = await setup([passes], queue({ reviewer: cloud, rescue: cloud, takeoverReviewer: second, maxHelpUsd: null }), { review });
    await own.run();
    expect(review).toHaveBeenCalledTimes(1);

    const taken = await setup([fails, fails, passes], queue({ reviewer: cloud, rescue: cloud, takeoverReviewer: second, maxHelpUsd: null }), { review, advise });
    expect((await taken.run()).tasks[0]).toMatchObject({ state: 'passed', review: { verdict: 'pass', model: 'big' } });
  });

  it('overnight, sets a failing task aside with what depends on it, and carries on with the rest', async () => {
    const tasks = [task('t1', ['src/a.ts']), task('t2', ['src/a.ts']), task('t3', ['src/c.ts'])];
    const restore = vi.fn(async () => undefined);
    const { run, asked } = await setup([fails, passes], queue({ unattended: true }, tasks), { checkpoint: async () => ({ ref: 'before', untracked: [], createdAt: 'now' }), restore });
    const done = await run();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(done.tasks[0]).toMatchObject({ checkpoint: null, reason: expect.stringContaining('put back') });
    expect(done.tasks.map((item) => item.state)).toEqual(['set-aside', 'set-aside', 'passed']);
    expect(done.tasks[1]!.reason).toContain('Task t1');
    expect(done.state).toBe('parked');
    expect(done.currentTaskId).toBeNull();
    expect(asked()).toHaveLength(2);
  });

  it('leaves a paused task alone, and counts a task Auto gave up on as a failed try', async () => {
    let looks = 0;
    const paused = await setup([passes]);
    paused.auto.isRunning.mockImplementation(() => looks < 5);
    paused.auto.status.mockImplementation(() => (++looks < 4 ? { ...passes, phase: 'waiting-for-you', waitReason: null } : passes) as typeof passes);
    expect((await paused.run()).tasks[0]!.state).toBe('passed');
    expect(paused.auto.stop).not.toHaveBeenCalled();

    const stuck = await setup([{ ...fails, phase: 'waiting-for-you', waitReason: 'repeated-failure', waitDetail: 'The same failure three times.' } as typeof fails]);
    stuck.auto.isRunning.mockImplementation(() => true);
    const parked = await stuck.run();
    expect(parked.tasks[0]).toMatchObject({ state: 'parked', reason: 'The same failure three times.' });
    expect(stuck.auto.stop).toHaveBeenCalledWith('conv1');
  });

  const objects = async () => ({ verdict: 'changes' as const, summary: 's', problems: ['src/t1.ts requires the field.'], model: 'small', costUsd: 0 });
  /** Saved points that count up, so a test can say which one was restored. */
  const points = () => { let saved = 0; return async () => ({ ref: `ref${++saved}`, untracked: [], createdAt: 'now' }); };

  it('overnight, keeps work that passed its check when the review objects, and holds only what builds on it', async () => {
    const restore = vi.fn(async () => undefined);
    let reviews = 0;
    const { run, service, settle } = await setup([passes], queue({ unattended: true, reviewer: worker }, [task('t1', ['src/a.ts']), task('t2', ['src/a.ts']), task('t3', ['src/c.ts'])]), {
      review: async () => (++reviews <= 2 ? objects() : { verdict: 'pass', summary: 'ok', problems: [], model: 'small', costUsd: 0 }),
      checkpoint: points(), restore, changes: async () => [{ path: 'src/a.ts', diff: '+x' }],
    });
    const done = await run();
    expect(done.tasks.map((item) => item.state)).toEqual(['needs-look', 'set-aside', 'passed']);
    expect(restore).not.toHaveBeenCalled();
    await expect(service.skip('q1', 't1')).rejects.toThrow('Accept them or undo them');

    const accepted = await service.accept('q1', 't1');
    expect(accepted.tasks.map((item) => item.state)).toEqual(['passed', 'pending', 'passed']);
    expect(accepted.state).toBe('paused');
    await service.approve('q1', 1);
    expect((await settle()).state).toBe('finished');
  });

  it('goes back to the version that passed when a later try breaks it', async () => {
    const restore = vi.fn(async (_project: string, _point: { ref: string }) => undefined);
    const { run } = await setup([passes, fails], queue({ reviewer: worker }), { review: objects, checkpoint: points(), restore, changes: async () => [{ path: 'src/t1.ts', diff: '+x' }] });
    const done = await run();
    // ref1 is before the task, ref2 the version that passed, ref3 the broken later try that is kept aside.
    expect(restore.mock.calls.map((call) => call[1].ref)).toEqual(['ref2']);
    expect(done.tasks[0]).toMatchObject({ state: 'needs-look', checkpoint: { ref: 'ref1' }, savedWork: { from: { ref: 'ref2' }, to: { ref: 'ref3' } } });
  });

  it('keeps a copy of work it puts back, and brings it back without overwriting later changes', async () => {
    let changed = ['src/t1.ts', 'src/other.ts'];
    const restoreFiles = vi.fn(async () => undefined);
    const { run, service } = await setup([fails], queue({ unattended: true }), {
      checkpoint: points(), restore: async () => { changed = []; }, restoreFiles, changes: async () => changed.map((file) => ({ path: file, diff: '' })),
    });
    const done = await run();
    expect(done.tasks[0]).toMatchObject({ state: 'set-aside', savedWork: { to: { ref: 'ref2' }, files: ['src/t1.ts', 'src/other.ts'] } });
    // Someone edits one of those files before asking for the attempt.
    changed = ['src/other.ts'];
    const back = await service.bringBack('q1', 't1');
    expect(restoreFiles).toHaveBeenCalledWith('p1', expect.objectContaining({ ref: 'ref2' }), ['src/t1.ts']);
    expect(back.tasks[0]).toMatchObject({ state: 'needs-look', savedWork: null, checkpoint: { ref: 'ref1' } });
    expect(back.tasks[0]!.reason).toContain('src/other.ts');
  });

  it('never puts work back when no copy of it can be made', async () => {
    let saved = 0;
    const restore = vi.fn(async () => undefined);
    const { run } = await setup([fails], queue({ unattended: true }), { checkpoint: async () => (++saved === 1 ? { ref: 'before', untracked: [], createdAt: 'now' } : null), restore });
    expect((await run()).tasks[0]).toMatchObject({ state: 'set-aside', reason: expect.stringContaining('left in place') });
    expect(restore).not.toHaveBeenCalled();
  });

  it('does not pay for a review when nothing changed', async () => {
    const review = vi.fn(async () => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model: 'big', costUsd: 0.1 }));
    const { run } = await setup([passes], queue({ reviewer: cloud }), { review, checkpoint: points(), changes: async () => [] });
    expect((await run()).tasks[0]).toMatchObject({ state: 'passed', review: null, reason: expect.stringContaining('nothing to review') });
    expect(review).not.toHaveBeenCalled();
  });

  it('runs a test-only task itself, and calls a model only when it fails, with what the check printed', async () => {
    const suite = { ...task('t1'), instructions: 'Run the entire Django test suite and fix any regression.' };
    const marked = { ...task('t2'), onlyCheck: true };
    let looks = 0;
    const { run, asked } = await setup([passes], queue({}, [suite, marked]), { check: async () => (++looks === 1 ? { passed: true, output: 'ok' } : { passed: false, output: 'AssertionError: 3 != 4' }) });
    const done = await run();
    expect(done.tasks.map((item) => item.state)).toEqual(['passed', 'passed']);
    expect(done.tasks[0]!.checkNote).toContain('no model was needed');
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.prompt).toContain('AssertionError: 3 != 4');
  });

  it('shows what it is waiting on, and lets a slow review be skipped', async () => {
    let started = '';
    const cancel = vi.fn();
    const { service, state, settle } = await setup([passes], queue({ reviewer: cloud }), {
      cancel, review: (work) => { work.onConversation?.('review1'); started = 'review1'; return new Promise(() => undefined); },
    });
    await service.approve('q1', 1);
    await vi.waitFor(() => expect(started).toBe('review1'), { timeout: 10_000 });
    expect((await state()).tasks[0]!.busyWith).toMatchObject({ kind: 'review', label: 'big is reviewing the changes' });
    await service.skipReview('q1');
    const done = await settle();
    expect(done.tasks[0]).toMatchObject({ state: 'passed', busyWith: null, review: { verdict: 'unavailable', summary: 'Skipped by you.' } });
    expect(cancel).toHaveBeenCalledWith('review1');
    await expect(service.skipReview('q1')).rejects.toThrow('no review');
  });

  it('carries on with cloud help for as long as it is needed when no limit is set', async () => {
    const review = vi.fn(async () => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model: 'big', costUsd: 500 }));
    const { run, asked } = await setup([fails, fails, passes, passes, passes], queue({ reviewer: cloud, rescue: cloud, maxHelpUsd: null }, [task('t1'), task('t2')]), { advise, review });
    const done = await run();
    expect(done.state).toBe('finished');
    expect(review).toHaveBeenCalledTimes(2);
    expect(done.helpUsd).toBeGreaterThan(1_000);
    // The takeover is given no limit of its own.
    expect(asked()[2]).toMatchObject({ agent: 'codex', maxCostUsd: 0 });
  });

  it('will not run on its own, or undo, when no copy of the project can be made', async () => {
    const alone = await setup([passes], queue({ unattended: true }), { checkpoint: async () => null });
    const parked = await alone.run();
    expect(parked.tasks[0]).toMatchObject({ state: 'parked', reason: expect.stringContaining('No saved copy') });
    expect(alone.asked()).toHaveLength(0);

    let saved = 0;
    const restore = vi.fn(async () => undefined);
    const watched = await setup([passes], queue(), { checkpoint: async () => (++saved === 1 ? { ref: 'before', untracked: [], createdAt: 'now' } : null), restore });
    await watched.run();
    await expect(watched.service.undo('q1', 't1')).rejects.toThrow('nothing was undone');
    expect(restore).not.toHaveBeenCalled();
  });

  it('refuses outside tools that publish, and uses only reading ones with nobody there', () => {
    const guard = new BuildGuard();
    guard.set('watched', { unattended: false, checkCommand: '' });
    guard.set('alone', { unattended: true, checkCommand: '' });
    for (const tool of ['mcp_server_publish_release', 'mcp_github_push_files', 'mcp_host_deploy', 'mcp_github_merge_pull_request']) expect(guard.judge('watched', tool, {})?.decision).toBe('deny');
    expect(guard.judge('watched', 'mcp_design_set_fill', {})).toBeNull();
    expect(guard.judge('alone', 'mcp_design_set_fill', {})?.decision).toBe('deny');
    for (const tool of ['mcp_github_get_release', 'mcp_github_list_commits', 'mcp_playwright_browser_click']) expect(guard.judge('alone', tool, {})).toBeNull();
  });

  it('keeps half of the cloud limit back from reviews, for tasks that get stuck', async () => {
    const review = vi.fn(async () => ({ verdict: 'pass' as const, summary: 'ok', problems: [], model: 'big', costUsd: 0.3 }));
    const { run } = await setup([passes], queue({ reviewer: cloud, rescue: cloud, maxHelpUsd: 1 }, [task('t1'), task('t2'), task('t3')]), { review });
    const done = await run();
    expect(review).toHaveBeenCalledTimes(2);
    expect(review.mock.calls.map((call) => (call as unknown as [unknown, unknown, number])[2]).map((value) => value.toFixed(2))).toEqual(['0.50', '0.20']);
    expect(done.reviewUsd).toBeCloseTo(0.6);
    expect(done.tasks[2]!.review).toMatchObject({ verdict: 'unavailable' });
  });

  it('looks for circling sooner while help can still follow, and not once the helper is working', async () => {
    const rules: Array<{ trying?: boolean; helped?: boolean }> = [];
    const { run } = await setup([fails, fails, passes], queue({ rescue: cloud, maxHelpUsd: 5 }), { advise, guard: (_id, value) => { if (value.trying) rules.push(value); } });
    await run();
    expect(rules.map((value) => value.helped)).toEqual([true, true, false]);

    const guard = new BuildGuard();
    guard.set('c', { unattended: false, checkCommand: 'npm test', trying: true, helped: true });
    for (let edit = 1; edit < EDITS_BEFORE_HELP; edit += 1) guard.noteEdit('c', 'a.ts');
    expect(guard.stuck('c')).toBeNull();
    guard.noteEdit('c', 'a.ts');
    expect(guard.stuck('c')).toContain(`${EDITS_BEFORE_HELP} times`);

    const progress = new CheckProgress();
    const failure = { exitCode: 1, stdout: 'FAIL a.test.js' };
    const see = () => progress.observe('run_command', { command: 'npm test' }, failure, SAME_FAILURES_BEFORE_HELP).kind;
    expect([see(), see(), see()]).toEqual(['ok', 'warn', 'stuck']);
  });

  it('ends a try that goes round in circles on one file, and gets cloud advice', async () => {
    const guard = new BuildGuard();
    const looping = new Set<string>();
    const { run, auto, asked } = await setup([fails, passes], queue({ rescue: cloud, maxHelpUsd: 1 }), {
      guard: (id, rules) => guard.set(id, rules),
      stuck: (id) => guard.stuck(id),
      check: async () => ({ passed: false, output: 'Unable to find the field' }),
      advise,
    });
    const started = auto.start.getMockImplementation()!;
    // The first try never ends by itself: it only rewrites the same test file, as the real run did.
    auto.start.mockImplementationOnce(async (input: unknown) => {
      await started(input);
      const id = (input as { conversationId: string }).conversationId;
      looping.add(id);
      for (let edit = 0; edit < EDITS_BEFORE_STUCK; edit += 1) guard.noteEdit(id, 'src/SettingsView.test.jsx');
    });
    auto.isRunning.mockImplementation((id: string) => looping.has(id));
    auto.stop.mockImplementation(async (id: string) => { looping.delete(id); return null; });
    const done = await run();
    expect(auto.stop).toHaveBeenCalledWith('conv1');
    expect(asked()[1]!.prompt).toContain('Rename it in both places.');
    expect(done.tasks[0]).toMatchObject({ state: 'passed', help: [{ kind: 'advice' }] });
  });

  it('takes a try that was only polishing finished work as passed', async () => {
    let live = true;
    const { run, auto } = await setup([passes], queue(), { stuck: () => 'it changed a file 10 times', check: async () => ({ passed: true, output: 'ok' }) });
    auto.isRunning.mockImplementation(() => live);
    auto.stop.mockImplementation(async () => { live = false; return null; });
    expect((await run()).tasks[0]!.state).toBe('passed');
  });

  it('gives a build approved without help the helpers and the branch chosen now', async () => {
    let branch = 'main';
    const { service, run, settle, asked } = await setup([fails, passes], queue({ apiConnection: undefined }), {
      advise, startBranch: async () => { branch = 'kai/build-old'; return { branch }; }, currentBranch: async () => branch,
    });
    expect((await run()).state).toBe('parked');
    await service.configure('q1', { ...cloud, model: 'other', reviewer: null, rescue: cloud, maxHelpUsd: 1, ownBranch: 'Old build' });
    await service.approve('q1', 1);
    const done = await settle();
    expect(done).toMatchObject({ state: 'finished', branch: 'kai/build-old', settings: { agent: 'codex', model: 'other', rescue: { model: 'big' } } });
    expect(asked().at(-1)).toMatchObject({ agent: 'codex', model: 'other' });
  });

  it('stops everything when a commit appears during a task', async () => {
    const heads = ['aaa', 'bbb'];
    const { run } = await setup([passes], queue({ unattended: true }, [task('t1'), task('t2')]), { head: async () => heads.shift() ?? 'bbb' });
    const done = await run();
    expect(done.state).toBe('parked');
    expect(done.tasks[0]!.reason).toContain('A commit appeared');
    expect(done.tasks[1]!.state).toBe('pending');
  });

  it('gives the Worker one more try with what a review found, even without a helper', async () => {
    const verdicts = [{ verdict: 'changes' as const, problems: ['src/t1.ts requires the field.'] }, { verdict: 'pass' as const, problems: [] }];
    const { run, asked } = await setup([passes], queue({ reviewer: worker }), { review: async () => ({ ...verdicts.shift()!, summary: 's', model: 'small', costUsd: 0 }) });
    expect((await run()).tasks[0]!.state).toBe('passed');
    expect(asked()[1]!.prompt).toContain('src/t1.ts requires the field.');
  });

  it('will not run a check that publishes', async () => {
    const { service } = await setup([passes], queue({}, [{ ...task('t1'), checkCommand: 'npm test && git push' }]));
    await expect(service.approve('q1', 1)).rejects.toThrow('would publish');
  });

  it('notes a check that proves nothing', async () => {
    const { run } = await setup([passes], queue(), { check: async () => ({ passed: true, output: 'ok' }) });
    expect((await run()).tasks[0]!.checkNote).toContain('already passed');
  });

  it('undoes a task together with those built after it, and skips or retries with a change', async () => {
    let saved = 0;
    const restore = vi.fn(async () => undefined);
    const { run, service, settle, asked } = await setup([passes, passes, fails, passes], queue({}, [task('t1'), task('t2'), task('t3')]), {
      checkpoint: async () => ({ ref: `ref${++saved}`, untracked: [], createdAt: 'now' }),
      restore,
      changes: async () => [{ path: 'src/a.ts', diff: '+x' }],
    });
    await run();
    const undone = await service.undo('q1', 't2');
    expect(restore).toHaveBeenCalledWith('p1', expect.objectContaining({ ref: 'ref2' }));
    expect(undone.tasks.map((item) => item.state)).toEqual(['passed', 'undone', 'undone']);
    const skipped = await service.skip('q1', 't2');
    expect(skipped.tasks[1]!.state).toBe('skipped');
    await service.retry('q1', 't3', 1, { check: 'npm run other', note: 'Use the new name.' });
    const done = await settle();
    expect(done.state).toBe('finished');
    expect(done.tasks[2]).toMatchObject({ state: 'passed', checkCommand: 'npm run other' });
    expect(asked().at(-1)!.prompt).toContain('Use the new name.');
  });

  it('works on its own branch, and will not go on from another', async () => {
    let branch = 'main';
    const { service, state, run } = await setup([fails], queue({ ownBranch: 'Add a field' }), {
      startBranch: async () => { branch = 'kai/build-add-a-field'; return { branch }; },
      currentBranch: async () => branch,
    });
    expect((await run()).branch).toBe('kai/build-add-a-field');
    branch = 'main';
    await expect(service.approve('q1', 1)).rejects.toThrow('Switch back');
    expect((await state()).state).toBe('parked');
  });
});

describe('the build rules', () => {
  const guard = new BuildGuard();
  guard.set('watched', { unattended: false, checkCommand: 'npm test' });
  guard.set('alone', { unattended: true, checkCommand: 'npm test' });
  const judge = (id: string, command: string, tool = 'run_command') => guard.judge(id, tool, { command })?.decision ?? null;

  it('refuses publishing whoever is watching, through any tool that can do it', () => {
    for (const id of ['watched', 'alone']) {
      expect(judge(id, 'git push')).toBe('deny');
      expect(judge(id, 'git commit -am x', 'mcp_kai_terminal_terminal_run')).toBe('deny');
      expect(guard.judge(id, 'mcp_kai_terminal_terminal_write', { input: 'git push\r' })?.decision).toBe('deny');
      expect(guard.judge(id, 'mcp_github_create_pull_request', {})?.decision).toBe('deny');
      expect(guard.judge(id, 'task', { prompt: 'x' })?.decision).toBe('deny');
    }
    expect(guard.judge('watched', 'mcp_github_list_commits', {})).toBeNull();
  });

  it('notices going in circles only while a try is under way', () => {
    const tries = new BuildGuard();
    tries.set('c', { unattended: false, checkCommand: 'npm test', trying: true });
    for (let edit = 1; edit < EDITS_BEFORE_STUCK; edit += 1) tries.noteEdit('c', 'a.ts');
    tries.noteEdit('c', 'b.ts');
    expect(tries.stuck('c')).toBeNull();
    notifyRepeatDetected('c');
    expect(tries.stuck('c')).toContain('same paragraph');
    // A new try starts clean, and a chat after the try is left to the person.
    tries.set('c', { unattended: false, checkCommand: 'npm test', trying: true });
    expect(tries.stuck('c')).toBeNull();
    tries.set('c', { unattended: false, checkCommand: 'npm test' });
    for (let edit = 0; edit < EDITS_BEFORE_STUCK * 2; edit += 1) tries.noteEdit('c', 'a.ts');
    notifyRepeatDetected('c');
    tries.stick('c', 'anything');
    expect(tries.stuck('c')).toBeNull();
  });

  it('asks before destroying when someone is there, refuses when nobody is, and leaves other runs alone', () => {
    expect(judge('watched', 'rm -rf src')).toBe('ask');
    expect(judge('alone', 'rm -rf src')).toBe('deny');
    // A folder a tool rebuilds by itself is not destroying anything.
    expect(judge('watched', 'rm -rf dist')).toBeNull();
    // The task's own check runs without being asked about; other commands are left to the ordinary permissions.
    expect(judge('watched', 'npm test')).toBe('allow');
    expect(judge('watched', 'npm install')).toBeNull();
    expect(judge('alone', 'npm test')).toBe('allow');
    expect(guard.judge('alone', 'ask_user', {})?.decision).toBe('deny');
    expect(judge('elsewhere', 'git push')).toBeNull();
  });
});

describe('what a task’s Worker is told', () => {
  const brief = '# Due dates\n\nAn optional date.\n\n## Included\n\n- Parse --due in the command line\n\n## Not included\n\n- Saving between runs\n\n## How we will know it works\n\n- node src/cli.js prints the date';

  it('cuts the brief to background, puts the task after it, and names the files it may change', () => {
    const told = workerPrompt({ title: 'Store the date', instructions: `Add a due field.${BRIEF_MARK}${brief}`, allowedFiles: ['src/tasks.js', 'test/tasks.test.js'] });
    expect(told).toContain('An optional date.');
    expect(told).toContain('Saving between runs');
    expect(told).not.toContain('Parse --due');
    expect(told).not.toContain('node src/cli.js');
    expect(told.indexOf('Add a due field.')).toBeGreaterThan(told.indexOf('Saving between runs'));
    expect(told).toContain('only these files: src/tasks.js, test/tasks.test.js.');
    expect(told).toContain('covers this task only');
  });

  it('leaves a task that came with no brief as it was written', () => {
    expect(workerPrompt({ title: 'Tidy', instructions: 'Tidy up.', allowedFiles: ['a.ts'] })).toBe('Tidy up.');
  });

  it('tells the reviewer what KAI noticed', () => {
    const evidence = { brief: 'b', task: { title: 't', instructions: 'i' }, diff: [], check: { command: 'npm test', passed: true, output: '' } };
    expect(reviewPrompt({ ...evidence, notes: ['A test may have been weakened.'] })).toContain('- A test may have been weakened.');
    expect(reviewPrompt(evidence)).not.toContain('What KAI noticed');
  });
});

describe('a test that changed during a build', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });
  const changed = 'test/a.test.js: an expected value changed.';

  async function build(settings: Partial<TaskQueue['settings']>, ports: Partial<TaskQueuePorts> = {}) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-engine-'));
    directories.push(directory);
    const auto = {
      start: vi.fn(async (_input: unknown) => undefined),
      isRunning: () => false,
      status: () => ({ phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null, costUsd: 0, testChanges: [changed] }),
      stop: async () => null,
    };
    let conversations = 0;
    const service = new DesktopTaskQueue(directory, { auto: auto as never, createConversation: async () => ({ id: `conv${++conversations}` }), pollMs: 2, ...ports });
    await service.save(queue(settings));
    await service.approve('q1', 1);
    await vi.waitFor(async () => expect((await service.read('p1', 's1'))!.state).not.toBe('running'), { timeout: 10_000 });
    return { done: (await service.read('p1', 's1'))!, auto, service };
  }

  it('is left to the reviewer, who is told about it, and passes when the reviewer accepts it', async () => {
    const review = vi.fn(async (_work: { notes?: string[] }) => ({ verdict: 'pass' as const, summary: 'Asked for.', problems: [], model: 'big', costUsd: 0 }));
    const { done, auto } = await build({ reviewer: cloud }, { review });
    expect(auto.start.mock.calls[0]![0]).toMatchObject({ deferTestReview: true });
    expect(review.mock.calls[0]![0].notes).toEqual([expect.stringContaining(changed)]);
    expect(done.tasks[0]).toMatchObject({ state: 'passed', reason: 'A test was changed, and the review accepted it.' });
  });

  it('waits for the person to accept it when nobody else judged it, without stalling the build', async () => {
    const alone = await build({});
    expect(alone.done.state).toBe('parked');
    expect(alone.done.tasks[0]).toMatchObject({ state: 'needs-look', reason: expect.stringContaining(changed) });
    expect((await alone.service.accept('q1', 't1')).tasks[0]!.state).toBe('passed');

    const unavailable = await build({ reviewer: cloud, unattended: true }, { review: async () => { throw new Error('offline'); }, checkpoint: async () => ({ ref: 'before', untracked: [], createdAt: 'now' }), changes: async () => [{ path: 'test/a.test.js', diff: '+x' }] });
    expect(unavailable.done.tasks[0]!.state).toBe('needs-look');
  });
});

describe('the build helper', () => {
  const work = { projectId: 'p1', ownerWindowId: 1, task: { title: 'Add it', instructions: `Add the field.${BRIEF_MARK}# Brief: optional field` }, changes: [], check: { command: 'npm test', passed: true, output: 'ok' } };

  it('reads only, gives one chance to fix an unreadable reply, and adds up what it cost', async () => {
    const replies = ['no idea', '{"verdict":"pass","summary":"Matches the brief.","problems":[]}'];
    const ask = vi.fn(async (_request: AgentRunRequest) => ({ status: 'completed' as const, output: replies.shift()!, costUsd: 0.01 }));
    const helper = buildHelper({ createConversation: async () => 'c1', ask });
    const review = await helper.review(work, cloud, 0.5);
    expect(review).toMatchObject({ verdict: 'pass', model: 'big', costUsd: 0.02 });
    expect(ask.mock.calls[0]![0]).toMatchObject({ autonomy: 'plan', maxCostUsd: 0.5, model: 'big' });
    expect(ask.mock.calls[0]![0].prompt).toContain('# Brief: optional field');
    expect(ask.mock.calls[1]![0].toolRoundLimit).toBe(1);
  });
});
