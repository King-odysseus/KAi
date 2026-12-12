import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  buildChoice,
  buildSessionSchema,
  runsOnOwnHardware,
  type AgentRunRequest,
  type AgentRunResult,
  type AppSettings,
  type BuildApproveBriefInput,
  type BuildApproveTasksInput,
  type BuildHelpChoice,
  type BuildMessage,
  type BuildPace,
  type BuildAccess, type BuildCommit, type BuildTask,
  type BuildRoles,
  type BuildSendInput,
  type BuildTaskAction,
  type BuildTaskChange,
  type BuildSession,
  type BuildView,
  type RoleTarget,
  type TaskQueue,
} from '@kai/contracts';
import { BRIEF_MARK } from './build-helper';
import type { ModelChoice, ProjectFeaturesInput } from '@kai/contracts';
import { deliveryNote, deliveryPrompt, deliveryShortfall, leadClosingText, readDeliveryGitFacts, readLeadIntent, type DeliveryGitFacts, type LeadAsk } from './lead-conversation';
import { briefMarkdown, parsePlannerReply, plannerPrompt, reviseTasksPrompt, type PlannerReply, type PlannerStage } from './build-planner';
import { checkTaskList } from './task-list-check';
import { explainPrompt, featurePrompt, leadPrompt, leadReplyProblem, parseFeatureReply, parseLeadReply } from './feature-planner';
import { replaceFile } from './replace-file';
import type { DesktopTaskQueue } from './task-queue';

export interface BuildWithMePorts {
  settings(): Promise<AppSettings>;
  projectRoot(projectId: string): Promise<string>;
  /** A conversation for one Planner call, kept out of the person's list. */
  createConversation(projectId: string, title: string): Promise<string>;
  /** Runs the Planner: read-only, and never waiting for an approval. */
  ask(request: AgentRunRequest, ownerWindowId: number): Promise<Pick<AgentRunResult, 'status' | 'output' | 'error'>>;
  /**
   * Runs a delivery action on the person's behalf, where a command may be put to them for approval and their answer
   * comes back — unlike `ask`, which is a read-only call that refuses approvals. Falls back to `ask` when not given.
   */
  run?(request: AgentRunRequest, ownerWindowId: number): Promise<Pick<AgentRunResult, 'status' | 'output' | 'error'>>;
  /** Reads the project's git state around a delivery run, so its closing can be checked against the facts. */
  deliveryFacts?(root: string): Promise<DeliveryGitFacts | null>;
  probeToolCalling?(connection: NonNullable<RoleTarget['api']>): Promise<void>;
  cancel(conversationId: string): void;
  /** Gives or takes back full access for a task that is already running. */
  setFullAccess?(conversationId: string, full: boolean): void;
  queue: Pick<DesktopTaskQueue, 'read' | 'save' | 'approve' | 'stop' | 'setPace' | 'retry' | 'skip' | 'undo' | 'accept' | 'bringBack' | 'configure' | 'skipReview' | 'commit' | 'claim' | 'judge' | 'changesOf'>;
  now?(): string;
}

const REVISE_ROUNDS = 4;
/** Facts about a project the Planner is told again next time. */
const NOTES_KEPT = 24;
/** How many rounds of reading the Planner gets before it must answer with what it has. */
const READ_ROUNDS: Record<PlannerStage, number> = { brief: 8, tasks: 18 };
/** What cloud advice, review and takeover may cost in one build unless another amount is chosen. */
const DEFAULT_HELP_USD = 1;
/** The gateway model that reviews what its coding model builds. */
const SECOND_OWN_MODEL = 'gateway/general';
const CLOSED = 'KAI closed while the Planner was working. Send your message again.';
const BUSY = 'The Planner is still working. Wait for it, or stop it.';

/** How one role's choice is asked for in an agent run. */
function runWith(target: RoleTarget): Pick<AgentRunRequest, 'agent' | 'apiConnection' | 'model'> & { execution: 'api' | 'cli'; route: 'direct' } {
  if (target.execution === 'api') {
    return { agent: 'claude', execution: 'api', route: 'direct', ...(target.api ? { apiConnection: target.api, ...(target.api.model ? { model: target.api.model } : {}) } : {}) };
  }
  return { agent: target.agent ?? 'claude', execution: 'cli', route: 'direct', ...(target.model ? { model: target.model } : {}) };
}

/**
 * One request taken from a sentence to a checked change: the Planner asks and writes the brief and the task list, the
 * person approves each, and the task queue builds it. One session per project.
 */
