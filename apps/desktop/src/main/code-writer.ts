import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  WRITER_WORKING,
  parseTestCounts,
  type AgentRunRequest,
  type AutonomyMode,
  type CheckpointRecord,
  type CodeWriterChoice,
  type CodeWriterStatus,
  type CodeWriterTarget,
  type CodeWriterUndoResult,
  type PersistedEvent,
  type TurnFileChange,
  type WriterCheck,
  type WriterTaskView,
} from '@kai/contracts';
import { MOST_CORRECTIONS, briefProblem, checkFixPrompt, codeWriterBriefing, handToWriterSchema, writerPrompt, type WriterBrief } from './code-writer-brief';
import type { Interjection } from './interjections';
import { KIND_WORDS, noteMistake, standingNotes, weakKinds, type CodeWriterStore, type WriterMemory, type WriterTaskRecord } from './code-writer-store';
import type { RecordedCheck } from './verification';

/** What one run of the writer came to. */
export interface WriterRunResult {
  ok: boolean;
  report: string;
  error?: string;
  cancelled?: boolean;
  events: readonly PersistedEvent[];
}

export interface CodeWriterPorts {
  store: CodeWriterStore;
  write(input: { conversationId: string; root: string; prompt: string; target: CodeWriterTarget; tools?: string[]; files?: string[]; helpers?: AgentRunRequest['helpers']; permissionRules?: AgentRunRequest['permissionRules']; signal: AbortSignal; onProgress(text: string): void }): Promise<WriterRunResult>;
  checkpoint(root: string): Promise<CheckpointRecord | null>;
  changes(root: string, checkpoint: CheckpointRecord): Promise<TurnFileChange[]>;
  diff(root: string, checkpoint: CheckpointRecord, file: string): Promise<string>;
  restore(root: string, checkpoint: CheckpointRecord, file: string): Promise<unknown>;
  /** The project's own checks, quickest first. */
  /** The checks that cover these files. */
  checks(root: string, files: readonly string[]): Promise<Array<{ name: string; command: string }>>;
  runCheck(root: string, command: string, signal: AbortSignal): Promise<RecordedCheck>;
  /** Keeps a check KAI ran after a hand-off, so the chat shows the work as checked. */
  record?(projectId: string, root: string, check: RecordedCheck): Promise<unknown>;
  announce(conversationId: string): void;
  /** Tells the person KAI is waiting for an answer. */
  needsPerson(conversationId: string, question: string): void;
  waitMs?: number;
  answerMs?: number;
}

interface OpenRun {
  toolServers: ReadonlyArray<{ id: string; name: string }>;
  handedOff?: (taskId: string, writer: string) => void;
  key: string;
  conversationId: string;
  projectId: string;
  root: string;
  choice: CodeWriterChoice;
  mainLabel: string;
  unattended: boolean;
  /** The person's own allow and deny rules bind the writer as they bind the chat's model. */
  permissionRules?: AgentRunRequest['permissionRules'];
  /** The composer's Agents choice, which holds for the writer's helpers too. */
  helpers?: AgentRunRequest['helpers'];
  /** The writer in use now: the backup once the person agreed to it. */
  target: CodeWriterTarget;
  tasks: string[];
  /** What the person typed during a hand-off, waiting for the next answer to the main model. */
  inbox: Array<{ message: Interjection; delivered(taken: boolean): void }>;
  /** Ends the call that is waiting on the writer, so a message reaches the main model now. */
  wake?: () => void;
  /** A message is waiting by another route, so the next wait on the writer returns at once. */
  hurried?: boolean;
}

interface Working {
  record: WriterTaskRecord;
  projectId: string;
  controller: AbortController;
  finished: Promise<Record<string, unknown>>;
  answer?: (useBackup: boolean) => void;
}

/** How long one tool call waits. The CLIs give up on a silent call after about five minutes, so this stays under it. */
const WAIT_MS = 230_000;
/** An unanswered offer counts as no, so the main model is not kept polling. */
const ANSWER_MS = 10 * 60_000;
const SELF_FIXES = 2;
const WRITING_ACCESS: ReadonlySet<AutonomyMode> = new Set<AutonomyMode>(['autoEdit', 'full']);
const UNREACHABLE = /fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN|not reachable|unreachable|could not (?:be )?reach|cannot reach|offline|not (?:running|answering|available)|unavailable|\b50[234]\b/i;

/** Puts each hand-off's marker back among the run's saved events, at the point in the reply where it happened. */
export function placeMarkers(events: PersistedEvent[], markers: readonly PersistedEvent[], offsets: ReadonlyMap<string, number>): void {
  for (const marker of markers) {
    const at = offsets.get(marker.id) ?? 0;
    const after = events.findIndex((event) => {
      const offset = offsets.get(event.id) ?? event.textOffset;
      return offset !== undefined && (offset > at || (offset === at && event.timestamp > marker.timestamp));
    });
    events.splice(after < 0 ? events.length : after, 0, marker);
  }
}

