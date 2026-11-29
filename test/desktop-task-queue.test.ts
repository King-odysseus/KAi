import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseIpcInput, type TaskQueue } from '@kai/contracts';
import { DesktopTaskQueue } from '../apps/desktop/src/main/task-queue';

const settings = { agent: 'claude', execution: 'cli', route: 'direct', autonomy: 'autoEdit' } as const;
const task = (id: string) => ({ id, title: `Task ${id}`, instructions: `Do ${id}`, allowedFiles: ['src/a.ts'], checkCommand: 'npm test', state: 'pending' as const, reason: null, conversationId: null });
const makeQueue = (id = 'q1', tasks = [task('t1')], source = 'lead1'): TaskQueue => ({ schemaVersion: 1, id, projectId: 'p1', sourceConversationId: source, state: 'draft', settings, tasks, currentTaskId: null, updatedAt: new Date().toISOString() });
const passing = { phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null };
const failed = { phase: 'finished', checkStatus: 'unknown', message: 'Finished, not verified', waitDetail: null };

describe('desktop task queue', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });

  async function setup(ends: Array<typeof passing> = [passing], queue = makeQueue()) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-queue-'));
    directories.push(directory);
    const running = new Set<string>();
    let started = 0;
    const auto = {
      start: vi.fn(async (_input: unknown, _owner: number) => { started += 1; }),
      isRunning: vi.fn((id: string) => running.has(id)),
      status: vi.fn(() => ends[Math.min(started, ends.length) - 1]),
      stop: vi.fn(async (id: string) => { running.delete(id); return null; }),
    };
    let conversations = 0;
    const service = new DesktopTaskQueue(directory, { auto: auto as never, createConversation: async () => ({ id: `conv${++conversations}` }), pollMs: 5 });
    await service.save(queue);
    const state = async () => (await service.read('p1', 'lead1'))!;
    return { directory, service, auto, running, state };
  }

  it('runs each task in its own conversation, with its scope and Auto’s own limits', async () => {
    const { service, auto, state } = await setup([passing, passing], makeQueue('q1', [task('t1'), task('t2')]));
    await service.approve('q1', 7);
    await vi.waitFor(async () => expect((await state()).state).toBe('finished'));
    expect(auto.start).toHaveBeenCalledTimes(2);
    expect(auto.start.mock.calls.map((call) => (call[0] as { conversationId: string }).conversationId)).toEqual(['conv1', 'conv2']);
    expect(auto.start.mock.calls[0]![0]).toMatchObject({ taskScope: { allowedFiles: ['src/a.ts'], checkCommand: 'npm test' }, apiFallback: false, maxHours: 12, maxRepeatedFailures: 3 });
    expect((await state()).tasks.map((item) => item.state)).toEqual(['passed', 'passed']);
    // No tab is opened, so the person stays where they started the queue.
    expect(auto.start.mock.calls[0]![2 as never]).toEqual({ opened: true });
  });

  it('parks without a passing check, then continues from that task and keeps the earlier pass', async () => {
    const { service, auto, state } = await setup([passing, failed, passing], makeQueue('q1', [task('t1'), task('t2')]));
    await service.approve('q1', 1);
    await vi.waitFor(async () => expect((await state()).state).toBe('parked'));
    expect((await state()).tasks[1]).toMatchObject({ state: 'parked', reason: 'Finished, not verified' });
    // Saved again unchanged, as the screen does on approval: the pass is kept.
    await service.save(await state());
    await service.approve('q1', 1);
    await vi.waitFor(async () => expect((await state()).state).toBe('finished'));
    expect(auto.start).toHaveBeenCalledTimes(3);
  });

  it('asks for a passed task again once it has been changed', async () => {
    const { service, state } = await setup();
    await service.approve('q1', 1);
    await vi.waitFor(async () => expect((await state()).state).toBe('finished'));
    const edited = await state();
    await service.save({ ...edited, tasks: [{ ...edited.tasks[0]!, instructions: 'Do something else' }] });
    expect(await state()).toMatchObject({ state: 'draft', tasks: [{ state: 'pending' }] });
  });

  it('stays stopped, and starts nothing further, once the person stops it', async () => {
    const { service, auto, running, state } = await setup([passing], makeQueue('q1', [task('t1'), task('t2')]));
    auto.start.mockImplementation(async (input: unknown) => { running.add((input as { conversationId: string }).conversationId); });
    await service.approve('q1', 1);
    await vi.waitFor(() => expect(auto.start).toHaveBeenCalledTimes(1));
    await expect(service.save(await state())).rejects.toThrow('Stop the task queue');
    await service.stop('q1');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(auto.stop).toHaveBeenCalledWith('conv1');
    expect(auto.start).toHaveBeenCalledTimes(1);
    expect(await state()).toMatchObject({ state: 'parked', tasks: [{ state: 'parked', reason: 'Stopped by you.' }, { state: 'pending' }] });
  });

  it('refuses a second queue in the same project while one runs', async () => {
    const { service, auto, running } = await setup();
    auto.start.mockImplementation(async (input: unknown) => { running.add((input as { conversationId: string }).conversationId); });
    await service.save(makeQueue('q2', [task('t1')], 'lead2'));
    await service.approve('q1', 1);
    await expect(service.approve('q1', 1)).rejects.toThrow('already running');
    await expect(service.approve('q2', 1)).rejects.toThrow('Another task queue');
    await service.stop('q1');
  });

  it('parks a queue left running by a closed app, and refuses approval without checks', async () => {
    const { directory, service } = await setup();
    await mkdir(path.join(directory, 'p1'), { recursive: true });
    await writeFile(path.join(directory, 'p1', 'lead9.json'), JSON.stringify({ ...makeQueue('q9', [{ ...task('t1'), state: 'running' as const }], 'lead9'), state: 'running', currentTaskId: 't1' }));
    expect((await service.read('p1', 'lead9'))?.state).toBe('parked');
    await service.save(makeQueue('q3', [{ ...task('t1'), checkCommand: '' }], 'lead3'));
    await expect(service.approve('q3', 1)).rejects.toThrow('needs a check command');
  });

  it('takes a new pace while it is running', async () => {
    const { service, auto, running, state } = await setup([passing, passing], { ...makeQueue('q1', [task('t1'), task('t2')]), settings: { ...settings, pauseBetween: true } });
    const counted = auto.start.getMockImplementation()!;
    auto.start.mockImplementationOnce(async (input: unknown, owner: number) => { await counted(input, owner); running.add((input as { conversationId: string }).conversationId); });
    await service.approve('q1', 1);
    await vi.waitFor(() => expect(running.size).toBe(1), { timeout: 10_000 });
    await service.setPace('q1', { pauseBetween: false, autonomy: 'autoEdit' });
    running.clear();
    await vi.waitFor(async () => expect((await state()).state).toBe('finished'), { timeout: 10_000 });
    expect((await state()).settings.pauseBetween).toBe(false);
  });

  it('rejects extra IPC fields', () => {
    expect(() => parseIpcInput('task-queue:approve', { queueId: 'q', extra: true })).toThrow();
  });
});