export class DesktopBuildWithMe {
  /** The Planner call that may still change a project's session. Stopping or replacing it removes the entry. */
  private readonly planning = new Map<string, string>();
  /** The window a project's last message came from, so a message kept while work ran can be handed off where it will be seen. */
  private readonly owners = new Map<string, number>();
  /** Set while a message kept during a build is being handed off, so a poll and a hand-off cannot both start runs. */
  private readonly handingOff = new Set<string>();
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly directory: string, private readonly ports: BuildWithMePorts) {}

  async read(projectId: string): Promise<BuildView> {
    let session = await this.load(projectId);
    if (!session) return { session: null, queue: null };
    if (session.planning && this.planning.get(projectId) !== session.planning) {
      // Looked at again: the call may have finished between the first read and this check.
      session = (await this.load(projectId))!;
      if (session.planning && this.planning.get(projectId) !== session.planning) session = await this.write({ ...session, planning: null, error: CLOSED });
    }
    const queue = session.queueId ? await this.ports.queue.read(projectId, session.id) : null;
    // Every build ends with the person's own closing in the conversation, written once from the queue's own facts.
    if (session.step === 'build' && queue?.state === 'finished') {
      await this.closeBuildOnce(projectId, queue);
      session = (await this.load(projectId)) ?? session;
    }
    // Words kept while the build ran are acted on once it has finished, through the same reading as a typed message:
    // a question is answered, a delivery action is carried out, new work starts planning. A paused build keeps them:
    // the person can still carry on with it. The hand-off runs beside this read, so a poll is never held open by it.
    if (!session.planning && session.queuedMessages.length && queue?.state === 'finished') {
      void this.handOffKept(projectId, session, queue).catch(() => undefined);
    }
    // The step shown follows the build: it is a report as soon as nothing more will happen by itself.
    const step = session.step === 'build' && queue && (queue.state === 'finished' || queue.state === 'parked') ? 'report' : session.step;
    return { session: { ...session, step }, queue };
  }

  /**
   * Acts on the words kept while a build ran, one at a time, in the order they were typed. Each is read exactly as a
   * typed message is read on a settled build, but its words are not written to the conversation again: they were kept
   * there when it was said. A run that starts holds the rest until it settles; a question is answered and the next is
   * taken. Nothing starts after a stop, and words whose hand-off fails go back to the queue rather than being lost.
   */
  private async handOffKept(projectId: string, session: BuildSession, queue: TaskQueue): Promise<void> {
    if (this.handingOff.has(projectId) || this.planning.has(projectId)) return;
    this.handingOff.add(projectId);
    try {
      for (const first of [...session.queuedMessages]) {
        const latest = await this.load(projectId);
        const kept = latest?.queuedMessages.find((item) => item.id === first.id);
        if (!latest || !kept || this.planning.has(projectId) || latest.error === 'Stopped by you.') return;
        await this.merge(projectId, (current) => ({ ...current, queuedMessages: current.queuedMessages.filter((item) => item.id !== kept.id) }));
        try {
          const result = await this.settledMessage(projectId, kept.text, { mode: latest.mode, cloud: latest.cloud }, this.owners.get(projectId) ?? 0, false);
          if (result.session?.planning) return;
        } catch {
          // The words go back where they were: nothing is dropped because a hand-off could not start.
          await this.merge(projectId, (current) => ({ ...current, queuedMessages: [kept, ...current.queuedMessages.filter((item) => item.id !== kept.id)].slice(-20) })).catch(() => undefined);
          return;
        }
      }
    } finally {
      this.handingOff.delete(projectId);
    }
  }

  /**
   * The build's closing, said once: what was asked, how many tasks passed, and what is left for the person, from the
   * queue's own task states. A passed task is only called passed because it passed; nothing is dressed up.
   */
  private async closeBuildOnce(projectId: string, queue: TaskQueue): Promise<void> {
    const closingId = `build_closing_${queue.id}`;
    const passed = queue.tasks.filter((task) => task.state === 'passed').length;
    const left = queue.tasks.filter((task) => task.state !== 'passed');
    try {
      await this.merge(projectId, (latest) => {
        if (latest.messages.some((message) => message.id === closingId)) return latest;
        const text = leadClosingText(left.length === 0 ? 'completed' : 'partial', {
          goal: latest.brief?.title,
          detail: `${passed} of ${queue.tasks.length} tasks passed.${left.length ? ` Left for you: ${left.map((task) => `"${task.title}" (${task.state})`).join(', ')}.` : ''}`,
        });
        return { ...latest, messages: [...latest.messages, { id: closingId, role: 'kai' as const, text, createdAt: this.now() }].slice(-200) };
      });
    } catch {
      // A closing that cannot be written never breaks the report the screen is already showing.
    }
  }

  /** A message from the person: a new request, an answer, or a correction to the brief or the tasks. */
  async send(input: BuildSendInput, ownerWindowId: number): Promise<BuildView> {
    this.owners.set(input.projectId, ownerWindowId);
    const view = await this.read(input.projectId);
    const session = view.session ?? this.fresh(input.projectId);
    // Working: the message is read against the run instead of refused, the way the Architect reads a typed message.
    // An answer is kept for the work, a question is answered, a correction steers, new work waits its turn, and a
    // stop stops. Nothing restarts the run by accident, and nothing is dropped.
    if (session.planning) return this.duringPlanner(session, input, ownerWindowId);
    if (view.queue?.state === 'running') return this.duringBuild(session, view.queue, input, ownerWindowId);
    // After a build has settled the message is read before anything starts: a question is answered, a delivery
    // action is carried out as its own run, and only real new work or a correction goes back to the Planner.
    if (session.step === 'build' || session.step === 'report') return this.settledMessage(input.projectId, input.text, { mode: input.mode, cloud: input.cloud }, ownerWindowId, true);
    const roles = await this.roles(input.mode, input.cloud);
    const next = { ...session, mode: input.mode, cloud: input.cloud, error: null, messages: said(session.messages, 'you', input.text, this.now()) };
    return this.plan(next, next.step === 'tasks' ? 'tasks' : 'brief', roles, ownerWindowId);
  }

  /**
   * One message read against a settled build, and acted on. A question is answered and starts nothing; a delivery
   * action is carried out as its own run; new work or a correction gives the finished build back to the Planner.
   * When the message was kept while work ran, `record` is false: its words are already in the conversation.
   */
  private async settledMessage(
    projectId: string,
    text: string,
    models: Pick<BuildSendInput, 'mode' | 'cloud'>,
    ownerWindowId: number,
    record: boolean,
  ): Promise<BuildView> {
    const view = await this.read(projectId);
    const session = view.session;
    if (!session) return view;
    const roles = await this.roles(models.mode, models.cloud);
    const passed = view.queue?.tasks.filter((task) => task.state === 'passed').length ?? 0;
    const state = [
      'Build with me: the build has finished.',
      session.brief ? `The brief was: ${session.brief.title}. ${session.brief.building}` : 'No brief was kept.',
      view.queue ? `Tasks: ${view.queue.tasks.map((task) => `${task.title} (${task.state})`).join('; ') || '(none)'} ${passed} of ${view.queue.tasks.length} passed.` : 'No tasks were run.',
      session.messages.slice(-8).map((message) => `${message.role}: ${message.text.slice(0, 400)}`).join('\n'),
    ].join('\n');
    const conversationId = await this.ports.createConversation(projectId, `Answer: ${text}`.slice(0, 64));
    const { reading, problem } = await readLeadIntent({
      state, message: text, label: 'the Planner', mode: 'settled',
      ask: async (prompt) => {
        const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.planner), autonomy: 'plan', freshSession: true, toolRoundLimit: 1, focusedContext: true }, ownerWindowId);
        if (result.status !== 'completed') throw new Error(result.error || 'The Planner could not be reached.');
        return result.output;
      },
      fallback: this.readFallback(projectId, text, roles, ownerWindowId),
    }).catch((error: unknown): { reading: null; problem: string } => ({ reading: null, problem: messageOf(error) }));
    const intent = reading?.intent ?? '';
    const heard = (messages: BuildSession['messages']): BuildSession['messages'] => record ? said(messages, 'you', text, this.now()) : messages;
    if (intent === 'stop') {
      // Nothing is running here, so a stop has nothing to stop: the words are kept and said to be kept.
      await this.merge(projectId, (latest) => ({ ...latest, messages: said(heard(latest.messages), 'kai', 'Nothing is running, so there is nothing to stop. I have kept your words with the build.', this.now()) }));
      return this.read(projectId);
    }
    if (intent === 'question') {
      await this.merge(projectId, (latest) => ({ ...latest, messages: said(heard(latest.messages), 'kai', reading?.reply?.trim() || `I could not work out what to do with "${text.slice(0, 200)}" (${problem}), so I have kept it. Tell me what you would like about the finished build.`, this.now()) }));
      return this.read(projectId);
    }
    if (intent === 'delivery') {
      // Claimed before anything is awaited, so a second message cannot start a delivery run beside this one.
      if (this.planning.has(projectId)) throw new Error(BUSY);
      this.planning.set(projectId, `claim_${randomUUID()}`);
      let claimed: string;
      try {
        claimed = await this.ports.createConversation(projectId, `Delivery: ${text}`.slice(0, 64));
        this.planning.set(projectId, claimed);
        const started = await this.merge(projectId, (latest) => ({ ...latest, planning: claimed, error: null, messages: heard(latest.messages) }));
        void this.runDelivery(started, text, roles, ownerWindowId).catch(() => undefined);
      } catch (error) {
        this.planning.delete(projectId);
        throw error;
      }
      return this.read(projectId);
    }
    if (intent !== 'new-work' && intent !== 'correction') {
      // Both readings failed or said nothing usable: the words are kept and said to be kept, and nothing starts.
      await this.merge(projectId, (latest) => ({ ...latest, messages: said(heard(latest.messages), 'kai', `I could not work out what to do with "${text.slice(0, 200)}" (${problem}), so I have kept it. Nothing was started. Send it again or tell me what you would like.`, this.now()) }));
      return this.read(projectId);
    }
    // New work or a correction: the settled build gives way to the next piece of work. The brief stays: it is the
    // project's memory. The Planner is told which of the last build's checks could not show anything.
    const weak = view.queue?.tasks.filter((task) => task.checkNote?.startsWith('This check already passed')).map((task) => `“${task.title}” (${task.checkCommand})`) ?? [];
    const cleared = await this.merge(projectId, (latest) => {
      const messages = weak.length ? said(latest.messages, 'kai', `These checks passed before any work was done, so they showed nothing: ${weak.join(', ')}.`, this.now()) : latest.messages;
      return { ...latest, messages: heard(messages), step: 'describe' as const, tasks: [], questions: [], queueId: null, mode: models.mode, cloud: models.cloud, error: null };
    });
    return this.plan(cleared, 'brief', roles, ownerWindowId);
  }

  /**
   * A message typed while the Planner is working. It is read by the Planner model beside the live call — its own
   * read-only conversation, never the Planner's session — and acted on without restarting anything: a question is
   * answered, an answer or correction is kept for the work, new work is queued for the next planning round, and a
   * stop stops the Planner. A message that cannot be read is kept, and said to be kept, never dropped.
   */
  private async duringPlanner(session: BuildSession, input: BuildSendInput, ownerWindowId: number): Promise<BuildView> {
    const roles = await this.roles(input.mode, input.cloud);
    // While a delivery run carries out what the person asked for on the finished build, the run is KAI's, not the
    // Planner's; the reading machinery beside it stays the same.
    const delivering = session.step === 'build' || session.step === 'report';
    const state = [
      delivering
        ? 'Build with me: KAI is carrying out the delivery action you asked for on the finished build.'
        : `Build with me: the Planner is working, ${session.step === 'tasks' ? 'splitting the approved brief into tasks' : 'writing the brief from your description'}.`,
      session.brief ? `The brief so far: ${session.brief.title}. ${session.brief.building}` : 'No brief has been written yet.',
      session.questions.length ? `The Planner asked: ${session.questions.map((question) => question.text).join(' ')}` : null,
      session.messages.slice(-6).map((message) => `${message.role}: ${message.text.slice(0, 400)}`).join('\n'),
    ].filter((line): line is string => line !== null).join('\n');
    const conversationId = await this.ports.createConversation(input.projectId, `Answer: ${input.text}`.slice(0, 64));
    const { reading, problem } = await readLeadIntent({
      state, message: input.text, label: 'the Planner',
      ask: async (prompt) => {
        const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.planner), autonomy: 'plan', freshSession: true, toolRoundLimit: 1, focusedContext: true }, ownerWindowId);
        if (result.status !== 'completed') throw new Error(result.error || 'The Planner could not be reached.');
        return result.output;
      },
      fallback: this.readFallback(input.projectId, input.text, roles, ownerWindowId),
    }).catch((error: unknown): { reading: null; problem: string } => ({ reading: null, problem: messageOf(error) }));
    const intent = reading?.intent ?? 'answer';
    if (intent === 'stop') {
      this.planning.delete(input.projectId);
      const stopped = await this.load(input.projectId);
      this.ports.cancel(stopped?.planning ?? '');
      await this.write({ ...(stopped ?? session), planning: null, error: 'Stopped by you.' });
      return this.read(input.projectId);
    }
    const acknowledged = reading?.reply?.trim();
    if (intent === 'question' || intent === 'answer' || intent === 'correction') {
      // The words are kept with the work: the next planning round reads the session's messages, so an answer given
      // here reaches the Planner without restarting the call that is already running.
      const guidance = reading?.guidance?.trim() || (intent === 'answer' || intent === 'correction' ? input.text.trim() : '');
      await this.merge(input.projectId, (latest) => {
        let next = { ...latest, messages: said(latest.messages, 'you', input.text, this.now()) };
        if (guidance) next = { ...next, messages: said(next.messages, 'kai', `Kept with the work: ${guidance.slice(0, 2_000)}`, this.now()) };
        if (acknowledged) next = { ...next, messages: said(next.messages, 'kai', acknowledged, this.now()) };
        else if (!reading) next = { ...next, messages: said(next.messages, 'kai', `I could not work out what to do with "${input.text.slice(0, 200)}" (${problem}), so I have kept it with the work. Tell me if you want me to stop, change course, or just keep going.`, this.now()) };
        return next;
      });
      return this.read(input.projectId);
    }
    // New work: noted, and it starts as its own planning round once the Planner here settles.
    await this.merge(input.projectId, (latest) => {
      let next = { ...latest, messages: said(latest.messages, 'you', input.text, this.now()) };
      next = { ...next, messages: said(next.messages, 'kai', acknowledged || 'Noted as new work: it starts when the Planner here settles.', this.now()) };
      return { ...next, queuedMessages: [...next.queuedMessages, { id: `queued_${randomUUID()}`, text: input.text.trim().slice(0, 4_000), createdAt: this.now() }].slice(-20) };
    });
    return this.read(input.projectId);
  }

  /**
   * A message typed while the build itself is running. The build is not restarted and its tasks are not changed
   * mid-flight: a question is answered from the queue's own state, a correction is kept for the tasks that come
   * after the one running now, new work is queued for after the build, and a stop stops the build.
   */
  private async duringBuild(session: BuildSession, queue: TaskQueue, input: BuildSendInput, ownerWindowId: number): Promise<BuildView> {
    const roles = await this.roles(input.mode, input.cloud);
    const running = queue.tasks.find((task) => task.state === 'running');
    const state = [
      'Build with me: the task queue is building the approved brief.',
      `Brief: ${session.brief ? `${session.brief.title}. ${session.brief.building}` : '(none)'}`,
      `Tasks: ${queue.tasks.map((task) => `${task.title} (${task.state})`).join('; ') || '(none)'}`,
      running ? `Running now: ${running.title}. Check: ${running.checkCommand}` : 'No task is running this moment.',
    ].join('\n');
    const conversationId = await this.ports.createConversation(input.projectId, `Answer: ${input.text}`.slice(0, 64));
    const { reading, problem } = await readLeadIntent({
      state, message: input.text, label: 'the build',
      ask: async (prompt) => {
        const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.planner), autonomy: 'plan', freshSession: true, toolRoundLimit: 1, focusedContext: true }, ownerWindowId);
        if (result.status !== 'completed') throw new Error(result.error || 'The Planner could not be reached.');
        return result.output;
      },
      fallback: this.readFallback(input.projectId, input.text, roles, ownerWindowId),
    }).catch((error: unknown): { reading: null; problem: string } => ({ reading: null, problem: messageOf(error) }));
    const intent = reading?.intent ?? 'answer';
    if (intent === 'stop') {
      await this.stop(input.projectId);
      return this.read(input.projectId);
    }
    const acknowledged = reading?.reply?.trim();
    await this.merge(input.projectId, (latest) => {
      let next = { ...latest, messages: said(latest.messages, 'you', input.text, this.now()) };
      if (acknowledged) next = { ...next, messages: said(next.messages, 'kai', acknowledged, this.now()) };
      else if (!reading) next = { ...next, messages: said(next.messages, 'kai', `I could not work out what to do with "${input.text.slice(0, 200)}" (${problem}), so I have kept it. Tell me if you want me to stop, change course, or just keep going.`, this.now()) };
      if (intent === 'correction') {
        const guidance = reading?.guidance?.trim() || input.text.trim();
        next = { ...next, messages: said(next.messages, 'kai', `Kept as a correction for the tasks after this one: ${guidance.slice(0, 2_000)}`, this.now()) };
        next = { ...next, queuedMessages: [...next.queuedMessages, { id: `queued_${randomUUID()}`, text: `Correction for the next tasks: ${guidance.slice(0, 3_500)}`, createdAt: this.now() }].slice(-20) };
      } else if (intent === 'new-work') {
        next = { ...next, queuedMessages: [...next.queuedMessages, { id: `queued_${randomUUID()}`, text: input.text.trim().slice(0, 4_000), createdAt: this.now() }].slice(-20) };
      }
      return next;
    });
    return this.read(input.projectId);
  }

  async approveBrief(input: BuildApproveBriefInput, ownerWindowId: number): Promise<BuildView> {
    const { session } = await this.read(input.projectId);
    if (!session || (session.step !== 'brief' && session.step !== 'tasks')) throw new Error('There is no brief waiting for approval.');
    if (session.planning) throw new Error(BUSY);
    const roles = await this.roles(session.mode, session.cloud);
    const file = path.join(await this.ports.projectRoot(input.projectId), '.kai', 'brief.md');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, briefMarkdown(input.brief), 'utf8');
    return this.plan(
      { ...session, brief: input.brief, step: 'tasks', tasks: [], questions: [], error: null, messages: said(session.messages, 'kai', 'Brief approved and saved as .kai/brief.md. Split it into tasks.', this.now()) },
      'tasks',
      roles,
      ownerWindowId,
    );
  }

  async approveTasks(input: BuildApproveTasksInput, ownerWindowId: number): Promise<BuildView> {
    this.owners.set(input.projectId, ownerWindowId);
    const { session } = await this.read(input.projectId);
    if (!session || session.step !== 'tasks' || !session.brief) throw new Error('There is no task list waiting for approval.');
    if (session.planning) throw new Error(BUSY);
    const missing = input.tasks.find((task) => !task.check.trim());
    if (missing) throw new Error(`“${missing.title}” needs a check command before the build can start.`);
    const roles = await this.roles(input.mode, input.cloud);
    await this.checkLocalToolCalling(roles.worker);
    const brief = briefMarkdown(session.brief).slice(0, 6_000);
    const queue: TaskQueue = {
      schemaVersion: 1,
      id: `build_${randomUUID()}`,
      projectId: input.projectId,
      sourceConversationId: session.id,
      state: 'draft',
      settings: {
        ...runWith(roles.worker),
        ...paceSettings(input.pace, input.access ?? session.access, input.commit ?? session.commit),
        ...helpSettings(input.mode, roles),
        maxHelpUsd: chosenLimit(input.maxHelpUsd, session.maxHelpUsd),
        ownBranch: session.brief.title.slice(0, 200),
      },
      tasks: input.tasks.map((task) => ({
        id: `task_${randomUUID()}`,
        title: task.title,
        instructions: `${task.instructions}${BRIEF_MARK}${brief}`.slice(0, 20_000),
        allowedFiles: task.files,
        checkCommand: task.check,
        ...(task.onlyCheck === undefined ? {} : { onlyCheck: task.onlyCheck }),
        state: 'pending' as const,
        reason: null,
        conversationId: null,
      })),
      currentTaskId: null,
      updatedAt: this.now(),
    };
    const saved = await this.ports.queue.save(queue);
    // If it cannot start (another queue is running in this project), the list stays here to be approved later.
    await this.ports.queue.approve(saved.id, ownerWindowId);
    await this.write({ ...session, step: 'build', mode: input.mode, cloud: input.cloud, pace: input.pace, access: input.access ?? session.access, commit: input.commit ?? session.commit, maxHelpUsd: input.maxHelpUsd === undefined ? session.maxHelpUsd : input.maxHelpUsd, tasks: input.tasks, queueId: saved.id, error: null });
    return this.read(input.projectId);
  }

  /** Goes on after a pause, or tries again from the first task that has not passed. */
  async continue(projectId: string, ownerWindowId: number, pace?: BuildPace, help?: BuildHelpChoice): Promise<BuildView> {
    this.owners.set(projectId, ownerWindowId);
    const { session, queue } = await this.read(projectId);
    if (!session?.queueId || !queue) throw new Error('There is no build to continue.');
    if (pace) await this.ports.queue.setPace(session.queueId, paceSettings(pace, session.access, session.commit));
    const chosen = await this.useHelp(session, help);
    await this.ports.queue.approve(session.queueId, ownerWindowId);
    await this.write({ ...chosen, step: 'build', pace: pace ?? session.pace, error: null });
    return this.read(projectId);
  }

  /** Tries a task again, leaves it out, takes it, puts its files back or brings them back. */
  async taskAction(projectId: string, taskId: string, action: BuildTaskAction, ownerWindowId: number, change?: BuildTaskChange, help?: BuildHelpChoice): Promise<BuildView> {
    this.owners.set(projectId, ownerWindowId);
    let { session } = await this.read(projectId);
    if (!session?.queueId) throw new Error('There is no build here.');
    // Asked while the build runs, and changes nothing about the session.
    if (action === 'skip-review') {
      await this.ports.queue.skipReview(session.queueId);
      return this.read(projectId);
    }
    if (action === 'retry') {
      session = await this.useHelp(session, help);
      await this.ports.queue.retry(session.queueId!, taskId, ownerWindowId, change);
    }
    else if (action === 'skip') await this.ports.queue.skip(session.queueId!, taskId);
    else if (action === 'undo') await this.ports.queue.undo(session.queueId!, taskId);
    else if (action === 'accept') await this.ports.queue.accept(session.queueId!, taskId);
    else if (action === 'commit') await this.ports.queue.commit(session.queueId!);
    else if (action === 'claim') await this.ports.queue.claim(session.queueId!, taskId);
    else if (action === 'judge') await this.ports.queue.judge(session.queueId!, taskId, ownerWindowId);
    else await this.ports.queue.bringBack(session.queueId!, taskId);
    await this.write({ ...session, step: 'build', error: null });
    return this.read(projectId);
  }

  /** Gives a build that is about to go on the helpers chosen now, and returns the session that says so. */
  private async useHelp(session: BuildSession, help?: BuildHelpChoice): Promise<BuildSession> {
    const mode = help?.mode ?? session.mode;
    const cloud = help ? help.cloud : session.cloud;
    const maxHelpUsd = help?.maxHelpUsd === undefined ? session.maxHelpUsd : help.maxHelpUsd;
    const roles = await this.roles(mode, cloud);
    await this.ports.queue.configure(session.queueId!, {
      ...runWith(roles.worker),
      ...helpSettings(mode, roles),
      maxHelpUsd: chosenLimit(maxHelpUsd),
      ownBranch: session.brief?.title.slice(0, 200),
    });
    return { ...session, mode, cloud, maxHelpUsd };
  }

  async setPace(projectId: string, pace: BuildPace, access?: BuildAccess, commit?: BuildCommit, runOnItsOwn?: boolean): Promise<BuildView> {
    const { session, queue } = await this.read(projectId);
    const current = session ?? this.fresh(projectId);
    const allowed = access ?? current.access;
    const commits = commit ?? current.commit;
    if (current.queueId) await this.ports.queue.setPace(current.queueId, paceSettings(pace, allowed, commits));
    // The task running now started with the old access, so it is told as well.
    const running = queue?.tasks.find((task) => task.state === 'running')?.conversationId;
    if (access && running) this.ports.setFullAccess?.(running, access === 'full');
    // Not while planning: the Planner's reply is written over the session it started with.
    if (!current.planning) await this.write({ ...current, pace, access: allowed, commit: commits, ...(runOnItsOwn !== undefined ? { runOnItsOwn } : {}) });
    return this.read(projectId);
  }

  async stop(projectId: string): Promise<BuildView> {
    const { session } = await this.read(projectId);
    if (!session) return { session: null, queue: null };
    if (session.planning) {
      this.planning.delete(projectId);
      this.ports.cancel(session.planning);
      await this.write({ ...session, planning: null, error: 'Stopped by you.' });
    } else if (session.queueId) {
      const stopped = await this.ports.queue.stop(session.queueId);
      // A stopped build says so in the conversation, once, from what had actually passed by then.
      const latest = await this.load(projectId);
      const closingId = `build_closing_${session.queueId}`;
      if (latest && !latest.messages.some((message) => message.id === closingId)) {
        const passed = stopped?.tasks.filter((task) => task.state === 'passed').length ?? 0;
        const text = leadClosingText('stopped', {
          goal: latest.brief?.title,
          detail: stopped ? `${passed} of ${stopped.tasks.length} tasks had passed.` : '',
        });
        await this.write({ ...latest, messages: [...latest.messages, { id: closingId, role: 'kai' as const, text, createdAt: this.now() }].slice(-200) });
      }
    }
    return this.read(projectId);
  }

  /** Puts this piece of work away. The brief file in the project stays. */
  async reset(projectId: string): Promise<BuildView> {
    await this.stop(projectId);
    await this.writing;
    await fs.rm(this.file(projectId), { force: true });
    return { session: null, queue: null };
  }

  private async plan(session: BuildSession, stage: PlannerStage, roles: BuildRoles, ownerWindowId: number): Promise<BuildView> {
    if (this.planning.has(session.projectId)) throw new Error(BUSY);
    // Claimed before anything is awaited, so two messages cannot both start a Planner.
    const claim = `claim_${randomUUID()}`;
    this.planning.set(session.projectId, claim);
    let started: BuildSession;
    try {
      await this.checkLocalToolCalling(roles.planner);
      const conversationId = await this.ports.createConversation(session.projectId, `Plan: ${session.brief?.title ?? session.messages.at(-1)?.text ?? 'Build with me'}`.slice(0, 64));
      this.planning.set(session.projectId, conversationId);
      started = await this.write({ ...session, planning: conversationId });
    } catch (error) {
      this.planning.delete(session.projectId);
      throw error;
    }
    void this.runPlanner(started, stage, roles, ownerWindowId).catch(() => undefined);
    return { session: started, queue: null };
  }

  private async runPlanner(session: BuildSession, stage: PlannerStage, roles: BuildRoles, ownerWindowId: number): Promise<void> {
    const conversationId = session.planning!;
    const current = (): boolean => this.planning.get(session.projectId) === conversationId;
    const ask = async (prompt: string, toolRoundLimit: number = READ_ROUNDS[stage]): Promise<string> => {
      const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.planner), autonomy: 'plan', freshSession: true, toolRoundLimit, focusedContext: true }, ownerWindowId);
      if (result.status !== 'completed' || !result.output.trim()) throw new Error(result.error || 'The Planner did not finish its reply.');
      return result.output;
    };
    let patch: Partial<BuildSession>;
    try {
      const known = await this.notes(session.projectId);
      const plannerIsLocal = roles.planner.api ? runsOnOwnHardware(roles.planner, await this.ports.settings()) : false;
      const prompt = plannerPrompt(session, stage, known, plannerIsLocal);
      const first = await ask(prompt);
      let reply: PlannerReply;
      try {
        reply = parsePlannerReply(first, stage);
      } catch (error) {
        if (!current()) return;
        // One chance to put the reply right, with what was wrong with it.
        reply = parsePlannerReply(await ask(`${prompt.slice(0, 14_000)}\n\nYour last reply could not be used (${messageOf(error).slice(0, 300)}). Do not read anything more. Reply again with only the JSON object.\nLast reply:\n${first.slice(0, 3_000)}`, 1), stage);
      }
      if (stage === 'tasks' && current()) {
        let concerns = checkTaskList(reply.tasks);
        if (concerns.length) {
          try {
            const revised = parsePlannerReply(await ask(reviseTasksPrompt(first, concerns), 1), 'tasks');
            reply = revised;
            concerns = checkTaskList(reply.tasks);
          } catch {
            // A failed revision never makes the original task list unusable.
          }
          if (concerns.length) {
            const titles = [...new Set(concerns.map(({ title }) => `“${title}”`))].slice(0, 4);
            reply.say = [reply.say, `These tasks may still be too large or unchecked: ${titles.join(', ')}. You can edit them before approving.`].filter(Boolean).join(' ');
          }
        }
      }
      let tasks = stage === 'tasks' ? await this.markWeakChecks(session.projectId, reply.tasks) : [];
      const weak = tasks.filter((task) => task.weakCheck);
      if (weak.length && current()) {
        // One more look at checks that could pass with no work done. What came first stands if this cannot be used.
        try {
          const better = parsePlannerReply(await ask(`${prompt.slice(0, 12_000)}\n\nYou wrote these tasks:\n${JSON.stringify(reply.tasks).slice(0, 5_000)}\n\nThese checks can pass before any work is done, because the test files they run already exist: ${weak.map((task) => `“${task.title}” (${task.check})`).join('; ').slice(0, 1_500)}. Give each such task a new test file of its own, name it in "files", and make the check run it. Reply again with the whole task list.`, REVISE_ROUNDS), stage);
          const marked = await this.markWeakChecks(session.projectId, better.tasks);
          if (marked.length && marked.filter((task) => task.weakCheck).length < weak.length) tasks = marked;
        } catch {
          // The first list is still usable, and says which checks are weak.
        }
      }
      await this.remember(session.projectId, reply.notes);
      patch = stage === 'tasks'
        ? { step: 'tasks', tasks, questions: [] }
        : { step: reply.brief ? 'brief' : 'describe', questions: reply.questions, brief: reply.brief ?? session.brief };
      const words = [reply.say, ...reply.questions.map((question, index) => `${index + 1}. ${question.text}`)].filter(Boolean).join('\n');
      if (words) patch.messages = said(session.messages, 'planner', words, this.now());
    } catch (error) {
      patch = { error: messageOf(error).slice(0, 2_000) };
    }
    if (!current()) return;
    // The session is re-read inside the write queue, so words kept while this round ran (an answer, a correction,
    // a question answered beside it) are never written over by the round's own patch.
    await this.merge(session.projectId, (latest) => ({
      ...latest,
      ...patch,
      ...(patch.messages
        ? { messages: [...latest.messages, ...patch.messages.filter((message) => !latest.messages.some((kept) => kept.id === message.id))].slice(-200) }
        : {}),
      planning: null,
    }));
    if (current()) this.planning.delete(session.projectId);
    // New work typed while the Planner was working starts as its own planning round from here, on the same session.
    const settled = await this.load(session.projectId);
    const queued = settled?.queuedMessages ?? [];
    if (settled && queued.length && this.planning.get(session.projectId) === undefined && !this.handingOff.has(session.projectId)) {
      // A stop ends the queued hand-off too: nothing new starts after "Stopped by you." on its own.
      const roles = settled.error === 'Stopped by you.' ? null : await this.roles(settled.mode, settled.cloud).catch(() => null);
      if (roles && this.planning.get(session.projectId) === undefined) {
        const request = queued.map((item) => item.text).join('\n\n').slice(0, 8_000);
        const next = { ...settled, messages: said(settled.messages, 'you', request, this.now()), queuedMessages: [], step: 'describe' as const, tasks: [], questions: [], queueId: null };
        try {
          await this.plan(next, 'brief', roles, ownerWindowId);
        } catch {
          // The words are already kept in the session; a failed hand-off says so rather than failing silently.
          await this.merge(session.projectId, (latest) => ({ ...latest, queuedMessages: queued, error: 'The new work you typed could not be started. Send it again.' })).catch(() => undefined);
        }
      }
    }
  }

  /**
   * Carries out a delivery action the person asked for on a settled build: the commit, push, rebuild, package,
   * install or run they asked for, and nothing else. It closes once, from its own facts: the run's own words when it
   * completed, and an honest failure line when it did not. A claimed commit or push is checked against the project's
   * own git facts before those words are repeated. A stop cancels it through `session.planning`, so no closing is
   * written for a run that was stopped.
   */
  private async runDelivery(session: BuildSession, words: string, roles: BuildRoles, ownerWindowId: number): Promise<void> {
    const conversationId = session.planning!;
    const current = (): boolean => this.planning.get(session.projectId) === conversationId;
    let failed = false;
    let facts: { words?: string; detail?: string } = {};
    // A delivery is never broken by the check that reads the git facts, so a failed read comes back null.
    const readFacts = async (root: string): Promise<DeliveryGitFacts | null> => {
      try { return await (this.ports.deliveryFacts ?? readDeliveryGitFacts)(root); }
      catch { return null; }
    };
    try {
      const root = await this.ports.projectRoot(session.projectId);
      const project = path.basename(root);
      // The git facts before the run, so a claimed commit or push can be checked against what really happened.
      const before = await readFacts(root);
      // The deliveries this project has had that worked, so the next one starts from what already did.
      const notes = (await this.notes(session.projectId)).filter((note) => note.startsWith('Delivery that worked: ')).slice(-4);
      // The delivery run is the one call that may ask the person to approve a command; `ask` is read-only.
      const run = this.ports.run ?? this.ports.ask;
      const result = await run({
        conversationId,
        prompt: deliveryPrompt(words, { goal: session.brief?.title, project, access: session.access, notes }),
        ...runWith(roles.worker),
        autonomy: session.access === 'full' || session.runOnItsOwn ? 'full' : 'ask',
        freshSession: true,
        focusedContext: false,
      }, ownerWindowId);
      if (result.status === 'completed') {
        facts = { words: result.output.trim().slice(0, 4_000) };
        const shortfall = deliveryShortfall(words, before, await readFacts(root));
        if (shortfall) {
          // The run said it was done, but the project's own git says the commit or push is not there: say so plainly.
          failed = true;
          const said = result.output.trim().slice(0, 1_500);
          facts = { detail: `The run reported it was done, but ${shortfall}${said ? ` What the run said: ${said}` : ''}` };
        } else if (current()) {
          // A delivery that worked is remembered, so the next one starts from the commands that already did.
          await this.remember(session.projectId, [deliveryNote(words, result.output)]).catch(() => undefined);
        }
      } else { failed = true; facts = { detail: result.error || 'The delivery run did not finish.' }; }
    } catch (error) {
      failed = true;
      facts = { detail: messageOf(error) };
    } finally {
      // Only while this claim still stands: a stop has already cleared it, and a stopped run gets no closing.
      if (current()) {
        await this.merge(session.projectId, (latest) => ({
          ...latest,
          planning: null,
          messages: said(latest.messages, 'kai', leadClosingText(failed ? 'failed' : 'completed', facts), this.now()),
        })).catch(() => undefined);
        this.planning.delete(session.projectId);
      }
    }
  }

  /** What the Planner noted about the project, which outlives any one piece of work. */
  private async notes(projectId: string): Promise<string[]> {
    try {
      const saved: unknown = JSON.parse(await fs.readFile(this.notesFile(projectId), 'utf8'));
      return Array.isArray(saved) ? saved.filter((note): note is string => typeof note === 'string').slice(-NOTES_KEPT) : [];
    } catch {
      return [];
    }
  }

  private async remember(projectId: string, notes: readonly string[]): Promise<void> {
    if (!notes.length) return;
    const all = [...new Set([...await this.notes(projectId), ...notes])].slice(-NOTES_KEPT);
    // Losing a note costs only a little reading next time, so it never fails a reply.
    await fs.mkdir(this.directory, { recursive: true }).then(() => fs.writeFile(this.notesFile(projectId), JSON.stringify(all, null, 2), 'utf8')).catch(() => undefined);
  }

  private notesFile(projectId: string): string {
    return this.file(projectId).replace(/\.json$/, '.notes.json');
  }

  /** The Planner splits a description of a whole app into features. Nothing is saved: the person edits it first. */
  async draftFeatures(projectId: string, description: string, models: ModelChoice, ownerWindowId: number): Promise<ProjectFeaturesInput['features']> {
    const roles = await this.roles(models.mode, models.cloud);
    const conversationId = await this.ports.createConversation(projectId, `Features: ${description}`.slice(0, 64));
    const known = await this.notes(projectId);
    const ask = async (prompt: string, toolRoundLimit: number): Promise<string> => {
      const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.planner), autonomy: 'plan', freshSession: true, toolRoundLimit, focusedContext: true }, ownerWindowId);
      if (result.status !== 'completed' || !result.output.trim()) throw new Error(result.error || 'The Planner did not finish its reply.');
      return result.output;
    };
    const prompt = featurePrompt(description, known);
    const first = await ask(prompt, READ_ROUNDS.brief);
    try {
      return parseFeatureReply(first);
    } catch (error) {
      return parseFeatureReply(await ask(`${prompt.slice(0, 14_000)}\n\nYour last reply could not be used (${messageOf(error).slice(0, 300)}). Do not read anything more. Reply again with only the JSON object.\nLast reply:\n${first.slice(0, 3_000)}`, 1));
    }
  }

  /** The Lead's answer to a question about a feature. The cloud model leads when there is one. */
  async leadAnswer(projectId: string, asked: { question: string; detail: string | null; choices: Array<{ id: string; label: string }> }, models: ModelChoice, ownerWindowId: number): Promise<{ choiceId: string | null; text: string | null } | null> {
    const roles = await this.roles(models.mode, models.cloud);
    const lead = roles.rescue ?? roles.planner;
    const conversationId = await this.ports.createConversation(projectId, `Lead: ${asked.question}`.slice(0, 64));
    const prompt = leadPrompt(asked.question, asked.detail, asked.choices);
    const ask = (what: string) => this.ports.ask({ conversationId, prompt: what, ...runWith(lead), autonomy: 'plan', freshSession: true, toolRoundLimit: 6, focusedContext: true }, ownerWindowId);
    const result = await ask(prompt);
    if (result.status !== 'completed') return null;
    const problem = leadReplyProblem(result.output, asked.choices);
    if (problem === null) return parseLeadReply(result.output, asked.choices);
    // One chance to put the reply right, with what was wrong with it.
    const retry = await ask(`${prompt}\n\nYour last reply could not be used (${problem}). Reply with only the JSON block between the two marker lines.`);
    return retry.status === 'completed' ? parseLeadReply(retry.output, asked.choices) : null;
  }

  /** What a task is about to do, or what it changed, explained to someone who is learning. */
  async explain(projectId: string, taskId: string, ownerWindowId: number): Promise<{ text: string }> {
    const { session, queue } = await this.read(projectId);
    const task = queue?.tasks.find((item) => item.id === taskId);
    if (!session?.queueId || !task) throw new Error('That task is not in this build.');
    const roles = await this.roles(session.mode, session.cloud);
    // Explaining is reading, not building, so a person's own gateway uses its general model for it.
    const model = roles.worker.api?.model === 'gateway/coding' ? { ...roles.worker, api: { ...roles.worker.api, model: 'gateway/general' } } : roles.worker;
    const changes = task.checkpoint ? await this.ports.queue.changesOf(session.queueId, taskId) : [];
    const conversationId = await this.ports.createConversation(projectId, `Explain: ${task.title}`.slice(0, 64));
    const result = await this.ports.ask({
      conversationId, prompt: explainPrompt({ title: task.title, instructions: task.instructions.split(BRIEF_MARK)[0] ?? '', check: task.checkCommand }, changes),
      ...runWith(model), autonomy: 'plan', freshSession: true, toolRoundLimit: 4, focusedContext: true,
    }, ownerWindowId);
    if (result.status !== 'completed' || !result.output.trim()) throw new Error(result.error || 'The model did not finish its explanation.');
    return { text: result.output.trim().slice(0, 8_000) };
  }

  /** Says which checks may pass before any work is done: those that run only test files the project already has. */
  private async markWeakChecks(projectId: string, tasks: BuildTask[]): Promise<BuildTask[]> {
    const root = await this.ports.projectRoot(projectId);
    return Promise.all(tasks.map(async ({ weakCheck: _said, ...task }) => {
      const files = task.onlyCheck ? [] : testFilesIn(task.check);
      const exist = await Promise.all(files.map((file) => fs.access(path.resolve(root, file)).then(() => true, () => false)));
      return files.length && exist.every(Boolean) ? { ...task, weakCheck: true } : task;
    }));
  }

  /**
   * One more reading attempt on a different model: the Worker reads when the Planner's two replies could not be
   * used. Undefined when both roles are the same model, where another attempt would change nothing. Its own
   * conversation is created only when the fallback is actually used.
   */
  private readFallback(projectId: string, text: string, roles: BuildRoles, ownerWindowId: number): LeadAsk | undefined {
    if (JSON.stringify(runWith(roles.planner)) === JSON.stringify(runWith(roles.worker))) return undefined;
    return async (prompt: string) => {
      const conversationId = await this.ports.createConversation(projectId, `Read: ${text}`.slice(0, 64));
      const result = await this.ports.ask({ conversationId, prompt, ...runWith(roles.worker), autonomy: 'plan', freshSession: true, toolRoundLimit: 1, focusedContext: true }, ownerWindowId);
      if (result.status !== 'completed') throw new Error(result.error || 'The Worker could not be reached.');
      return result.output;
    };
  }

  private async roles(mode: BuildSendInput['mode'], cloud: RoleTarget | null): Promise<BuildRoles> {
    const choice = buildChoice(mode, { settings: await this.ports.settings(), cloud });
    if ('unavailable' in choice) throw new Error(choice.unavailable);
    return choice.roles;
  }

  private async checkLocalToolCalling(target: RoleTarget): Promise<void> {
    if (!this.ports.probeToolCalling || !target.api) return;
    const settings = await this.ports.settings();
    if (!runsOnOwnHardware(target, settings)) return;
    try { await this.ports.probeToolCalling(target.api); }
    catch (error) {
      throw new Error(`The selected local model could not pass the tool-call readiness check: ${error instanceof Error ? error.message : String(error)}. Run Settings → Providers → Probe, or choose a model that supports tool calls.`);
    }
  }

  private fresh(projectId: string): BuildSession {
    return { schemaVersion: 1, id: `buildsession_${randomUUID()}`, projectId, step: 'describe', mode: 'own', cloud: null, pace: 'between', access: 'ask', runOnItsOwn: false, commit: 'ask', messages: [], questions: [], brief: null, tasks: [], queueId: null, planning: null, queuedMessages: [], error: null, updatedAt: this.now() };
  }

  private now(): string { return this.ports.now?.() ?? new Date().toISOString(); }

  private file(projectId: string): string {
    return path.join(this.directory, `${encodeURIComponent(projectId).replace(/\./g, '%2E')}.json`);
  }

  private async load(projectId: string): Promise<BuildSession | null> {
    await this.writing;
    try {
      return buildSessionSchema.parse(JSON.parse(await fs.readFile(this.file(projectId), 'utf8')));
    } catch {
      return null;
    }
  }

  private async write(session: BuildSession): Promise<BuildSession> {
    const saved = buildSessionSchema.parse({ ...session, updatedAt: this.now() });
    const next = this.writing.then(async () => { await this.storeSession(saved); });
    this.writing = next.catch(() => undefined);
    await next;
    return saved;
  }

  private async storeSession(saved: BuildSession): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    const temporary = `${this.file(saved.projectId)}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(saved, null, 2), 'utf8');
    await replaceFile(temporary, this.file(saved.projectId));
  }

  private async readStored(projectId: string): Promise<BuildSession | null> {
    try {
      return buildSessionSchema.parse(JSON.parse(await fs.readFile(this.file(projectId), 'utf8')));
    } catch {
      return null;
    }
  }

  /**
   * Applies a change to the session as it is on disk right now, inside the write queue: words kept while a round
   * runs — an answer, a correction, a question answered beside it — are never written over by that round's patch.
   */
  private async merge(projectId: string, change: (latest: BuildSession) => BuildSession): Promise<BuildSession> {
    const next = this.writing.then(async () => {
      const latest = await this.readStored(projectId);
      if (!latest) throw new Error('This build session no longer exists.');
      const saved = buildSessionSchema.parse({ ...change(latest), updatedAt: this.now() });
      await this.storeSession(saved);
      return saved;
    });
    this.writing = next.then(() => undefined, () => undefined);
    return next;
  }
}

const paceSettings = (pace: BuildPace, access: BuildAccess, commit: BuildCommit): { autonomy: 'ask' | 'autoEdit' | 'full'; pauseBetween: boolean; unattended: boolean; autoCommit: boolean } => ({
  autoCommit: commit === 'auto',
  // Overnight there is nobody to approve a command; the build rules still refuse what destroys or publishes.
  autonomy: access === 'full' || pace === 'overnight' ? 'full' : pace === 'watch' ? 'ask' : 'autoEdit',
  pauseBetween: pace === 'watch' || pace === 'between',
  unattended: pace === 'overnight',
});

/** The first limit that was chosen, where null is the choice of no limit; else the usual one. */
function chosenLimit(...choices: Array<number | null | undefined>): number | null {
  const chosen = choices.find((value) => value !== undefined);
  return chosen === undefined ? DEFAULT_HELP_USD : chosen;
}

/**
 * Who reads a task's changes and who steps in when it keeps failing. On your own hardware another model of your gateway
 * reviews, or a fresh run of the same one when there is no other, and nothing ever goes to a paid service.
 */
/** The test files a check names, such as `test/store.test.js`. */
function testFilesIn(check: string): string[] {
  return check.split(/\s+/).map((word) => word.replace(/^["']|["']$/g, ''))
    .filter((word) => /\.[a-z]{1,5}$/i.test(word) && /(?:^|[/\\._-])(?:tests?|spec)(?:[/\\._-]|$)/i.test(word) && !word.includes('*'));
}

/** Another of your gateway's models to read what its coding model wrote. Null when the Worker is not that model. */
function secondOwnModel(worker: RoleTarget): RoleTarget | null {
  const { api } = worker;
  if (worker.execution !== 'api' || api?.provider !== 'openai-compatible' || !/^gateway\/coding$/i.test(api.model ?? '')) return null;
  return { ...worker, api: { ...api, model: SECOND_OWN_MODEL } };
}

type HelpSettings = Pick<TaskQueue['settings'], 'reviewer' | 'rescue' | 'backupReviewer' | 'takeoverReviewer'>;

function helpSettings(mode: BuildSendInput['mode'], roles: BuildRoles): HelpSettings {
  const second = secondOwnModel(roles.worker);
  if (mode === 'own') {
    const worker = runWith(roles.worker);
    return { reviewer: second ? runWith(second) : worker, backupReviewer: second ? worker : null, takeoverReviewer: null, rescue: null };
  }
  const cloud = roles.rescue ? runWith(roles.rescue) : null;
  return { reviewer: cloud, rescue: cloud, backupReviewer: null, takeoverReviewer: cloud && second ? runWith(second) : null };
}

function said(messages: readonly BuildMessage[], role: BuildMessage['role'], text: string, createdAt: string): BuildMessage[] {
  return [...messages, { id: `msg_${randomUUID()}`, role, text: text.slice(0, 20_000), createdAt }].slice(-200);
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
