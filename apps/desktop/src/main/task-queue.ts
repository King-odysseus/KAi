import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { autoStartInputSchema, taskQueueSchema, type RoleRun, type TaskHelp, type TaskQueue, type TaskQueueTask, type TaskReview } from '@kai/contracts';
import type { DesktopAutoSession } from './auto-session';
import { buildCommandRisk } from './build-safety';
import { replaceFile } from './replace-file';
import { BRIEF_MARK, workerPrompt } from './build-helper';
import { changesScreens } from './app-check';
import { compareGates, failureNames, gateSummary, type GateRun } from './build-gates';
import { changeConcerns, concernSummary, isGeneratedFile } from './change-concerns';
import type { Excerpt } from './crew-excerpts';
import { taskSymbolNames } from './task-symbols';

type Checkpoint = NonNullable<TaskQueueTask['checkpoint']>;

/** What a second model is given to judge a task, or to find a way past it. */
export interface TaskWork {
  projectId: string;
  ownerWindowId: number;
  task: { title: string; instructions: string };
  changes: Array<{ path: string; diff: string }>;
  check: { command: string; passed: boolean; output: string };
  /** Things KAI saw that a reviewer should weigh. */
  notes?: string[];
  /** Told the conversation a call runs in, so that it can be stopped. */
  onConversation?(conversationId: string): void;
}

export interface TaskQueuePorts {
  auto: Pick<DesktopAutoSession, 'start' | 'status' | 'stop' | 'isRunning'>;
  /** A conversation for one try at a task. Its runs are build runs: they may never commit, push or deploy. */
  createConversation(projectId: string, title: string, queueId: string): Promise<{ id: string }>;
  /** Reads the first lines of allowed files for an own-hardware API worker. */
  excerpts?(projectId: string, files: readonly string[], role: RoleRun): Promise<Excerpt[]>;
  /** Finds definitions for names in a task for an own-hardware API worker. */
  symbols?(projectId: string, names: readonly string[], role: RoleRun): Promise<string>;
  /** Holds a task's conversation to the build rules, and says whether anyone is there to answer it. */
  guard?(conversationId: string, rules: { unattended: boolean; checkCommand: string; trying?: boolean; helped?: boolean }): void;
  /** Ends the run in a conversation, such as a review nobody is waiting for any more. */
  cancel?(conversationId: string): void;
  /** Why the try in a conversation is going round in circles, when it is. */
  stuck?(conversationId: string): string | null;
  /** Runs a task's check. */
  check?(projectId: string, command: string): Promise<{ passed: boolean; output: string }>;
  /** Runs the project's own tests, type check and lint, whichever it has. */
  gates?(projectId: string): Promise<GateRun[]>;
  /** What a model that can see makes of the app's screens. Null when nobody can look. Advice only: it blocks nothing. */
  screens?(projectId: string): Promise<string | null>;
  checkpoint?(projectId: string): Promise<Checkpoint | null>;
  restore?(projectId: string, checkpoint: Checkpoint): Promise<void>;
  /** Puts only the named files back to how they were at a checkpoint. */
  restoreFiles?(projectId: string, checkpoint: Checkpoint, files: string[]): Promise<void>;
  changes?(projectId: string, checkpoint: Checkpoint): Promise<Array<{ path: string; diff: string }>>;
  /** Moves the project to a new branch for a build; no branch, with the reason, when it cannot. */
  startBranch?(projectId: string, name: string): Promise<{ branch: string | null; note?: string }>;
  /** The branch the project is on now. */
  currentBranch?(projectId: string): Promise<string | null>;
  /** The current commit, so one made during a task is noticed. */
  head?(projectId: string): Promise<string | null>;
  review?(work: TaskWork, role: RoleRun, budgetUsd: number): Promise<TaskReview & { costUsd: number | null }>;
  advise?(work: TaskWork & { failure: string; problems: string[] }, role: RoleRun, budgetUsd: number): Promise<{ diagnosis: string; approach: string; suspect: NonNullable<TaskHelp['suspect']>; model: string; costUsd: number | null }>;
  /** Files with uncommitted changes. */
  dirty?(projectId: string): Promise<string[]>;
  commit?(projectId: string, branch: string, files: string[], message: string): Promise<{ hash: string } | { note: string }>;
  /** How long a stopped or skipped call is given to say what it cost. */
  settleMs?: number;
  now?(): string;
  /** How often a running task is looked at. */
  pollMs?: number;
}

/** The one live loop of a queue. Stopping or replacing it makes the old loop give up at its next step. */
interface LiveRun {
  projectId: string;
  conversationId: string | null;
  stopped: boolean;
  /** Settles when the loop has ended. */
  done?: Promise<void>;
  /** A pace chosen while the loop is going; it applies from the next point the loop looks. */
  pace?: Pace;
  /** Set while a review is being waited for: stops waiting. */
  skipReview?: () => void;
}

type Pace = Pick<TaskQueue['settings'], 'pauseBetween' | 'autonomy' | 'unattended' | 'autoCommit'>;
type Workers = Pick<TaskQueue['settings'], 'agent' | 'execution' | 'route' | 'model' | 'apiConnection' | 'reviewer' | 'rescue' | 'backupReviewer' | 'takeoverReviewer' | 'maxHelpUsd' | 'ownBranch'>;

/** How one try at a task ended. */
type Attempt =
  | { passed: true; output: string; costUsd: number }
  | { passed: false; reason: string; costUsd: number };

/** What a reviewer said and cost. `failed` marks a review that was asked for and could not be had. */
type Reviewed = { review: TaskReview; costUsd: number | null; failed?: boolean };

const RESTARTED = 'KAI closed while this task was running. Approve the queue again to continue.';
const STOPPED = 'Stopped by you.';
const PASSED_BEFORE = 'This check already passed before any work was done, so passing it cannot show that the task was done.';
const RAN_BY_KAI = 'KAI ran this check itself and it passed, so no model was needed.';
const NOTHING_CHANGED = 'Nothing needed changing, so there was nothing to review.';
const YOURS = 'Yours to write.';
const NOT_YET = 'Not there yet.';
const TEST_CHANGE_ACCEPTED = 'A test was changed, and the review accepted it.';
const TEST_CHANGE_UNJUDGED = 'The check passes, but a test was changed and no review judged it.';
const REVIEW_FAILED = 'The check passes, but the review could not be had, so nobody has judged this change.';
const NOT_PROVEN = 'The check passed before the work was done and no test was added or changed, so nothing shows the task was done.';
const CONCERNS_FOUND = 'KAI found changes the task did not ask for.';
const GATES_OK = 'The project’s own checks are no worse than before the build.';
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?)\/|[._-](?:test|spec)\.[a-z]+$|(?:^|\/)tests?(?:_[^/]*)?\.py$|_test\.(?:go|py)$/i;
/** A task written as nothing but running a suite, from a plan made before tasks could say so. */
const RUNS_A_SUITE = /^\s*run the (?:entire|full|whole)\b[^.]{0,80}?\b(?:suite|tests)\b/i;
const COMMITTED = 'A commit appeared while this task ran. Builds never commit, so check Git before going on.';
const DEFAULT_HELP_USD = 1;
const MAX_SAVED_FILES = 2_000;
/** The most one Auto run can be given as its own limit. The build's limit may be higher. */
const MOST_FOR_ONE_RUN_USD = 10_000;
const NO_COPY = 'No saved copy of the project could be made (it may be too large without Git), so this cannot run on its own: nothing could be undone. Use Git in this project, or watch the build.';
/** The most of the cloud limit that reviews may use. The rest is there for a task that gets stuck. */
const REVIEW_SHARE = 0.5;
const REVIEWS_SPENT = 'Not reviewed: the part of the cloud limit for reviews is used up. The rest is kept for tasks that get stuck.';

