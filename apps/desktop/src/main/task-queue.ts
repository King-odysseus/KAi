import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { autoStartInputSchema, taskQueueSchema, type TaskQueue, type TaskQueueTask } from '@kai/contracts';
import type { DesktopAutoSession } from './auto-session';
import { replaceFile } from './replace-file';

export interface TaskQueuePorts {
  auto: Pick<DesktopAutoSession, 'start' | 'status' | 'stop' | 'isRunning'>;
  createConversation(projectId: string, title: string): Promise<{ id: string }>;
  now?(): string;
  /** How often a running task is looked at. */
  pollMs?: number;
}

/** The one live loop of a queue. Stopping or replacing it makes the old loop give up at its next step. */
interface LiveRun {
  projectId: string;
  conversationId: string | null;
  stopped: boolean;
  /** A pace chosen while the loop is going; it applies from the next point the loop looks. */
  pace?: Pace;
}

type Pace = Pick<TaskQueue['settings'], 'pauseBetween' | 'autonomy'>;

const RESTARTED = 'KAI closed while this task was running. Approve the queue again to continue.';
const STOPPED = 'Stopped by you.';

/**
 * The Lead's plan as a queue of small tasks, approved once and worked through by Auto one at a time. KAI decides a task
 * is done: only a finished run with a passing check moves on, and anything else parks the queue with the reason.
 */
export class DesktopTaskQueue {
  private readonly live = new Map<string, LiveRun>();
  /** Writes happen in the order they were asked for, so a stop can never be overwritten by a step already on its way. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly directory: string, private readonly ports: TaskQueuePorts) {}

  async read(projectId: string, sourceConversationId: string): Promise<TaskQueue | null> {
    await this.writing;
    const queue = await this.load(projectId, sourceConversationId);
    if (queue?.state !== 'running' || this.live.has(queue.id)) return queue;
    // The loop may have finished between that read and this check, so look again once its writes are in.
    await this.writing;
    const latest = await this.load(projectId, sourceConversationId);
    return latest?.state === 'running' && !this.live.has(latest.id) ? this.park(latest, RESTARTED) : latest;
  }

  /** Saving always leaves a draft that needs approval. A task that passed, and has not changed since, stays passed. */
  async save(input: TaskQueue): Promise<TaskQueue> {
    const queue = taskQueueSchema.parse(input);
    await this.writing;
    const prior = await this.load(queue.projectId, queue.sourceConversationId);
    if (prior && this.live.has(prior.id)) throw new Error('Stop the task queue before changing it.');
    const before = new Map((prior?.tasks ?? []).map((task) => [task.id, task]));
    const saved: TaskQueue = {
      ...queue,
      state: 'draft',
      currentTaskId: null,
      tasks: queue.tasks.map((task) => {
        const old = before.get(task.id);
        return old?.state === 'passed' && sameWork(old, task) ? old : { ...task, state: 'pending', reason: null, conversationId: null };
      }),
      updatedAt: this.now(),
    };
    await this.write(saved);
    return saved;
  }

  async approve(queueId: string, ownerWindowId: number): Promise<TaskQueue> {
    await this.writing;
    const queue = await this.find(queueId);
    if (!queue) throw new Error('Task queue was not found.');
    const missing = queue.tasks.find((task) => !task.checkCommand.trim());
    if (missing) throw new Error(`“${missing.title}” needs a check command before the queue can start.`);
    if (queue.tasks.every((task) => task.state === 'passed')) throw new Error('Every task in this queue has already passed.');
    // Checked and claimed without waiting in between, so two approvals cannot both start.
    if (this.live.has(queue.id)) throw new Error('This task queue is already running.');
    if ([...this.live.values()].some((run) => run.projectId === queue.projectId)) {
      throw new Error('Another task queue is running in this project. Stop it or wait for it to finish.');
    }
    const run: LiveRun = { projectId: queue.projectId, conversationId: null, stopped: false };
    this.live.set(queue.id, run);
    const started: TaskQueue = {
      ...queue,
      state: 'running',
      currentTaskId: null,
      tasks: queue.tasks.map((task) => (task.state === 'passed' ? task : { ...task, state: 'pending', reason: null })),
      updatedAt: this.now(),
    };
    try {
      await this.write(started);
    } catch (error) {
      this.live.delete(queue.id);
      throw error;
    }
    void this.advance(started, ownerWindowId, run)
      .catch(async (error: unknown) => {
        const latest = await this.find(queue.id);
        if (latest && !run.stopped) await this.park(latest, error instanceof Error ? error.message : String(error));
      })
      .catch(() => undefined)
      .finally(() => { if (this.live.get(queue.id) === run) this.live.delete(queue.id); });
    return started;
  }

  /** Changes how much the queue does on its own, whether or not it is running now. */
  async setPace(queueId: string, pace: Pace): Promise<TaskQueue | null> {
    const run = this.live.get(queueId);
    // The loop owns a running queue's file, so it is told and writes the change itself.
    if (run) run.pace = pace;
    await this.writing;
    const queue = await this.find(queueId);
    if (!queue || run) return queue;
    const next: TaskQueue = { ...queue, settings: { ...queue.settings, ...pace }, updatedAt: this.now() };
    await this.write(next);
    return next;
  }

  async stop(queueId: string): Promise<TaskQueue | null> {
    const run = this.live.get(queueId);
    if (run) {
      run.stopped = true;
      this.live.delete(queueId);
      if (run.conversationId) await this.ports.auto.stop(run.conversationId);
    }
    await this.writing;
    const queue = await this.find(queueId);
    if (!queue || (!run && queue.state !== 'running')) return queue;
    return this.park(queue, STOPPED);
  }