export const slash = (file: string): string => file.replace(/\\/g, '/').replace(/^\.\//, '');

/** The files the writer's own tools changed, so an edit the person made meanwhile is never put down to it. */
export function filesWritten(events: readonly PersistedEvent[], root = ''): Set<string> {
  const files = new Set<string>();
  const add = (value: unknown): void => { 
    if (typeof value !== 'string' || !value.trim()) return;
    const file = value.trim();
    files.add(slash(root && path.isAbsolute(file) ? path.relative(root, file) : file));
  };
  for (const event of events) {
    if (event.type === 'file.change') add(event.path);
    else if (event.type === 'file.edit.applied' || event.type === 'diff.proposal') add(event.filePath);
    else if (event.type === 'tool.call' && event.status === 'completed' && /write|edit|patch|create|replace|move|delete/i.test(event.name)) {
      const input = (event.input && typeof event.input === 'object' ? event.input : {}) as Record<string, unknown>;
      for (const field of ['path', 'file_path', 'from', 'to', 'source', 'destination', 'new_path', 'old_path']) add(input[field]);
      for (const value of Object.values(input)) {
        if (typeof value === 'string') for (const match of value.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) add(match[1]);
      }
    }
  }
  return files;
}

export function tokensOf(events: ReadonlyArray<{ type: string } & Record<string, unknown>>): number {
  return events.reduce((total, event) => event.type !== 'cost.update' ? total
    : total + (typeof event.inputTokens === 'number' ? event.inputTokens : 0) + (typeof event.outputTokens === 'number' ? event.outputTokens : 0), 0);
}

const short = (count: number): string => count < 1_000 ? String(count) : `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`;

/** A check that failed before the hand-off counts against the writer only when more tests fail now. */
export function judgeCheck(before: RecordedCheck | undefined, after: RecordedCheck): WriterCheck['state'] {
  if (after.timedOut) return 'too-slow';
  if (after.exitCode === 0) return 'passed';
  if (!before || before.exitCode === 0 || before.timedOut) return 'failed';
  const was = parseTestCounts(before.output).failed;
  const now = parseTestCounts(after.output).failed;
  return was !== null && now !== null && now > was ? 'failed' : 'already-failing';
}

export class CodeWriterService {
  private readonly runs = new Map<string, OpenRun>();
  private readonly working = new Map<string, Working>();
  /** The last known check results per project folder, valid only while the files are exactly those. */
  private readonly known = new Map<string, { ref: string; results: Map<string, RecordedCheck> }>();
  private readonly projectOf = new Map<string, string>();

  constructor(private readonly ports: CodeWriterPorts) {}

  /** Opens hand-offs for one run and returns what the main model is told, or why it cannot be used. */
  async open(input: { conversationId: string; projectId: string; root: string; autonomy: AutonomyMode; choice: CodeWriterChoice; mainLabel: string; unattended: boolean; helpers?: AgentRunRequest['helpers']; permissionRules?: AgentRunRequest['permissionRules']; handedOff?(taskId: string, writer: string): void; toolServers?: ReadonlyArray<{ id: string; name: string }> }): Promise<{ key: string; briefing: string } | { refused: string }> {
    if (!WRITING_ACCESS.has(input.autonomy)) {
      return { refused: `The code writer (${input.choice.target.label}) was not used: it edits files without asking each time, so it needs Edit files or Full access. Change the access level in the composer to use it.` };
    }
    const key = `job_${randomUUID().slice(0, 12)}`;
    this.runs.set(key, { key, conversationId: input.conversationId, projectId: input.projectId, root: input.root, choice: input.choice, mainLabel: input.mainLabel, unattended: input.unattended, ...(input.helpers !== undefined ? { helpers: input.helpers } : {}), ...(input.permissionRules?.length ? { permissionRules: input.permissionRules } : {}), target: input.choice.target, tasks: [], inbox: [], toolServers: input.toolServers ?? [], ...(input.handedOff ? { handedOff: input.handedOff } : {}) });
    this.projectOf.set(input.conversationId, input.projectId);
    const memory = await this.ports.store.read(input.projectId);
    return { key, briefing: codeWriterBriefing(input.choice, key, this.advice(memory, input.choice.target.label), (input.toolServers ?? []).map((server) => server.name)) };
  }

  private advice(memory: WriterMemory, writer: string): string[] {
    return weakKinds(memory, writer).map(({ kind, right, total }) => `In this project ${writer} got only ${right} of its last ${total} tasks on ${KIND_WORDS[kind]} right first time. Consider doing those yourself.`);
  }

  /** The run is over: whatever is still being written stops, and the outcomes are recorded. */
  async close(key: string, events: ReadonlyArray<{ type: string } & Record<string, unknown>> = []): Promise<string | null> {
    const run = this.runs.get(key);
    if (!run) return null;
    this.runs.delete(key);
    for (const id of run.tasks) {
      const job = this.working.get(id);
      if (!job) continue;
      this.stop(run.conversationId, id);
      await job.finished.catch(() => undefined);
    }
    for (const waiting of run.inbox.splice(0)) waiting.delivered(false);
    if (run.tasks.length === 0) return null;
    const mine = new Set(run.tasks);
    const tasks = await this.ports.store.update(run.projectId, (memory) => {
      const own = memory.tasks.filter((task) => mine.has(task.id));
      for (const first of own.filter((task) => task.rootId === task.id && (task.state === 'done' || task.state === 'failed'))) {
        const right = first.state === 'done' && !own.some((task) => task.rootId === first.id && task.id !== first.id) && !first.checks.some((check) => check.state === 'failed');
        memory.outcomes.push({ task: first.id, writer: first.writer, kind: first.kind, right, at: new Date().toISOString() });
      }
      return own;
    });
    this.ports.announce(run.conversationId);
    const lines = tasks.reduce((total, task) => total + task.files.reduce((sum, file) => sum + file.added, 0), 0);
    const wrote = tasks.reduce((total, task) => total + task.tokens, 0);
    const main = tokensOf(events);
    const writers = [...new Set(tasks.map((task) => task.writer))].join(' and ');
    return `${writers} ${lines ? `wrote ${lines.toLocaleString()} line${lines === 1 ? '' : 's'} in` : 'did'} ${tasks.length} hand-off${tasks.length === 1 ? '' : 's'}${wrote ? ` (${short(wrote)} tokens)` : ''}. ${main ? `${run.mainLabel} used ${short(main)} tokens.` : `${run.mainLabel} did not report its tokens.`}`;
  }

  /** The `hand_to_writer` tool. */
  async hand(raw: unknown): Promise<Record<string, unknown>> {
    const parsed = handToWriterSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`Fill in the hand-off form: ${parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.join('.') || 'form'}: ${issue.message}`).join('; ')}`);
    const brief = parsed.data;
    const run = this.runOf(brief.job_key);
    const busy = run.tasks.find((id) => this.working.has(id));
    if (busy) throw new Error(`The writer is still on ${busy}. Call writer_wait for it first; it does one task at a time.`);
    const problem = briefProblem(brief);
    if (problem) throw new Error(problem);
    toolIds(run, brief);
    const memory = await this.ports.store.read(run.projectId);
    const earlier = brief.fixes ? memory.tasks.find((task) => task.id === brief.fixes && task.conversationId === run.conversationId) : undefined;
    if (brief.fixes && !earlier) throw new Error(`There is no hand-off ${brief.fixes} in this conversation.`);
    if (earlier && memory.tasks.filter((task) => task.rootId === earlier.rootId && task.id !== earlier.rootId).length >= MOST_CORRECTIONS) {
      throw new Error(`This was already sent back ${MOST_CORRECTIONS} times. Finish it yourself now, or tell the person what is still wrong.`);
    }
    const id = `task_${randomUUID().slice(0, 8)}`;
    const record: WriterTaskRecord = {
      id, conversationId: run.conversationId, rootId: earlier?.rootId ?? id, root: run.root, goal: brief.goal, kind: brief.kind, writer: run.target.label,
      state: 'preparing', detail: 'Saving an undo point and checking the project', files: [], tokens: 0, checks: [], selfFixes: 0,
      ...(earlier ? { fixes: earlier.id } : {}), startedAt: new Date().toISOString(), after: {},
    };
    // Claimed before anything is awaited, so a second call in the same moment finds the writer busy.
    run.tasks.push(id);
    const controller = new AbortController();
    const job: Working = { record, projectId: run.projectId, controller, finished: Promise.resolve({}) };
    this.working.set(id, job);
    run.handedOff?.(id, record.writer);
    job.finished = this.work(run, job, brief, earlier).finally(() => { this.working.delete(id); this.ports.announce(run.conversationId); });
    job.finished.catch(() => undefined);
    return this.settle(run, job);
  }

  /** The `writer_wait` tool. */
  async wait(raw: unknown): Promise<Record<string, unknown>> {
    const input = (raw ?? {}) as { job_key?: unknown; task_id?: unknown; stop?: unknown };
    const run = this.runOf(String(input.job_key ?? ''));
    const id = String(input.task_id ?? '');
    if (!run.tasks.includes(id)) throw new Error(`There is no hand-off ${id || '(none given)'} in this run.`);
    const job = this.working.get(id);
    if (job) {
      if (input.stop !== true) return this.settle(run, job);
      job.controller.abort();
      return this.deliver(run, { ...await job.finished, next: 'You stopped the writer. To redirect it, hand over again with `fixes` set to this task_id and say what to do differently.' });
    }
    const record = (await this.ports.store.read(run.projectId)).tasks.find((task) => task.id === id);
    if (!record) throw new Error(`Hand-off ${id} has no saved result.`);
    return this.deliver(run, this.report(record, '', []));
  }

  /**
   * A message for a run whose main model is waiting on the writer. A command-line agent cannot be spoken to while it
   * runs, but the answer to its waiting call can carry the words. False when no hand-off is working.
   */
  tell(conversationId: string, message: Interjection): Promise<boolean> {
    const run = [...this.runs.values()].find((item) => item.conversationId === conversationId && item.tasks.some((id) => this.working.has(id)));
    if (!run) return Promise.resolve(false);
    return new Promise((delivered) => {
      run.inbox.push({ message, delivered });
      run.wake?.();
    });
  }

  /** An API run reads messages between its steps, so its wait on the writer is ended to get it to the next one. */
  hurry(conversationId: string): void {
    for (const run of this.runs.values()) {
      if (run.conversationId !== conversationId || !run.tasks.some((id) => this.working.has(id))) continue;
      run.hurried = true;
      run.wake?.();
    }
  }

  private deliver(run: OpenRun, result: Record<string, unknown>): Record<string, unknown> {
    const taken = run.inbox.splice(0);
    if (!taken.length) return result;
    for (const item of taken) item.delivered(true);
    const images = taken.flatMap((item) => item.message.attachments.map((attachment) => attachment.dataUrl));
    return {
      message_from_person: taken.map(({ message }) => message.context ? `${message.context}\n\n${message.text}` : message.text),
      after_the_message: 'Once you have dealt with it, carry on with the task you were doing, with the same plan and unfinished work. It does not cancel that task.',
      ...result,
      ...(images.length ? { images } : {}),
    };
  }

  private runOf(key: string): OpenRun {
    const run = this.runs.get(key);
    if (!run) throw new Error('That job_key is not open. Use the one from the "Code writer" note in this message; without such a note, do the work yourself.');
    return run;
  }

  private async settle(run: OpenRun, job: Working): Promise<Record<string, unknown>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiting = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.ports.waitMs ?? WAIT_MS);
      run.wake = () => resolve(null);
      if (run.inbox.length || run.hurried) resolve(null);
    });
    const result = await Promise.race([job.finished, waiting]).finally(() => { clearTimeout(timer); delete run.wake; delete run.hurried; });
    return this.deliver(run, result ?? { status: 'still_working', task_id: job.record.id, now: job.record.detail, next: 'Call writer_wait with this task_id (add stop: true to stop the writer first). Do not edit project files until it is finished.' });
  }

  private show(job: Working, change: Partial<WriterTaskRecord>): void {
    Object.assign(job.record, change);
    this.ports.announce(job.record.conversationId);
  }

  private async work(run: OpenRun, job: Working, brief: WriterBrief, earlier: WriterTaskRecord | undefined): Promise<Record<string, unknown>> {
    const { record, controller } = job;
    const { signal } = controller;
    let report = '';
    let failures: Array<{ name: string; output: string }> = [];
    try {
      this.show(job, {});
      // Saved as soon as it starts, so closing KAI part way does not lose its box or its undo point.
      await this.save(run.projectId, record);
      const notes = await this.ports.store.update(run.projectId, (memory) => {
        if (earlier && brief.mistake) noteMistake(memory, brief.mistake, record.startedAt);
        return standingNotes(memory).map((note) => note.text);
      });
      const tools = toolIds(run, brief);
      // Work done only in an outside tool changes no project files, so there is nothing for the checks to judge.
      const checks = brief.files.length ? await this.ports.checks(run.root, brief.files.map(slash)) : [];
      let actions = 0;
      const before = await this.baseline(run.root, checks, signal, job);
      this.stopIfAsked(signal);
      // Taken after the first checks, so anything they write is not put down to the writer.
      const checkpoint = await this.ports.checkpoint(run.root);
      if (!checkpoint && brief.files.length) throw new Error('KAI could not save an undo point for this project, so nothing was handed over. Do this piece yourself.');
      if (checkpoint) record.before = checkpoint;
      await this.save(run.projectId, record);

      const prompt = writerPrompt(brief, notes, earlier ? { goal: earlier.goal, files: earlier.files.map((file) => file.path) } : undefined, Boolean(run.target.agent));
      const written = new Set<string>();
      let ask = prompt;
      // Where a command-line agent's next round starts from: after KAI's checks, so what they wrote is not its own.
      let roundStart = checkpoint;
      let helped = false;
      for (;;) {
        this.show(job, { state: record.selfFixes ? 'fixing' : 'writing', detail: record.selfFixes ? 'Fixing a failed check' : 'Reading the task' });
        // A Stop pressed while the checks or the undo point were running: the writer is not started at all.
        this.stopIfAsked(signal);
        const result = await this.writeOrAsk(run, job, ask, written, checkpoint, tools, brief.files.map(slash));
        report = result.report.trim();
        record.tokens += tokensOf(result.events as never);
        for (const file of filesWritten(result.events, run.root)) written.add(file);
        actions += actionsIn(result.events, tools);
        const changed = checkpoint ? await this.ports.changes(run.root, checkpoint) : [];
        // A command-line agent also writes through its shell, which its events do not name, so what changed while it
        // worked is its own: the main model was told to leave the files alone meanwhile.
        // The writer's helpers write in copies that are merged in, so its own events do not name those files either.
        helped ||= result.events.some((event) => event.type === 'tool.call' && event.name === 'task' && event.status === 'completed' && (event.input as { write?: unknown } | undefined)?.write === true);
        if (run.target.agent || helped) for (const file of roundStart === checkpoint || !roundStart ? changed : await this.ports.changes(run.root, roundStart)) written.add(slash(file.path));
        record.files = changed.filter((file) => written.has(slash(file.path)));
        await this.save(run.projectId, record);
        this.stopIfAsked(signal);
        if (!result.ok) throw new Error(result.error || `${record.writer} stopped before it finished.`);
        if (record.files.length === 0) break;
        this.show(job, { state: 'checking', detail: 'Running the project\'s checks' });
        const judged = await this.check(run.root, checks, before, signal, job);
        this.stopIfAsked(signal);
        failures = judged.failures;
        this.show(job, { checks: judged.checks });
        if (failures.length === 0 || record.selfFixes >= SELF_FIXES) break;
        this.show(job, { selfFixes: record.selfFixes + 1 });
        roundStart = await this.ports.checkpoint(run.root) ?? roundStart;
        ask = checkFixPrompt(prompt, failures, record.files.map((file) => file.path));
      }
      this.show(job, record.files.length
        ? { state: 'done', detail: failures.length ? `Finished, but ${failures.map((failure) => failure.name).join(' and ')} still fails` : 'Finished' }
        // A command-line agent does not report its calls to outside tools, so its own word is taken and then checked.
        : tools.length && (actions > 0 || run.target.agent)
          ? { state: 'done', detail: actions ? `Finished: ${actions} action${actions === 1 ? '' : 's'} in ${brief.tools!.join(' and ')}` : 'Finished' }
          : { state: 'failed', detail: tools.length ? `It did not use ${brief.tools!.join(' or ')}` : 'It changed no files' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.show(job, signal.aborted ? { state: 'stopped', detail: 'Stopped' } : { state: 'failed', detail: message.slice(0, 900) });
    }
    for (const file of record.files) record.after[file.path] = await hashOf(run.root, file.path);
    await this.remember(run.root, record);
    await this.save(run.projectId, record);
    return this.report(record, report, failures, await this.diffOf(run.root, record), brief);
  }

  private save(projectId: string, record: WriterTaskRecord): Promise<void> {
    return this.ports.store.update(projectId, (memory) => {
      const at = memory.tasks.findIndex((task) => task.id === record.id);
      if (at < 0) memory.tasks.push({ ...record });
      else memory.tasks[at] = { ...record };
    });
  }

  private stopIfAsked(signal: AbortSignal): void {
    if (signal.aborted) throw new Error('Stopped by the person.');
  }

  /** One turn of the writer. When it cannot be reached and wrote nothing, the person may agree to the paid backup. */
  private async writeOrAsk(run: OpenRun, job: Working, prompt: string, written: ReadonlySet<string>, checkpoint: CheckpointRecord | null, tools: string[], files: string[]): Promise<WriterRunResult> {
    const once = (): Promise<WriterRunResult> => this.ports.write({
      conversationId: run.conversationId, root: run.root, prompt, target: run.target, ...(tools.length ? { tools } : {}), ...(files.length ? { files } : {}), ...(run.helpers !== undefined ? { helpers: run.helpers } : {}), ...(run.permissionRules ? { permissionRules: run.permissionRules } : {}), signal: job.controller.signal,
      onProgress: (text) => this.show(job, { detail: text.slice(0, 200) }),
    }).catch((error: unknown): WriterRunResult => ({ ok: false, report: '', error: error instanceof Error ? error.message : String(error), events: [] }));
    const result = await once();
    if (result.ok || job.controller.signal.aborted || written.size > 0 || filesWritten(result.events).size > 0 || actionsIn(result.events, tools) > 0 || !UNREACHABLE.test(result.error ?? '')) return result;
    // A command-line agent may have written through its shell before it failed; then its work is kept, not repeated.
    if (run.target.agent && checkpoint && (await this.ports.changes(run.root, checkpoint)).length > 0) return result;
    const backup = run.choice.backup;
    const gone = `${run.target.label} could not be reached (${(result.error ?? '').slice(0, 200)}).`;
    // It costs money, so nobody but the person may say yes: a run left on its own goes on without it.
    if (!backup || run.unattended || run.target === backup) return { ...result, error: `${gone} Do this piece yourself and tell the person the writer was offline.` };
    const useBackup = await this.askPerson(run, job, backup.label);
    this.stopIfAsked(job.controller.signal);
    if (!useBackup) return { ...result, error: `${gone} The person did not choose the paid ${backup.label} instead. Do this piece yourself.` };
    run.target = backup;
    this.show(job, { writer: backup.label, state: 'writing', detail: 'Reading the task' });
    return once();
  }

  private askPerson(run: OpenRun, job: Working, backup: string): Promise<boolean> {
    this.show(job, { state: 'needs-you', detail: `${run.target.label} is not answering`, backupOffer: backup });
    this.ports.needsPerson(run.conversationId, `${run.target.label} is not answering. Use ${backup} instead?`);
    return new Promise<boolean>((resolve) => {
      const done = (answer: boolean): void => {
        clearTimeout(timer);
        job.controller.signal.removeEventListener('abort', refuse);
        delete job.answer;
        delete job.record.backupOffer;
        resolve(answer);
      };
      const refuse = (): void => done(false);
      const timer = setTimeout(refuse, this.ports.answerMs ?? ANSWER_MS);
      job.controller.signal.addEventListener('abort', refuse, { once: true });
      job.answer = done;
    });
  }

  /** What the checks said before the writer started, so it is never blamed for a test that was failing already. */
  private async baseline(root: string, checks: ReadonlyArray<{ name: string; command: string }>, signal: AbortSignal, job: Working): Promise<Map<string, RecordedCheck>> {
    if (checks.length === 0) return new Map();
    const now = await this.ports.checkpoint(root).catch(() => null);
    const known = this.known.get(root);
    // Only for files that are exactly as they were then, and then only the checks already run on them.
    const results = new Map<string, RecordedCheck>(now && known?.ref === now.ref ? known.results : []);
    for (const check of checks) {
      if (signal.aborted) break;
      if (results.has(check.name)) continue;
      this.show(job, { detail: `Running ${check.name} first, to know what passes now` });
      results.set(check.name, await this.ports.runCheck(root, check.command, signal));
    }
    return results;
  }

  private async check(root: string, checks: ReadonlyArray<{ name: string; command: string }>, before: ReadonlyMap<string, RecordedCheck>, signal: AbortSignal, job: Working): Promise<{ checks: WriterCheck[]; failures: Array<{ name: string; output: string }> }> {
    const judged: WriterCheck[] = [];
    const failures: Array<{ name: string; output: string }> = [];
    const results = new Map<string, RecordedCheck>();
    const ran: RecordedCheck[] = [];
    for (const check of checks) {
      if (signal.aborted) break;
      const was = before.get(check.name);
      // Too slow before, so it would be cut off again: say so rather than wait for nothing.
      if (was?.timedOut) { judged.push({ name: check.name, state: 'too-slow' }); results.set(check.name, was); continue; }
      this.show(job, { detail: `Running ${check.name}` });
      const result = await this.ports.runCheck(root, check.command, signal);
      results.set(check.name, result);
      ran.push(result);
      const state = judgeCheck(was, result);
      judged.push({ name: check.name, state });
      if (state === 'failed') failures.push({ name: check.name, output: result.output });
    }
    // The chat judges the work by the newest record, so a check that failed is recorded after the ones that passed.
    for (const result of [...ran].sort((left, right) => Number(left.exitCode !== 0) - Number(right.exitCode !== 0))) {
      await this.ports.record?.(job.projectId, root, result).catch(() => undefined);
    }
    this.pending.set(root, results);
    return { checks: judged, failures };
  }

  private readonly pending = new Map<string, Map<string, RecordedCheck>>();

  /** Keeps the last results against the files as they are now, so the next hand-off need not run the checks first. */
  private async remember(root: string, record: WriterTaskRecord): Promise<void> {
    const results = this.pending.get(root);
    this.pending.delete(root);
    if (!results || record.state !== 'done') return;
    const now = await this.ports.checkpoint(root).catch(() => null);
    if (now) this.known.set(root, { ref: now.ref, results });
  }

  private async diffOf(root: string, record: WriterTaskRecord): Promise<string> {
    if (!record.before) return '';
    const parts: string[] = [];
    let room = 12_000;
    for (const file of record.files) {
      const diff = await this.ports.diff(root, record.before, file.path).catch(() => '');
      if (!diff) continue;
      if (diff.length > room) { parts.push(`(${file.path}: ${file.added} added, ${file.removed} removed. Too long to include; read the parts you need.)`); continue; }
      parts.push(diff);
      room -= diff.length;
    }
    return parts.join('\n');
  }

  private report(record: WriterTaskRecord, said: string, failures: ReadonlyArray<{ name: string; output: string }>, diff = '', brief?: WriterBrief): Record<string, unknown> {
    const allowed = new Set((brief?.files ?? []).map(slash));
    const outside = brief ? record.files.map((file) => slash(file.path)).filter((file) => !allowed.has(file)) : [];
    const next = record.state !== 'done' ? 'Finish this piece yourself, or tell the person what stopped it.'
      : failures.length ? 'A check still fails after its own attempts. Send it back once with what to do differently, or fix it yourself.'
      : brief?.tools?.length && !record.files.length ? `Look at the result in ${brief.tools.join(' and ')} yourself (take a screenshot). Delete anything old only after that. Send it back with \`fixes\` and \`mistake\` if it is wrong.`
      : 'Read the changes against the request. Accept them, make a small fix yourself, or send it back with `fixes` and `mistake`.';
    return {
      status: record.state, task_id: record.id, writer: record.writer, result: record.detail,
      files: record.files.map((file) => `${file.path} +${file.added} -${file.removed}`),
      ...(outside.length ? { edited_outside_the_brief: outside } : {}),
      checks: record.checks.length ? record.checks.map((check) => `${check.name}: ${check.state}`) : 'none found in this project',
      ...(failures.length ? { failing_output: failures.map((failure) => `${failure.name}:\n${failure.output.slice(-1_500)}`) } : {}),
      ...(record.selfFixes ? { fixed_its_own_checks: record.selfFixes } : {}),
      ...(said ? { writer_said: said.slice(-1_500) } : {}),
      ...(diff ? { changes: diff } : {}),
      next,
    };
  }

  async status(conversationId: string, projectId: string | null): Promise<CodeWriterStatus> {
    const project = projectId ?? this.projectOf.get(conversationId);
    const memory = project ? await this.ports.store.read(project) : { tasks: [], notes: [], outcomes: [] };
    const live = [...this.working.values()].map((job) => job.record).filter((record) => record.conversationId === conversationId);
    // A task still marked as working but not running here was cut off when KAI closed.
    const saved = memory.tasks.filter((task) => task.conversationId === conversationId && !live.some((record) => record.id === task.id))
      .map((task): WriterTaskRecord => WRITER_WORKING.has(task.state) ? { ...task, state: 'stopped', detail: 'KAI closed while this was running' } : task);
    const writers = [...new Set([...saved, ...live].map((task) => task.writer))];
    return {
      conversationId,
      tasks: [...saved, ...live].slice(-12).map(viewOf),
      notes: standingNotes(memory).map(({ id, text, count }) => ({ id, text, count })),
      advice: writers.flatMap((writer) => weakKinds(memory, writer).map(({ kind, right, total }) => `${writer} got ${right} of its last ${total} tasks on ${KIND_WORDS[kind]} right first time. The main model is told to consider doing those itself.`)),
    };
  }

  stop(conversationId: string, taskId: string): void {
    const job = this.working.get(taskId);
    if (job?.record.conversationId === conversationId) job.controller.abort();
  }

  answer(conversationId: string, taskId: string, useBackup: boolean): void {
    const job = this.working.get(taskId);
    if (job?.record.conversationId === conversationId) job.answer?.(useBackup);
  }

  async forgetNote(projectId: string, noteId: string): Promise<void> {
    await this.ports.store.update(projectId, (memory) => { const note = memory.notes.find((item) => item.id === noteId); if (note) note.forgotten = true; });
  }

  /** Puts back the files one hand-off changed, and only those. A file edited again since is asked about first. */
  async undo(conversationId: string, projectId: string, taskId: string, force = false): Promise<CodeWriterUndoResult> {
    if ([...this.runs.values()].some((run) => run.conversationId === conversationId)) return { undone: false, changedSince: [], message: 'Stop the run first, then undo: it may still be using these files.' };
    const found = (await this.ports.store.read(projectId)).tasks.find((item) => item.id === taskId && item.conversationId === conversationId);
    // A task cut off by KAI closing is saved as still working; with no run open it is not.
    const task = found && WRITER_WORKING.has(found.state) && !this.working.has(found.id) ? { ...found, state: 'stopped' as const } : found;
    if (!task?.before || !canUndo(task)) return { undone: false, changedSince: [], message: 'There is nothing to undo for this hand-off.' };
    const changedSince: string[] = [];
    for (const file of task.files) if (await hashOf(task.root, file.path) !== (task.after[file.path] ?? null)) changedSince.push(file.path);
    if (changedSince.length && !force) return { undone: false, changedSince, message: 'These files changed again after the hand-off. Undoing would lose those later changes too.' };
    for (const file of task.files) await this.ports.restore(task.root, task.before, file.path);
    await this.ports.store.update(projectId, (memory) => { const saved = memory.tasks.find((item) => item.id === taskId); if (saved) { saved.state = 'undone'; saved.detail = 'Undone. Its files are back as they were.'; } for (const outcome of memory.outcomes) if (outcome.task === task.rootId) outcome.right = false; });
    this.ports.announce(conversationId);
    return { undone: true, changedSince: [], message: `Put back ${task.files.length} file${task.files.length === 1 ? '' : 's'}.` };
  }
}