/**
 * A list of small tasks, approved once and worked through by Auto one at a time. KAI decides a task is done: the check
 * has to pass, and a second model may have to agree. A task that fails gets cloud advice, then is handed to the helper,
 * and only then waits for the person, or is set aside when nobody is there.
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
        return old?.state === 'passed' && sameWork(old, task) ? old : { ...fresh(task), checkpoint: null, conversationId: null };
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
    if (queue.tasks.every(settled)) throw new Error('Every task in this queue has already passed.');
    if (queue.tasks.every(finished)) throw new Error('Accept, retry or undo the task that needs your look first.');
    // KAI runs a check itself, so a check is held to the same rule as everything else in a build.
    const publishes = queue.tasks.find((task) => !settled(task) && buildCommandRisk(task.checkCommand));
    if (publishes) throw new Error(`The check for “${publishes.title}” would publish, commit or destroy something. Change it before the queue can start.`);
    // Checked and claimed without waiting in between, so two approvals cannot both start.
    if (this.live.has(queue.id)) throw new Error('This task queue is already running.');
    if ([...this.live.values()].some((run) => run.projectId === queue.projectId)) {
      throw new Error('Another task queue is running in this project. Stop it or wait for it to finish.');
    }
    const run: LiveRun = { projectId: queue.projectId, conversationId: null, stopped: false };
    this.live.set(queue.id, run);
    let branch: Pick<TaskQueue, 'branch' | 'branchNote'>;
    try {
      branch = await this.branchFor(queue);
    } catch (error) {
      this.live.delete(queue.id);
      throw error;
    }
    const started: TaskQueue = {
      ...queue,
      ...branch,
      state: 'running',
      currentTaskId: null,
      // An undone task starts from the files as they are now; a failed one keeps the point it can be undone to.
      tasks: queue.tasks.map((task) => (finished(task) ? task : { ...fresh(task), checkpoint: task.state === 'undone' ? null : task.checkpoint ?? null })),
      updatedAt: this.now(),
    };
    try {
      await this.write(started);
    } catch (error) {
      this.live.delete(queue.id);
      throw error;
    }
    run.done = this.advance(started, ownerWindowId, run)
      .catch(async (error: unknown) => {
        const latest = await this.find(queue.id);
        if (latest && !run.stopped) await this.park(latest, error instanceof Error ? error.message : String(error));
      })
      .catch(() => undefined)
      .finally(() => { if (this.live.get(queue.id) === run) this.live.delete(queue.id); });
    return started;
  }

  /** The branch a build works on: made the first time, and required every time after. */
  private async branchFor(queue: TaskQueue): Promise<Pick<TaskQueue, 'branch' | 'branchNote'>> {
    if (queue.branch) {
      const current = await this.ports.currentBranch?.(queue.projectId);
      if (current !== undefined && current !== queue.branch) throw new Error(`This build works on the branch ${queue.branch}. Switch back to it before going on.`);
      return { branch: queue.branch, branchNote: null };
    }
    if (!queue.settings.ownBranch || !this.ports.startBranch) return {};
    const made = await this.ports.startBranch(queue.projectId, queue.settings.ownBranch);
    return { branch: made.branch, branchNote: made.branch ? null : (made.note ?? 'No branch could be made.').slice(0, 500) };
  }

  /**
   * Changes who works on a queue and who helps, before it goes on. A queue approved by an earlier KAI gets the help
   * and the branch it never had.
   */
  async configure(queueId: string, next: Workers): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    // The last Worker's model and connection must not carry over to a different one.
    const { model: _model, apiConnection: _connection, ...kept } = queue.settings;
    const saved: TaskQueue = { ...queue, settings: { ...kept, ...next, ownBranch: kept.ownBranch ?? next.ownBranch }, updatedAt: this.now() };
    await this.write(saved);
    return saved;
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
      if (run.conversationId) {
        await this.ports.auto.stop(run.conversationId);
        // A review or advice call is not Auto's, so it is ended on its own.
        this.ports.cancel?.(run.conversationId);
      }
      run.skipReview?.();
      // The loop gets a moment to record what the stopped call cost, so that stopping does not write over it.
      await Promise.race([run.done, delay((this.ports.settleMs ?? 2_000) + 500)]);
    }
    await this.writing;
    const queue = await this.find(queueId);
    if (!queue || (!run && queue.state !== 'running')) return queue;
    return this.park(queue, STOPPED);
  }

  /** The person stops waiting for the review under way. The task is judged by its check alone. */
  async skipReview(queueId: string): Promise<void> {
    const skip = this.live.get(queueId)?.skipReview;
    if (!skip) throw new Error('There is no review running.');
    skip();
  }

  /** Tries a task again, with its check or its instructions altered if the person asked for that. */
  async retry(queueId: string, taskId: string, ownerWindowId: number, change: { check?: string; note?: string } = {}): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const task = queue.tasks.find((item) => item.id === taskId);
    if (!task) throw new Error('That task is not in this build.');
    if (task.state === 'passed') throw new Error('That task has already passed. Undo it first to do it again.');
    // Work sent back carries why it was held, or the next try would not know.
    const held = task.state === 'needs-look';
    const found = held && task.review?.problems.length ? `A review found these problems. Fix them:\n- ${task.review.problems.join('\n- ')}`
      : held && task.reason?.startsWith(TEST_CHANGE_UNJUDGED) ? `Your last try was not accepted. Put the test back unless the task asks for the change. ${task.reason}` : '';
    const note = [change.note, found].filter(Boolean).join('\n\n');
    await this.write(this.with(queue, taskId, {
      state: 'pending',
      ...(change.check ? { checkCommand: change.check } : {}),
      ...(note ? { instructions: `${note}\n\n${task.instructions}`.slice(0, 20_000) } : {}),
      // An undone task starts from the files as they are now.
      ...(task.state === 'undone' ? { checkpoint: null } : {}),
    }));
    return this.approve(queueId, ownerWindowId);
  }

  /** The person leaves a task out. */
  async skip(queueId: string, taskId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    if (queue.tasks.find((task) => task.id === taskId)?.state === 'needs-look') throw new Error('That task’s changes are in your files. Accept them or undo them.');
    return this.rest(this.with(queue, taskId, { state: 'skipped', reason: 'Skipped by you.' }));
  }

  /** The person takes work the review objected to. Tasks that were waiting for it can run. */
  async accept(queueId: string, taskId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const task = queue.tasks.find((item) => item.id === taskId);
    if (task?.state !== 'needs-look') throw new Error('Only a task that needs your look can be accepted.');
    const committed = queue.settings.autoCommit ? await this.commitTask(queue, task) : {};
    const next = this.with(queue, taskId, { state: 'passed', reason: 'Accepted by you.', ...committed });
    return this.rest({ ...next, tasks: next.tasks.map((item) => (item.state === 'set-aside' && item.reason?.startsWith(waitsFor(task)) ? { ...item, state: 'pending', reason: null } : item)) });
  }

  /** Commits, as one commit, the work of every task that passed and is not committed yet. */
  async commit(queueId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const ready = queue.tasks.filter((task) => task.state === 'passed' && !task.commit && task.changedFiles?.length);
    if (!ready.length) throw new Error('There is nothing from this build left to commit.');
    const files = new Set(ready.flatMap((task) => task.changedFiles ?? []));
    const held = queue.tasks.find((task) => task.state !== 'passed' && task.state !== 'undone' && task.changedFiles?.some((file) => files.has(file)));
    if (held) throw new Error(`“${held.title}” has not passed and changed the same files. Accept it or undo it first.`);
    const title = ready.length === 1 ? ready[0]!.title : queue.settings.ownBranch ?? 'KAI build';
    const body = ready.length === 1 ? `Built with KAI. Check: ${ready[0]!.checkCommand}` : `Built with KAI.\n\n${ready.map((task) => `- ${task.title}`).join('\n')}`;
    // What was already uncommitted before the build's first task is the person's own.
    const own = queue.tasks.find((task) => task.dirtyBefore)?.dirtyBefore;
    const result = await this.commitWork(queue, [...files], own, `${title.slice(0, 200)}\n\n${body}`);
    if (!result.commit) throw new Error(result.commitNote ?? 'Nothing was committed.');
    const ids = new Set(ready.map((task) => task.id));
    return this.rest({ ...queue, tasks: queue.tasks.map((task) => (ids.has(task.id) ? { ...task, ...result } : task)) });
  }

  /** The person takes a task to write themselves. The files as they are now are kept, to compare against. */
  async claim(queueId: string, taskId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const task = queue.tasks.find((item) => item.id === taskId);
    if (!task || task.state === 'passed') throw new Error('That task cannot be taken: it has passed, or is not in this build.');
    const checkpoint = task.checkpoint ?? await this.ports.checkpoint?.(queue.projectId) ?? null;
    if (!checkpoint) throw new Error('A copy of the project could not be made, so your change could not be compared.');
    const dirtyBefore = task.checkpoint ? task.dirtyBefore : await this.ports.dirty?.(queue.projectId).catch(() => undefined);
    return this.rest(this.with(queue, taskId, { state: 'parked', reason: `${YOURS} Change ${task.allowedFiles.join(', ') || 'what the task describes'}, then ask for your work to be checked.`.slice(0, 2_000), checkpoint, dirtyBefore }));
  }

  /** Checks and reviews what the person wrote for a task they took. */
  async judge(queueId: string, taskId: string, ownerWindowId: number): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const task = queue.tasks.find((item) => item.id === taskId);
    if (!task?.checkpoint || !task.reason?.startsWith(YOURS) && !task.reason?.startsWith(NOT_YET)) throw new Error('Take the task first, then ask for your work to be checked.');
    const check = await this.ports.check?.(queue.projectId, task.checkCommand);
    if (!check?.passed) {
      return this.rest(this.with(queue, taskId, { reason: reasonText(`${NOT_YET} The check does not pass: ${(check?.output ?? 'it could not be run.').slice(-1_500)}`) }));
    }
    const changes = await this.ports.changes?.(queue.projectId, task.checkpoint) ?? [];
    const changedFiles = changes.map((item) => item.path).slice(0, 200);
    if (!changes.length) return this.rest(this.with(queue, taskId, { reason: `${NOT_YET} Nothing has been changed since you took the task.` }));
    const reviewer = queue.settings.reviewer;
    let review: TaskReview | null = null;
    let cost = 0;
    if (reviewer && this.ports.review && this.canSpend(queue)) {
      const answer = await this.ports.review({ projectId: queue.projectId, ownerWindowId, task, changes, check: { command: task.checkCommand, passed: true, output: check.output } }, reviewer, this.budget(queue))
        .catch((error: unknown) => ({ verdict: 'unavailable' as const, summary: `The review could not be run: ${message(error)}`.slice(0, 2_000), problems: [], model: nameOf(reviewer), costUsd: costOf(error) }));
      const { costUsd, ...said } = answer;
      review = said;
      cost = costUsd ?? 0;
    }
    const spent = { helpUsd: (queue.helpUsd ?? 0) + cost, reviewUsd: (queue.reviewUsd ?? 0) + cost };
    if (review?.verdict === 'changes') {
      return this.rest({ ...this.with(queue, taskId, { review, changedFiles, reason: reasonText(`${NOT_YET} The check passes, but the review suggests: ${review.problems.join(' ')}`) }), ...spent });
    }
    const passed = this.with(queue, taskId, { state: 'passed', reason: 'Written by you.', review, changedFiles });
    const committed = queue.settings.autoCommit ? await this.commitTask(passed, passed.tasks.find((item) => item.id === taskId)!) : {};
    return this.rest({ ...this.with(passed, taskId, committed), ...spent });
  }

  /** What one task has changed so far. */
  async changesOf(queueId: string, taskId: string): Promise<TaskWork['changes']> {
    const queue = await this.find(queueId);
    const task = queue?.tasks.find((item) => item.id === taskId);
    return queue && task?.checkpoint ? await this.ports.changes?.(queue.projectId, task.checkpoint) ?? [] : [];
  }

  /** Brings back work that was put back. A file changed since then is left as it is now. */
  async bringBack(queueId: string, taskId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const task = queue.tasks.find((item) => item.id === taskId);
    const saved = task?.savedWork;
    if (!task || !saved || !this.ports.restoreFiles || !this.ports.changes) throw new Error('No work was saved for this task.');
    const since = new Set((await this.ports.changes(queue.projectId, saved.from)).map((change) => change.path));
    const ready = saved.files.filter((file) => !since.has(file));
    const left = saved.files.filter((file) => since.has(file));
    if (!ready.length) throw new Error('Every file in that work has been changed since, so nothing was brought back.');
    await this.ports.restoreFiles(queue.projectId, saved.to, ready);
    const kept = left.length ? ` Left as they are, because they changed since: ${left.join(', ')}.` : '';
    const states = new Map(saved.tasks.map((item) => [item.id, item.state]));
    return this.rest({
      ...queue,
      tasks: queue.tasks.map((item) => {
        const state = states.get(item.id);
        if (!state) return item;
        if (item.id !== taskId) return { ...item, state, reason: null };
        return { ...item, state, reason: reasonText(`Brought back. Check it before you rely on it.${kept}`), checkpoint: item.checkpoint ?? saved.from, changedFiles: ready.slice(0, 200), savedWork: null };
      }),
    });
  }

  /** Saves a queue the person has changed, in the state that says what happens next. */
  private async rest(queue: TaskQueue): Promise<TaskQueue> {
    const state = queue.tasks.every(settled) ? 'finished' : queue.tasks.some((task) => task.state === 'pending') ? 'paused' : 'parked';
    const saved: TaskQueue = { ...queue, state, currentTaskId: null, updatedAt: this.now() };
    await this.write(saved);
    return saved;
  }

  /** A copy of the files as they are, so that putting them back loses nothing. Null when no copy can be made. */
  private async copyOf(projectId: string, from: Checkpoint, tasks: Array<Pick<TaskQueueTask, 'id' | 'state'>>): Promise<NonNullable<TaskQueueTask['savedWork']> | null> {
    const to = await this.ports.checkpoint?.(projectId) ?? null;
    if (!to) return null;
    const files = (await this.ports.changes?.(projectId, from) ?? []).map((change) => change.path);
    // A list that could not hold every file would bring only some of them back, which is not a copy.
    if (files.length > MAX_SAVED_FILES) return null;
    return { from, to, files, tasks: tasks.map(({ id, state }) => ({ id, state })) };
  }

  /**
   * Puts the files back to how they were before a task. Later tasks were built on top of it, so what they changed goes
   * too, and they are marked as undone with it.
   */
  async undo(queueId: string, taskId: string): Promise<TaskQueue> {
    const queue = await this.idle(queueId);
    const at = queue.tasks.findIndex((task) => task.id === taskId);
    const task = queue.tasks[at];
    if (!task?.checkpoint || !this.ports.restore) throw new Error('There is no saved point to undo this task to.');
    const affected = (item: TaskQueueTask, index: number): boolean => index === at || (index > at && item.state !== 'pending');
    const savedWork = await this.copyOf(queue.projectId, task.checkpoint, queue.tasks.filter(affected));
    if (!savedWork && this.ports.checkpoint) throw new Error('A copy of the files as they are now could not be made, so nothing was undone.');
    await this.ports.restore(queue.projectId, task.checkpoint);
    const saved: TaskQueue = {
      ...queue,
      state: 'parked',
      currentTaskId: taskId,
      tasks: queue.tasks.map((item, index) => {
        if (!affected(item, index)) return item;
        return {
          ...item, state: 'undone', changedFiles: [], commit: null,
          commitNote: item.commit ? `Commit ${item.commit.hash} is still in Git. Undoing it is not committed.` : null,
          reason: index === at ? 'Undone by you.' : `Undone with “${task.title}”, which it was built on.`,
          // Kept on the task that was undone; bringing it back restores the later ones with it.
          savedWork: index === at ? savedWork : null,
        };
      }),
      updatedAt: this.now(),
    };
    await this.write(saved);
    return saved;
  }

  private async advance(initial: TaskQueue, ownerWindowId: number, run: LiveRun): Promise<void> {
    let queue = initial;
    const change = async (taskId: string, patch: Partial<TaskQueueTask>, currentTaskId: string | null = taskId, extra: Partial<TaskQueue> = {}): Promise<void> => {
      // Nothing is written for a stopped run. The check and the write are queued together.
      if (run.stopped) return;
      queue = { ...this.with(queue, taskId, patch), ...extra, currentTaskId };
      await this.write(queue);
    };
    const applyPace = (): void => { if (run.pace) queue = { ...queue, settings: { ...queue.settings, ...run.pace } }; };

    // How the project stands before anything changes, so that what the build breaks can be told from what was broken.
    const untouched = initial.tasks.find((task) => task.state === 'pending');
    if (this.ports.gates && !queue.gatesBefore && untouched && initial.tasks.every((task) => !task.checkpoint && task.state !== 'passed')) {
      await change(untouched.id, { state: 'running', busyWith: this.busy('check', 'Running the project’s own checks as they are now') });
      const before = await this.ports.gates(queue.projectId).catch(() => null);
      if (run.stopped) return;
      await change(untouched.id, { state: 'pending', busyWith: null }, null, before ? { gatesBefore: namesOnly(before) } : {});
    }

    for (const [index, { id }] of initial.tasks.entries()) {
      const first = queue.tasks.find((item) => item.id === id)!;
      if (finished(first)) continue;
      if (run.stopped) return;
      applyPace();

      // A task on the same files as an earlier one that is missing or not yet accepted would be built on it.
      const blocker = queue.tasks.slice(0, index).find((item) => (item.state === 'needs-look' || (queue.settings.unattended && item.state === 'set-aside')) && overlaps(item, first));
      if (blocker) {
        await change(id, { state: 'set-aside', reason: `${waitsFor(blocker)}${blocker.state === 'needs-look' ? 'needs your look' : 'was set aside'}.` }, null);
        continue;
      }

      const checkpoint = first.checkpoint ?? await this.ports.checkpoint?.(queue.projectId) ?? null;
      // Looked at only before the task's first try: later, its own changes would count as someone else's.
      if (!first.checkpoint) {
        const dirty = await this.ports.dirty?.(queue.projectId).catch(() => undefined);
        queue = this.with(queue, id, { dirtyBefore: dirty && dirty.length <= 5_000 ? dirty : undefined });
      }
      const checkOnly = first.onlyCheck ?? RUNS_A_SUITE.test(first.instructions);
      const began = Date.parse(this.now());
      const paidBefore = queue.helpUsd ?? 0;
      /** What this task has taken so far, added to what earlier tries took. */
      const taken = (): Pick<TaskQueueTask, 'seconds' | 'costUsd'> => ({
        seconds: (first.seconds ?? 0) + Math.max(0, Math.round((Date.parse(this.now()) - began) / 1_000) || 0),
        costUsd: (first.costUsd ?? 0) + Math.max(0, (queue.helpUsd ?? 0) - paidBefore),
      });
      // Only before any work: on a later try the check may pass because of what an earlier one left behind. A task that
      // is nothing but its check is run every time.
      const looks = checkOnly || !first.checkpoint;
      if (looks) await change(id, { state: 'running', reason: null, checkpoint, busyWith: this.busy('check', 'Running the check') });
      const before = looks ? await this.ports.check?.(queue.projectId, first.checkCommand) : undefined;
      if (run.stopped) return;
      if (checkOnly && before?.passed) {
        await change(id, { state: 'passed', reason: null, busyWith: null, checkNote: RAN_BY_KAI, attempts: 0, help: [], review: null, ...taken() }, null);
        if (await this.pausedAfterPass(queue, run)) return;
        applyPace();
        continue;
      }
      await change(id, { state: 'running', reason: null, busyWith: null, checkpoint, checkNote: before?.passed ? PASSED_BEFORE : null, attempts: 0, help: [], review: null });
      if (!checkpoint && this.ports.checkpoint && queue.settings.unattended) {
        if (!run.stopped) await this.park(queue, NO_COPY);
        return;
      }

      // A check-only task that failed is given what it printed, which is the thing to fix.
      let advice = checkOnly && before ? `\n\nThe check failed. Fix the cause. The end of what it printed:\n${before.output.slice(-3_000)}` : '';
      let lastReason = '';
      let problems: string[] = [];
      let passed = false;
      /** The files as they were after a try whose check passed but whose review objected. */
      let held: { checkpoint: Checkpoint | null; review: TaskReview } | null = null;
      let lastCheckPassed = false;
      /** Changes to tests that could make a check weaker, kept across tries because the files are. */
      const testChanges = new Set<string>();
      /** Why a try that passed its check still needs the person, when it does. */
      let doubt: string | null = null;
      // First try, then one with advice, then the helper does it. Without a helper there is one try.
      for (let attempt = 0; attempt < 3 && !passed; attempt += 1) {
        const task = (): TaskQueueTask => queue.tasks.find((item) => item.id === id)!;
        const rescue = queue.settings.rescue ?? null;
        let worker: RoleRun | null = null;

        if (attempt > 0 && (!rescue || !this.canSpend(queue))) {
          // Without help, only a review's findings are worth one more try: they say exactly what to change.
          if (attempt > 1 || !problems.length) break;
          advice = `\n\nA review of your last try found problems. Fix them:\n- ${problems.join('\n- ')}`;
        } else if (attempt > 0 && rescue) {
          if (attempt === 1) {
            if (!this.ports.advise) break;
            await change(id, { reason: 'The check did not pass.', busyWith: this.busy('advice', `${nameOf(rescue)} is working out a new approach`) });
            try {
              const answer = await this.ports.advise({ ...await this.work(queue, task(), checkpoint, ownerWindowId, lastReason), failure: lastReason, problems }, rescue, this.budget(queue));
              advice = `\n\nAn earlier try did not pass.\nWhat went wrong: ${answer.diagnosis}\nDo it this way: ${answer.approach}`;
              await change(id, { reason: null, busyWith: null, help: [...task().help ?? [], { kind: 'advice', model: answer.model, summary: `${answer.diagnosis}\n${answer.approach}`.slice(0, 2_000), suspect: answer.suspect, costUsd: answer.costUsd }] }, id, { helpUsd: (queue.helpUsd ?? 0) + (answer.costUsd ?? 0) });
            } catch (error) {
              if (run.stopped) { await this.charge(queue.id, costOf(error), false); return; }
              await change(id, { busyWith: null, reason: `Cloud advice was not available: ${message(error)}`.slice(0, 2_000) }, id, { helpUsd: (queue.helpUsd ?? 0) + (costOf(error) ?? 0) });
              continue;
            }
          } else {
            worker = rescue;
            await change(id, { help: [...task().help ?? [], { kind: 'takeover', model: nameOf(rescue), summary: 'Took over the task after it failed twice.', suspect: null, costUsd: null }] });
          }
        }
        if (run.stopped) return;
        applyPace();

        const head = await this.ports.head?.(queue.projectId) ?? null;
        const currentTask = task();
        const role: RoleRun = worker ?? { agent: queue.settings.agent, execution: queue.settings.execution, route: queue.settings.route, ...(queue.settings.model ? { model: queue.settings.model } : {}), ...(queue.settings.apiConnection ? { apiConnection: queue.settings.apiConnection } : {}) };
        const excerpts = attempt === 0 && !worker && currentTask.allowedFiles.length && this.ports.excerpts
          ? await this.ports.excerpts(queue.projectId, currentTask.allowedFiles, role).catch(() => [])
          : [];
        const names = taskSymbolNames(currentTask.title, currentTask.instructions);
        const symbols = attempt === 0 && !worker && names.length && this.ports.symbols
          ? await this.ports.symbols(queue.projectId, names, role).catch(() => '')
          : '';
        const result = await this.attempt(queue, currentTask, worker, workerPrompt(currentTask, excerpts, advice, 20_000, symbols), ownerWindowId, run, change);
        // Once the try is over, anything typed into its conversation has someone there to answer for it.
        if (task().conversationId) this.ports.guard?.(task().conversationId!, { unattended: false, checkCommand: task().checkCommand });
        if (!result || run.stopped) {
          if (worker) await this.charge(queue.id, this.ports.auto.status(task().conversationId ?? '')?.costUsd, false);
          return;
        }
        if (head && (await this.ports.head?.(queue.projectId) ?? head) !== head) {
          await this.park(queue, COMMITTED);
          return;
        }
        if (worker) {
          // What the helper's own run cost counts against the limit too.
          const help = [...task().help ?? []];
          const last = help.at(-1);
          if (last?.kind === 'takeover') help[help.length - 1] = { ...last, costUsd: result.costUsd };
          await change(id, { help }, id, { helpUsd: (queue.helpUsd ?? 0) + result.costUsd });
        }
        for (const note of this.ports.auto.status(task().conversationId ?? '')?.testChanges ?? []) testChanges.add(note);
        // A type check or a build writes files of its own (tsconfig.tsbuildinfo): they are not the task's work, and a review
        // that read them as it stopped the task on lines nobody wrote.
        const changes = (checkpoint ? await this.ports.changes?.(queue.projectId, checkpoint) ?? [] : []).filter((item) => !isGeneratedFile(item.path));
        await change(id, { attempts: attempt + 1, changedFiles: changes.map((item) => item.path).slice(0, 200) });

        lastCheckPassed = result.passed;
        if (!result.passed) {
          lastReason = result.reason;
          problems = [];
          continue;
        }
        // With a saved point and nothing different from it, there is nothing for a review to read.
        const unchanged = Boolean(checkpoint && this.ports.changes) && changes.length === 0;
        // Looked for by KAI itself, with no model: removals nobody asked for, and keys written into files. They go back
        // to the Worker before any review is paid for, and a try that still has them is never passed.
        const concerns = changeConcerns({ task: { title: task().title, instructions: task().instructions.split(BRIEF_MARK)[0]! }, diff: changes });
        // With a reviewer to judge them, KAI's own guesses about removals are put to that reviewer as notes (below) rather
        // than stopping the task: a build that runs on its own has nobody else to ask. A secret is never left to a model.
        const reviewerOnHand = Boolean(queue.settings.reviewer && this.ports.review);
        const found = concerns.filter((item) => item.kind !== 'unread' && (item.kind === 'secret' || !reviewerOnHand));
        if (found.length) {
          problems = concernSummary(found).map((item) => item.slice(0, 500)).slice(0, 10);
          const said: TaskReview = { verdict: 'changes', summary: CONCERNS_FOUND, problems, model: 'KAI' };
          held = { checkpoint: await this.ports.checkpoint?.(queue.projectId) ?? null, review: said };
          await change(id, { busyWith: null, review: said });
          lastReason = `The check passed, but ${CONCERNS_FOUND} ${problems.join(' ')}`.slice(0, 2_000);
          continue;
        }
        const reviewer = queue.settings.reviewer;
        if (!unchanged && reviewer && this.ports.review) await change(id, { busyWith: this.busy('review', `${nameOf(reviewer)} is reviewing the changes`) });
        const notes = [
          ...(task().checkNote === PASSED_BEFORE ? ['The check already passed before the work was done. Confirm the changes add tests that would fail without them.'] : []),
          ...[...testChanges].map((note) => `A test may have been weakened: ${note} This is a problem unless the task asks for that change.`),
          ...concernSummary(concerns),
        ];
        const review = unchanged ? null : await this.judged(queue, task(), changes, result.output, ownerWindowId, run, notes, Boolean(worker), change);
        if (run.stopped) { await this.charge(queue.id, review?.costUsd, true); return; }
        await change(id, { busyWith: null, ...(unchanged && reviewer ? { reason: NOTHING_CHANGED } : {}) });
        if (run.stopped) return;
        if (review) {
          await change(id, { review: review.review }, id, {
            helpUsd: (queue.helpUsd ?? 0) + (review.costUsd ?? 0),
            reviewUsd: (queue.reviewUsd ?? 0) + (review.costUsd ?? 0),
          });
          if (review.review.verdict === 'changes') {
            held = { checkpoint: await this.ports.checkpoint?.(queue.projectId) ?? null, review: review.review };
            problems = review.review.problems;
            lastReason = `The check passed, but the review found problems: ${problems.join(' ')}`.slice(0, 2_000);
            continue;
          }
        }
        // The check that passed may be the one that was changed, or one that proves nothing; a review that was asked
        // for and could not be had is not an approval.
        doubt = testChanges.size > 0 && review?.review.verdict !== 'pass' ? `${TEST_CHANGE_UNJUDGED} ${[...testChanges].join(' ')}`
          : review?.failed ? `${REVIEW_FAILED} ${review.review.summary}`
            : task().checkNote === PASSED_BEFORE && changes.length > 0 && !changes.some((item) => TEST_FILE.test(item.path.replace(/\\/g, '/'))) ? NOT_PROVEN
              : null;
        passed = true;
      }
      if (run.stopped) return;

      // With nobody else to judge it, the person does.
      if (passed && doubt) {
        await change(id, { state: 'needs-look', busyWith: null, reason: reasonText(doubt), ...taken() });
        if (run.stopped) return;
        if (queue.settings.unattended) continue;
        await this.write({ ...queue, state: 'parked', currentTaskId: id, updatedAt: this.now() });
        return;
      }

      // Work that passed its check is not thrown away because of a review: it is kept for the person to judge.
      if (!passed && held && (lastCheckPassed || (held.checkpoint && this.ports.restore))) {
        let savedWork: TaskQueueTask['savedWork'] = null;
        if (!lastCheckPassed) {
          // A later try broke it, so the files go back to the version that passed, and that later try is kept aside.
          savedWork = await this.copyOf(queue.projectId, held.checkpoint!, [{ id, state: 'needs-look' }]);
          if (!savedWork) {
            await this.park(queue, `${lastReason} The version that passed could not be restored without losing the later try.`);
            return;
          }
          await this.ports.restore!(queue.projectId, held.checkpoint!);
        }
        const changedFiles = checkpoint ? (await this.ports.changes?.(queue.projectId, checkpoint) ?? []).map((item) => item.path).slice(0, 200) : [];
        await change(id, {
          state: 'needs-look', review: held.review, changedFiles, savedWork, ...taken(),
          reason: reasonText(`The check passes, but the review found problems: ${held.review.problems.join(' ')}`),
        });
        if (run.stopped) return;
        if (queue.settings.unattended) continue;
        await this.write({ ...queue, state: 'parked', currentTaskId: id, updatedAt: this.now() });
        return;
      }

      if (!passed) {
        const reason = lastReason || 'The task did not pass its check.';
        if (!queue.settings.unattended) {
          await this.park(queue, reason);
          return;
        }
        // Half-finished work would break the checks of the tasks that follow, so the files go back to how they were.
        const kept = queue.tasks.find((item) => item.id === id)!.checkpoint;
        let after = 'Its changes were left in place.';
        let putBack: Partial<TaskQueueTask> = {};
        if (kept && this.ports.restore) {
          try {
            // Never put back without a copy: the attempt, and anything typed into those files meanwhile, would be gone.
            const savedWork = await this.copyOf(queue.projectId, kept, [{ id, state: 'needs-look' }]);
            if (savedWork) {
              await this.ports.restore(queue.projectId, kept);
              putBack = { checkpoint: null, changedFiles: [], savedWork };
              after = 'Its changes were put back, and a copy was kept.';
            }
          } catch (error) {
            await this.park(queue, `${reason} Its changes could not be put back: ${message(error)}`);
            return;
          }
        }
        await change(id, { state: 'set-aside', reason: reasonText(`${reason.slice(0, 1_900)} ${after}`), ...putBack, ...taken() }, null);
        continue;
      }
      const said = queue.tasks.find((item) => item.id === id)!.reason;
      await change(id, { state: 'passed', reason: said === NOTHING_CHANGED ? said : testChanges.size ? TEST_CHANGE_ACCEPTED : null, busyWith: null, ...taken() }, null);
      if (run.pace?.autoCommit ?? queue.settings.autoCommit) {
        const committed = await this.commitTask(queue, queue.tasks.find((item) => item.id === id)!);
        await change(id, committed, null);
      }
      if (await this.pausedAfterPass(queue, run)) return;
      applyPace();
    }
    if (run.stopped) return;
    // With commits made as it goes, each one has been held to the project's checks already.
    const last = [...queue.tasks].reverse().find((task) => task.changedFiles?.length);
    if (this.ports.gates && last && !(run.pace?.autoCommit ?? queue.settings.autoCommit)) {
      const state = last.state;
      await change(last.id, { state: 'running', busyWith: this.busy('check', 'Running the project’s own checks on the finished work') });
      const note = await this.gateProblem(queue);
      await change(last.id, { state, busyWith: null }, null, { gateNote: (note ?? GATES_OK).slice(0, 2_000) });
      if (run.stopped) return;
    }
    // Looked at once, at the end: loading a model that can see for every task would cost more than it finds.
    if (this.ports.screens && last && changesScreens(queue.tasks.flatMap((task) => task.changedFiles ?? []))) {
      const state = last.state;
      await change(last.id, { state: 'running', busyWith: this.busy('check', 'Looking at the app’s screens') });
      const seen = await this.ports.screens(queue.projectId).catch((error: unknown) => `The screens could not be looked at: ${message(error)}`);
      await change(last.id, { state, busyWith: null }, null, { screenNote: seen?.slice(0, 2_000) ?? null });
      if (run.stopped) return;
    }
    // Anything set aside still needs the person, so the queue is not finished.
    await this.write({ ...queue, state: queue.tasks.every(settled) ? 'finished' : 'parked', currentTaskId: null, updatedAt: this.now() });
  }

  /** What the project's own checks say the work has broken, or null when they are no worse than before the build. */
  private async gateProblem(queue: TaskQueue): Promise<string | null> {
    if (!this.ports.gates) return null;
    try {
      const comparison = compareGates(queue.gatesBefore?.map((item) => ({ gate: { id: item.id, command: item.command }, passed: item.passed, output: '', failures: item.failures })) ?? null, await this.ports.gates(queue.projectId));
      return comparison.blocking.length ? gateSummary({ blocking: comparison.blocking, alreadyFailing: [] }) : null;
    } catch (error) {
      return `The project’s own checks could not be run: ${message(error)}`;
    }
  }

  /** Pauses the queue after a task that passed, when the person asked to look between tasks. */
  private async pausedAfterPass(queue: TaskQueue, run: LiveRun): Promise<boolean> {
    const pauses = run.pace?.pauseBetween ?? queue.settings.pauseBetween;
    if (!pauses || run.stopped || !queue.tasks.some((item) => !finished(item) && item.state !== 'set-aside')) return false;
    await this.write({ ...queue, settings: { ...queue.settings, ...run.pace }, state: 'paused', currentTaskId: null, updatedAt: this.now() });
    return true;
  }

  private busy(kind: NonNullable<TaskQueueTask['busyWith']>['kind'], label: string): NonNullable<TaskQueueTask['busyWith']> {
    return { kind, label: label.slice(0, 300), since: this.now() };
  }

  /** One run of Auto on a task, by the Worker or by a helper that has taken over. Null when stopped. */
  private async attempt(
    queue: TaskQueue,
    task: TaskQueueTask,
    helper: RoleRun | null,
    prompt: string,
    ownerWindowId: number,
    run: LiveRun,
    change: (taskId: string, patch: Partial<TaskQueueTask>) => Promise<void>,
  ): Promise<Attempt | null> {
    // Each try starts in a conversation of its own, so it carries only what it needs.
    const conversation = await this.ports.createConversation(queue.projectId, task.title, queue.id);
    if (run.stopped) return null;
    run.conversationId = conversation.id;
    await change(task.id, { conversationId: conversation.id, reason: null });
    if (run.stopped) return null;
    const { pauseBetween: _pause, rescue: _rescue, reviewer: _reviewer, backupReviewer: _backup, takeoverReviewer: _takeover, unattended, maxHelpUsd: _most, ownBranch: _branch, autoCommit: _commits, ...settings } = queue.settings;
    // Help can follow the Worker's tries. After the helper's own try there is nobody further to ask.
    const helped = !helper && Boolean(queue.settings.rescue) && this.canSpend(queue);
    this.ports.guard?.(conversation.id, { unattended: Boolean(unattended), checkCommand: task.checkCommand, trying: true, helped });
    await this.ports.auto.start(autoStartInputSchema.parse({
      ...settings,
      // A helper brings its own model; the access the person chose stays.
      ...(helper ? { agent: helper.agent, execution: helper.execution, route: helper.route, model: helper.model, apiConnection: helper.apiConnection, maxCostUsd: runCap(this.budget(queue)) } : {}),
      projectId: queue.projectId,
      conversationId: conversation.id,
      prompt,
      checkCommand: task.checkCommand,
      // A queue never moves to another provider by itself.
      apiFallback: false,
      taskScope: { allowedFiles: task.allowedFiles, checkCommand: task.checkCommand },
      // A queue's task has no tab of its own to answer in, so a changed test goes to the review.
      deferTestReview: true,
    }), ownerWindowId,
    // No tab of its own: the screen that started the queue shows progress, and each task can be opened from there.
    { opened: true });
    // A stop that arrived while Auto was starting found nothing to stop, so it is passed on now.
    if (run.stopped) { await this.ports.auto.stop(conversation.id); return null; }

    /** Ends a try that is going nowhere. The model may only be polishing finished work, so the check decides. */
    const endCircling = async (why: string): Promise<Attempt | null> => {
      await this.ports.auto.stop(conversation.id);
      const costUsd = this.ports.auto.status(conversation.id)?.costUsd ?? 0;
      const check = await this.ports.check?.(queue.projectId, task.checkCommand);
      if (run.stopped) return null;
      if (check?.passed) return { passed: true, output: check.output, costUsd };
      return { passed: false, reason: reasonText(`KAI ended this try because the model was going round in circles: ${why}.`), costUsd };
    };
    let waiting: string | null = null;
    while (this.ports.auto.isRunning(conversation.id)) {
      const circling = this.ports.stuck?.(conversation.id);
      if (circling) return endCircling(circling);
      const status = this.ports.auto.status(conversation.id);
      // No reason means the person paused it. An approval is theirs to answer, unless nobody is there.
      const alone = run.pace?.unattended ?? queue.settings.unattended;
      if (status?.phase === 'waiting-for-you' && status.waitReason && (status.waitReason !== 'approval' || alone)) {
        // Auto giving up on a task is a failed try, which help may get past. Waiting would only stall the build.
        const reason = status.waitDetail || status.message;
        await this.ports.auto.stop(conversation.id);
        return { passed: false, reason: reasonText(reason), costUsd: status.costUsd ?? 0 };
      }
      const next = status?.phase === 'waiting-for-you' ? reasonText(`Waiting for you: ${status.waitDetail || status.message}`) : null;
      if (next !== waiting) {
        waiting = next;
        await change(task.id, { reason: next });
      }
      await new Promise((resolve) => setTimeout(resolve, this.ports.pollMs ?? 300));
      if (run.stopped) return null;
    }
    const status = this.ports.auto.status(conversation.id);
    const costUsd = status?.costUsd ?? 0;
    if (status?.phase !== 'finished' || status.checkStatus !== 'passing') {
      // It may have been marked as it ended, between two looks.
      const circling = this.ports.stuck?.(conversation.id);
      if (circling) return endCircling(circling);
      return { passed: false, reason: reasonText(status?.waitDetail || status?.message || 'Auto ended without a passing check.'), costUsd };
    }
    return { passed: true, output: status.message ?? '', costUsd };
  }

  /**
   * Who judges a task that passed its check: the reviewer, the backup when the reviewer cannot be had, and a second
   * reader when the rescue model wrote the work itself. Either reader asking for changes is enough.
   */
  private async judged(queue: TaskQueue, task: TaskQueueTask, changes: TaskWork['changes'], output: string, ownerWindowId: number, run: LiveRun, notes: string[], takenOver: boolean, change: (taskId: string, patch: Partial<TaskQueueTask>) => Promise<void>): Promise<Reviewed | null> {
    const ask = (reviewer: RoleRun) => this.reviewed(queue, reviewer, task, changes, output, ownerWindowId, run, notes);
    const { reviewer, backupReviewer, takeoverReviewer } = queue.settings;
    if (!reviewer) return null;
    let answer = await ask(reviewer);
    if (answer?.failed && backupReviewer && !run.stopped) {
      await change(task.id, { busyWith: this.busy('review', `${nameOf(backupReviewer)} is reviewing instead`) });
      const backup = await ask(backupReviewer);
      if (backup) answer = { ...backup, costUsd: added(answer.costUsd, backup.costUsd) };
    }
    if (!takenOver || !takeoverReviewer || answer?.review.verdict !== 'pass' || run.stopped) return answer;
    await change(task.id, { busyWith: this.busy('review', `${nameOf(takeoverReviewer)} is reading the work too`) });
    const other = await ask(takeoverReviewer);
    // A second reader that cannot be had takes nothing away from the review that was given.
    return other?.review.verdict === 'changes' ? { ...other, costUsd: added(answer.costUsd, other.costUsd) } : answer;
  }

  /** One reader's opinion on a task. Null when reviews cannot be asked for. */
  private async reviewed(queue: TaskQueue, reviewer: RoleRun, task: TaskQueueTask, changes: TaskWork['changes'], output: string, ownerWindowId: number, run: LiveRun, notes: string[]): Promise<Reviewed | null> {
    if (!this.ports.review) return null;
    // Only a paid reviewer is held to the limit; one on your own hardware costs nothing.
    const budget = queue.settings.rescue
      ? Math.min(this.budget(queue), limitOf(queue) * REVIEW_SHARE - (queue.reviewUsd ?? 0))
      : this.budget(queue);
    if (queue.settings.rescue && budget <= 0) {
      return { review: { verdict: 'unavailable', summary: REVIEWS_SPENT, problems: [], model: nameOf(reviewer) }, costUsd: null };
    }
    try {
      const skipped = new Promise<null>((resolve) => { run.skipReview = () => resolve(null); });
      const reviewing = this.ports.review({
        projectId: queue.projectId, ownerWindowId, task, changes, check: { command: task.checkCommand, passed: true, output }, notes,
        onConversation: (id) => { run.conversationId = id; },
      }, reviewer, budget);
      // The one not waited for may still fail later, which then concerns nobody.
      reviewing.catch(() => undefined);
      const answer = await Promise.race([reviewing, skipped]).finally(() => { run.skipReview = undefined; });
      if (!answer) {
        if (run.conversationId) this.ports.cancel?.(run.conversationId);
        const spent = await Promise.race([reviewing.then((late) => late.costUsd, costOf), delay(this.ports.settleMs ?? 2_000).then(() => null)]);
        return { review: { verdict: 'unavailable', summary: 'Skipped by you.', problems: [], model: nameOf(reviewer) }, costUsd: spent };
      }
      const { costUsd, ...review } = answer;
      return { review, costUsd };
    } catch (error) {
      // A review that cannot be had does not undo a passing check, but the task waits for the person to look.
      return { review: { verdict: 'unavailable', summary: `The review could not be run: ${message(error)}`.slice(0, 2_000), problems: [], model: nameOf(reviewer) }, costUsd: costOf(error), failed: true };
    }
  }

  private async work(queue: TaskQueue, task: TaskQueueTask, checkpoint: Checkpoint | null, ownerWindowId: number, failure: string): Promise<TaskWork> {
    const changes = checkpoint ? await this.ports.changes?.(queue.projectId, checkpoint) ?? [] : [];
    const check = await this.ports.check?.(queue.projectId, task.checkCommand);
    return { projectId: queue.projectId, ownerWindowId, task, changes, check: { command: task.checkCommand, passed: check?.passed ?? false, output: check?.output ?? failure } };
  }

  /** Commits what one passed task changed. */
  private async commitTask(queue: TaskQueue, task: TaskQueueTask): Promise<Pick<TaskQueueTask, 'commit' | 'commitNote'>> {
    if (!task.changedFiles?.length) return {};
    if (!task.dirtyBefore) return { commit: null, commitNote: 'Not committed: KAI does not know what was uncommitted before this task. Use Commit when the build stops.' };
    return this.commitWork(queue, task.changedFiles, task.dirtyBefore, `${task.title}\n\nBuilt with KAI. Check: ${task.checkCommand}`);
  }

  private async commitWork(queue: TaskQueue, files: string[], dirtyBefore: string[] | undefined, text: string): Promise<Pick<TaskQueueTask, 'commit' | 'commitNote'>> {
    const refused = (why: string): Pick<TaskQueueTask, 'commit' | 'commitNote'> => ({ commit: null, commitNote: `Not committed: ${why}`.slice(0, 1_000) });
    if (!this.ports.commit || !queue.branch) return refused('this build has no Git branch of its own.');
    // The list of a task's files stops at 200, and half a task is not worth committing.
    if (files.length >= 200) return refused('too many files changed to be sure of them all. Commit it yourself.');
    const mixed = files.filter((file) => dirtyBefore?.includes(file));
    if (mixed.length) return refused(`${mixed.join(', ')} already had uncommitted changes, which KAI will not commit for you.`);
    // Each task passed its own check; the commit also has to leave the project's checks no worse than they were.
    const broken = await this.gateProblem(queue);
    if (broken) return refused(broken);
    const result = await this.ports.commit(queue.projectId, queue.branch, files, text).catch((error: unknown) => ({ note: message(error) }));
    return 'hash' in result
      ? { commit: { hash: result.hash, message: text.split('\n')[0]!.slice(0, 300), files }, commitNote: null }
      : refused(result.note);
  }

  /** Adds what a stopped call cost to a queue whose loop may no longer write to it. */
  private charge(queueId: string, usd: number | null | undefined, review: boolean): Promise<void> {
    if (!usd) return Promise.resolve();
    const next = this.writing.then(async () => {
      const queue = await this.find(queueId);
      if (!queue) return;
      await this.put({ ...queue, helpUsd: (queue.helpUsd ?? 0) + usd, ...(review ? { reviewUsd: (queue.reviewUsd ?? 0) + usd } : {}), updatedAt: this.now() });
    });
    this.writing = next.catch(() => undefined);
    return this.writing;
  }

  private budget(queue: TaskQueue): number {
    return Math.max(0, limitOf(queue) - (queue.helpUsd ?? 0));
  }

  private canSpend(queue: TaskQueue): boolean {
    return this.budget(queue) > 0;
  }

  /** A queue that is not running, for a change the person makes to it. */
  private async idle(queueId: string): Promise<TaskQueue> {
    await this.writing;
    const queue = await this.find(queueId);
    if (!queue) throw new Error('Task queue was not found.');
    if (this.live.has(queue.id)) throw new Error('Stop the build before changing one of its tasks.');
    return queue;
  }

  private with(queue: TaskQueue, taskId: string, patch: Partial<TaskQueueTask>): TaskQueue {
    return { ...queue, tasks: queue.tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task)), updatedAt: this.now() };
  }

  private async park(queue: TaskQueue, reason: string): Promise<TaskQueue> {
    const taskId = queue.currentTaskId ?? queue.tasks.find((task) => task.state === 'running' || task.state === 'pending')?.id;
    const parked: TaskQueue = {
      ...queue,
      state: 'parked',
      currentTaskId: taskId ?? null,
      tasks: queue.tasks.map((task) => (task.id === taskId ? { ...task, state: 'parked', reason: reasonText(reason), busyWith: null } : { ...task, busyWith: null })),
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
    const next = this.writing.then(() => this.put(queue));
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async put(queue: TaskQueue): Promise<void> {
    const file = this.file(queue.projectId, queue.sourceConversationId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(queue, null, 2), 'utf8');
    await replaceFile(temporary, file);
  }
}

const reasonText = (reason: string): string => reason.slice(0, 2_000);
/** The most this build's cloud help may cost: endless when the person set no limit. */
const limitOf = (queue: TaskQueue): number => (queue.settings.maxHelpUsd === null ? Number.POSITIVE_INFINITY : queue.settings.maxHelpUsd ?? DEFAULT_HELP_USD);
/** What is left of the build's limit, as the limit of one Auto run, where 0 means none. */
const runCap = (left: number): number => (Number.isFinite(left) ? Math.min(left, MOST_FOR_ONE_RUN_USD) : 0);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** What a failed or stopped call said it had cost. */
const costOf = (error: unknown): number | null => (error as { costUsd?: number | null } | null)?.costUsd ?? null;
/** Two costs together, unknown only when neither is known. */
const added = (first: number | null, second: number | null): number | null => (first === null && second === null ? null : (first ?? 0) + (second ?? 0));
const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
const nameOf = (role: RoleRun): string => role.apiConnection?.model ?? role.model ?? role.agent;
/** Nothing more happens to a task that passed or was left out. */
const settled = (task: TaskQueueTask): boolean => task.state === 'passed' || task.state === 'skipped';
/** A run does nothing more with these: they are settled, or waiting for the person to judge them. */
const finished = (task: TaskQueueTask): boolean => settled(task) || task.state === 'needs-look';
const waitsFor = (task: TaskQueueTask): string => `Waits for “${task.title}”, which `;

/** A task as it is before any try: what happened last time is cleared. */
function fresh(task: TaskQueueTask): TaskQueueTask {
  return { ...task, state: 'pending', reason: null, busyWith: null, attempts: 0, checkNote: null, review: null, help: [], changedFiles: [], earlier: remembered(task), commit: null, commitNote: null };
}

/** What the last try was told, kept in short before it is cleared. */
function remembered(task: TaskQueueTask): string[] {
  const said = [
    ...(task.review?.verdict === 'changes' ? [`Review by ${task.review.model} found problems: ${task.review.problems.join(' ')}`] : []),
    ...(task.help ?? []).map((help) => `${help.kind === 'advice' ? 'Cloud advice' : 'Cloud takeover'} by ${help.model}: ${help.summary}`),
  ].map((line) => line.slice(0, 2_000));
  return [...task.earlier ?? [], ...said].slice(-12);
}

/** A check's result as the queue keeps it: the names of what failed, not pages of output. */
function namesOnly(runs: readonly GateRun[]): NonNullable<TaskQueue['gatesBefore']> {
  return runs.slice(0, 10).map(({ gate, passed, output }) => ({ id: gate.id, command: gate.command.slice(0, 1_000), passed, failures: passed ? [] : failureNames(output).map((name) => name.slice(0, 500)) }));
}

function overlaps(left: TaskQueueTask, right: TaskQueueTask): boolean {
  const files = new Set(left.allowedFiles.map((file) => file.replace(/\\/g, '/').toLowerCase()));
  return right.allowedFiles.some((file) => files.has(file.replace(/\\/g, '/').toLowerCase()));
}

function sameWork(left: TaskQueueTask, right: TaskQueueTask): boolean {
  return left.instructions === right.instructions && left.checkCommand === right.checkCommand
    && left.allowedFiles.join('\n') === right.allowedFiles.join('\n');
}