  private async advance(initial: TaskQueue, ownerWindowId: number, run: LiveRun): Promise<void> {
    let queue = initial;
    const change = async (taskId: string, patch: Partial<TaskQueueTask>, currentTaskId: string | null = taskId): Promise<void> => {
      // Nothing is written for a stopped run. The check and the write are queued together.
      if (run.stopped) return;
      queue = { ...queue, currentTaskId, tasks: queue.tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task)), updatedAt: this.now() };
      await this.write(queue);
    };

    for (const { id } of initial.tasks) {
      const task = queue.tasks.find((item) => item.id === id)!;
      if (task.state === 'passed') continue;
      if (run.stopped) return;
      // Each task starts in a conversation of its own, so it carries only what it needs.
      const conversation = await this.ports.createConversation(queue.projectId, task.title);
      if (run.stopped) return;
      run.conversationId = conversation.id;
      await change(task.id, { state: 'running', reason: null, conversationId: conversation.id });
      if (run.stopped) return;
      if (run.pace) queue = { ...queue, settings: { ...queue.settings, ...run.pace } };
      const { pauseBetween: _pause, ...runSettings } = queue.settings;
      await this.ports.auto.start(autoStartInputSchema.parse({
        ...runSettings,
        projectId: queue.projectId,
        conversationId: conversation.id,
        prompt: task.instructions,
        checkCommand: task.checkCommand,
        // A queue never moves to another provider by itself.
        apiFallback: false,
        taskScope: { allowedFiles: task.allowedFiles, checkCommand: task.checkCommand },
      }), ownerWindowId,
      // No tab of its own: the screen that started the queue shows progress, and each task can be opened from there.
      { opened: true });
      // A stop that arrived while Auto was starting found nothing to stop, so it is passed on now.
      if (run.stopped) { await this.ports.auto.stop(conversation.id); return; }

      let waiting: string | null = null;
      while (this.ports.auto.isRunning(conversation.id)) {
        const status = this.ports.auto.status(conversation.id);
        const next = status?.phase === 'waiting-for-you' ? reasonText(`Waiting for you: ${status.waitDetail || status.message}`) : null;
        if (next !== waiting) {
          waiting = next;
          await change(task.id, { reason: next });
        }
        await new Promise((resolve) => setTimeout(resolve, this.ports.pollMs ?? 300));
        if (run.stopped) return;
      }

      const status = this.ports.auto.status(conversation.id);
      if (run.stopped) return;
      if (status?.phase !== 'finished' || status.checkStatus !== 'passing') {
        await this.park(queue, status?.waitDetail || status?.message || 'Auto ended without a passing check.');
        return;
      }
      await change(task.id, { state: 'passed', reason: null }, null);
      if (run.pace) queue = { ...queue, settings: { ...queue.settings, ...run.pace } };
      if (queue.settings.pauseBetween && !run.stopped && queue.tasks.some((item) => item.state !== 'passed')) {
        await this.write({ ...queue, state: 'paused', currentTaskId: null, updatedAt: this.now() });
        return;
      }
    }
    if (!run.stopped) await this.write({ ...queue, state: 'finished', currentTaskId: null, updatedAt: this.now() });
  }

  private async park(queue: TaskQueue, reason: string): Promise<TaskQueue> {
    const taskId = queue.currentTaskId ?? queue.tasks.find((task) => task.state !== 'passed')?.id;
    const parked: TaskQueue = {
      ...queue,
      state: 'parked',
      currentTaskId: taskId ?? null,
      tasks: queue.tasks.map((task) => (task.id === taskId ? { ...task, state: 'parked', reason: reasonText(reason) } : task)),
      updatedAt: this.now(),
    };
    await this.write(parked);
    return parked;
  }

  private now(): string { return this.ports.now?.() ?? new Date().toISOString(); }

  private file(projectId: string, sourceId: string): string {
    // Dots are encoded too, so an id can never name a folder above this one.
    const safe = (value: string): string => encodeURIComponent(value).replace(/\./g, '%2E');
    return path.join(this.directory, safe(projectId), `${safe(sourceId)}.json`);
  }

  private async load(projectId: string, sourceId: string): Promise<TaskQueue | null> {
    try {
      return taskQueueSchema.parse(JSON.parse(await fs.readFile(this.file(projectId, sourceId), 'utf8')));
    } catch {
      return null;
    }
  }

  private async find(id: string): Promise<TaskQueue | null> {
    for (const project of await fs.readdir(this.directory).catch(() => [])) {
      for (const file of await fs.readdir(path.join(this.directory, project)).catch(() => [])) {
        if (!file.endsWith('.json')) continue;
        const queue = await this.load(decodeURIComponent(project), decodeURIComponent(file.slice(0, -'.json'.length)));
        if (queue?.id === id) return queue;
      }
    }
    return null;
  }

  private write(queue: TaskQueue): Promise<void> {
    const next = this.writing.then(async () => {
      const file = this.file(queue.projectId, queue.sourceConversationId);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(queue, null, 2), 'utf8');
      await replaceFile(temporary, file);
    });
    this.writing = next.catch(() => undefined);
    return next;
  }
}

const reasonText = (reason: string): string => reason.slice(0, 2_000);

function sameWork(left: TaskQueueTask, right: TaskQueueTask): boolean {
  return left.instructions === right.instructions && left.checkCommand === right.checkCommand
    && left.allowedFiles.join('\n') === right.allowedFiles.join('\n');
}