/** The connected servers a hand-off names, by id or name. */
function toolIds(run: Pick<OpenRun, 'toolServers'>, brief: WriterBrief): string[] {
  return (brief.tools ?? []).map((wanted) => {
    const plain = wanted.trim().toLowerCase();
    const server = run.toolServers.find((item) => item.id.toLowerCase() === plain || item.name.toLowerCase() === plain);
    if (!server) throw new Error(run.toolServers.length ? `The writer cannot use ${wanted}. It can use: ${run.toolServers.map((item) => item.name).join(', ')}.` : 'The writer can use outside tools only when this chat has Full access and the tool is added in KAI\'s settings. Do this piece yourself.');
    return server.id;
  });
}

/** How many calls the writer made in the tools it was given. */
function actionsIn(events: readonly PersistedEvent[], servers: readonly string[]): number {
  const prefixes = servers.map((id) => `mcp_${id.replace(/[^a-zA-Z0-9_-]/g, '_')}_`);
  return events.filter((event) => event.type === 'tool.call' && event.status === 'completed' && prefixes.some((prefix) => event.name.startsWith(prefix))).length;
}

const canUndo = (task: WriterTaskRecord): boolean => Boolean(task.before) && task.files.length > 0 && !WRITER_WORKING.has(task.state) && task.state !== 'undone';

function viewOf(record: WriterTaskRecord): WriterTaskView {
  const { conversationId: _conversation, rootId: _rootId, root: _root, before: _before, after: _after, ...view } = record;
  return { ...view, canUndo: canUndo(record) };
}

async function hashOf(root: string, file: string): Promise<string | null> {
  return fs.readFile(path.join(root, file)).then((content) => createHash('sha256').update(content).digest('hex'), () => null);
}

type Scripts = Record<string, string>;
const scriptsIn = (folder: string): Promise<Scripts> => fs.readFile(path.join(folder, 'package.json'), 'utf8')
  .then((text) => (JSON.parse(text) as { scripts?: Scripts }).scripts ?? {}, () => ({} as Scripts));
const typecheckOf = (scripts: Scripts): string | undefined => ['typecheck', 'type-check', 'check-types'].find((name) => scripts[name]);

/** The folders below the root that hold one of these files and have their own package.json, such as `frontend`. */
async function partsOf(root: string, files: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const file of files) {
    for (let folder = path.posix.dirname(slash(file)); folder !== '.' && folder !== '/' && !folder.startsWith('..'); folder = path.posix.dirname(folder)) {
      if (await fs.access(path.join(root, folder, 'package.json')).then(() => true, () => false)) { found.add(folder); break; }
    }
  }
  // A name with spaces or shell characters is left out rather than put into a command line.
  return [...found].filter((folder) => /^[\w@./-]+$/.test(folder)).sort();
}

/** The project's own checks, and those of each part of it the files are in, from their scripts. */
export async function projectChecks(root: string, suggest: (root: string) => Promise<string | null>, files: readonly string[] = []): Promise<Array<{ name: string; command: string }>> {
  const types = typecheckOf(await scriptsIn(root));
  const found = types ? [{ name: types, command: `npm run ${types}` }] : [];
  const suggested = await suggest(root);
  if (suggested && !found.some((check) => check.command === suggested)) found.push({ name: suggested.length > 60 ? 'project check' : suggested, command: suggested });
  for (const folder of await partsOf(root, files)) {
    const scripts = await scriptsIn(path.join(root, folder));
    const own = [typecheckOf(scripts), scripts.test ? 'test' : undefined].filter((name): name is string => Boolean(name));
    // With neither, a build is still a check that can fail.
    for (const script of own.length ? own : ['lint', 'build'].filter((name) => scripts[name]).slice(-1)) {
      const command = `npm --prefix ${folder} run ${script}`;
      // The root's own suggestion may already run this part.
      if (!found.some((check) => check.command.includes(command) || check.command.includes(`npm --prefix ${folder} ${script}`))) found.push({ name: `${folder} ${script}`, command });
    }
  }
  return found;
}
