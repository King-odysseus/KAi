import { lenient } from '@kai/contracts';
import { inScope, WEAKER_TEST_NOTICE } from './change-guard';
import {
  AUTO_SPLIT_SENTINEL,
  architectSplitActive,
  autoSplitDirectiveSchema,
  type AgentRunRequest,
  type AgentRunResult,
  type AppSettings,
  type ArchitectBrief,
  type AutonomyMode,
  type RoleTarget,
  type RouteMode,
  type RunScore,
  classifyWork,
  type AutoLogEntry,
  type AutoProviderRef,
  type AutoSplitDirective,
  type AutoStartInput,
  type AutoStatus,
  type AutoWaitReason,
  type ConversationRecord,
  type Plan,
  type PlanItem,
  openPlanItems,
  openPlanReminder,
  planIsUnfinished,
} from '@kai/contracts';
import {
  correctionPrompt,
  implementerAutonomy,
  implementerIsStuck,
  namedStuckCause,
  repeatsItself,
  sameStuckReason,
  stuckReason,
  implementPrompt,
  REVISIONS_BEFORE_STEP_IN,
  stepReviewNote,
  type Reviewed,
  RunStoppedError,
  type ArchitectCoach,
  type CoachContext,
  ArchitectBriefError,
  foreignFolderPlanNote,
  foreignFolderWarning,
  isSmallBuilder,
  stepPrompt,
  nothingLeftMessage,
  readyToCommit,
  forgetRunBrief,
} from './architect-loop';
import { followUpText, startNextPiece } from './architect-ledger';
import { foreignFolders } from './task-folders';
import { forgetSupervisionStop, takeSupervisionStop } from './cloud-supervision';
import { stepFilePath } from './step-file';
import { formatDuration } from './autopilot';
import type { WorkState } from './work-state';
import { cooldownMs, detectRateLimit, RequestPacer, sleepAbortable } from './rate-limit';
import { diagnoseRun, diagnosisLine } from './run-doctor';
import { isPublishStep } from './publishing-state';

/**
 * Auto mode: one task, one conversation, worked on its own until the agent says it is finished.
 *
 * The finish is the agent's own, read from the plan it keeps in `.kai/plans/<conversation>.json` through `update_plan`: while that
 * plan still has items open, Auto hands the run back to it with what is left; when the plan is done, the task is
 * done. A check command does not define the ending — it confirms it, in the person's own terms, and a failure is
 * handed straight back to the agent. That is the shape Claude Code's loop has: the model works, says what is left,
 * and stops when there is nothing left, and an independent test confirms rather than decides.
 *
 * It is deliberately not the Studio's Autopilot. That one walks a board of cards and closes each through the board's
 * own rule; this one carries a single task across turns. The two share the rate-limit vocabulary and nothing else,
 * which is why the board loop is left alone.
 *
 * The one judgement Auto adds is the provider: when the CLI's usage window is spent it moves to the API model and
 * keeps working, then returns to the CLI once the window reopens. Everything it cannot decide - an approval, a wall
 * it keeps hitting, a spent window with nowhere to go - it stops and asks about.
 */

const LOG_LIMIT = 60;
const TAIL_CHARS = 2_500;
/** How many times one task may hand its remainder to a fresh tab before Auto refuses to split again. */
export const MAX_SPLIT_DEPTH = 3;
/** Resting time allowed after a burst limit before Auto gives up on the provider entirely. */
const MAX_REST_WITHOUT_PROGRESS_MS = 9 * 3_600_000;

export interface AutoCheckResult {
  passed: boolean;
  exitCode: number | null;
  output: string;
  /** True when KAI stopped the check at its time limit. The check did not fail; it never finished. */
  timedOut?: boolean;
}

/** What the Direct API provider can do right now, read once and cached for the run. */
export interface AutoProviderCapability {
  available: boolean;
  name: string;
  model: string | null;
}

/**
 * Remembers when a CLI agent's usage window reopens, keyed by the agent rather than the conversation: the window
 * belongs to the subscription. A port rather than a file so the loop does no I/O of its own, the way every other
 * port here works, and so a test can drive it without touching the disk.
 */
export interface AutoWindowPort {
  /** The reopen time for an agent, or null when it is unknown or already past. */
  resumeAt(agentId: string, now?: number): Promise<string | null>;
  set(agentId: string, iso: string): Promise<void>;
  clear(agentId: string): Promise<void>;
}

export interface AutoSessionPorts {
  settings?(): Promise<AppSettings>;
  /** Whether the working turns run on the person's own models, where a second attempt costs time and no money. */
  ownHardware?(input: AutoStartInput): Promise<boolean>;
  /** The step file for a local builder: written per stepped brief, ticked per step, its notes read by the Architect. */
  writeSteps?(projectId: string, conversationId: string, brief: ArchitectBrief, task: string): Promise<string>;
  tickStep?(projectId: string, conversationId: string, index: number): Promise<void>;
  /** Makes the brief's steps the task plan (and ticking a step ticks the plan), so the plan is the Architect's. */
  seedPlan?(projectId: string, conversationId: string, steps: readonly string[]): Promise<void>;
  stepNotes?(projectId: string, conversationId: string): Promise<string>;
  /**
   * Why a run in this conversation cannot commit or push (a build run, or a project with no repository or no remote),
   * or null when it can. A plan item that is only a commit or push is then left for the person, not chased.
   */
  publishingNote?(projectId: string, conversationId: string, task: string): Promise<string | null>;
  getConversation(conversationId: string): Promise<ConversationRecord | null>;
  saveConversation(conversation: ConversationRecord): Promise<ConversationRecord>;
  /** Opens a blank conversation for the task, or for a split's remainder. */
  createConversation(projectId: string, title: string): Promise<ConversationRecord>;
  runAgent(request: AgentRunRequest, ownerWindowId: number): Promise<AgentRunResult>;
  cancelAgent(conversationId: string): boolean;
  runCheck(projectId: string, command: string, signal: AbortSignal): Promise<AutoCheckResult>;
  /** The agent's own plan, which is how the task says it is finished. Null when it kept none. */
  readPlan(projectId: string, conversationId: string): Promise<Plan | null>;
  /**
   * A second model's read of the plan against the task, added to the plan: the steps it named that the plan never
   * mentioned. Empty when the plan covers the task, null when there is no plan or no model to ask.
   */
  reviewPlan(projectId: string, conversationId: string, request: string): Promise<PlanItem[] | null>;
  /** What the check will and will not confirm about the files this run changed, or null when there is nothing to say. */
  checkCoverage(projectId: string, command: string, changedFiles: string[]): Promise<string | null>;
  changedFilesFor(projectId: string): Promise<string[]>;
  /** Files how a run went under the model that did it, so models can be compared on the person's own work. */
  recordScore?(score: Omit<RunScore, 'at'>): Promise<void>;
  /** What the project's files look like against `base` (or the current commit), so a run that changed none is known. */
  workState?(projectId: string, base: string | null): Promise<WorkState | null>;
  suggestCheck(projectId: string): Promise<string | null>;
  /**
   * The open project's folder, so a task naming another can be warned about before planning is paid for. Null when
   * there is no folder to compare against; a failure to read it never stops the run.
   */
  projectRoot?(projectId: string): Promise<string | null>;
  capability(): Promise<AutoProviderCapability>;
  /** Turns request pacing on for the Direct API runtime while a job runs, and off again after. */
  setPacer(pacer: RequestPacer | undefined): void;
  /** Takes the window to the conversation the agent is working in, so the person can watch. */
  openConversation(ownerWindowId: number, conversation: ConversationRecord): void;
  /**
   * Puts the composer's own agent, mode, route and access back on the conversation when a split run ends: each role's
   * run records itself as the conversation's agent, and a tab reopened elsewhere would otherwise show the last role.
   */
  restoreComposer?(conversationId: string, composer: { agent: AutoStartInput['agent']; execution: 'cli' | 'api'; route: RouteMode; autonomy: AutonomyMode }): Promise<void>;
  /** Adds a tab for a split's remainder and takes the window to it. */
  openNewTab(ownerWindowId: number, conversation: ConversationRecord): void;
  announce(ownerWindowId: number, status: AutoStatus): void;
  now(): number;
}

interface ActiveAutoRun {
  controller: AbortController;
  ownerWindowId: number;
  done: Promise<void>;
  /** A commit or push this run cannot make has been named for the person once. */
  publishNoted?: boolean;
  /** The window has been taken to the conversation once; it is not dragged back on every turn. */
  opened: boolean;
  /** Set by `pause`: the loop stops starting turns until `resume`. */
  paused: boolean;
  /** The reason the loop is parked on right now, so `resume` knows what to reset. */
  pauseReason: AutoWaitReason | null;
  wake: (() => void) | null;
  /** Caps the person has already chosen to carry on past, so they do not stop the run again. */
  acknowledged: Set<AutoWaitReason>;
  /** Identical failures in a row, and the working tree they happened on, so a wall is told apart from slow work. */
  repeatSignature: string | null;
  repeatFiles: string | null;
  repeatCount: number;
  restStreak: number;
  restedMs: number;
  capability: AutoProviderCapability | null;
  /** What the person said while the run was live; it becomes the next turn's prompt in place of the plan reminder. */
  pendingAnswer: string | null;
  /** The one clean-context retry has been spent; the next dead end sets the task aside. */
  retried: boolean;
  /** How many times a check has failed in this run, for its score. */
  failedChecks: number;
  /** The next turn starts without the earlier turns. */
  cleanNext: boolean;
  /** Test changes that removed, changed or skipped a check, which a passing check cannot vouch for. */
  weakened: Set<string>;
  /** Those the person has already looked at. */
  accepted: Set<string>;
  /** Set when the Architect / Implementer split is on: the brief being worked from and how the review has gone. */
  architect: {
    /** What the composer showed when the run began, put back on the conversation when it ends. */
    composer: { agent: AutoStartInput['agent']; execution: 'cli' | 'api'; route: RouteMode; autonomy: AutonomyMode };
    brief: ArchitectBrief | null;
    /** Reviews in a row that sent the work back. */
    revisions: number;
    /** The failure the Architect last stepped in on, so it steps in once per wall rather than once per run. */
    steppedInOn: string | null;
    /** New briefs since a review last found something newly done. */
    stepIns: number;
    context: CoachContext;
    /** The brief step a local builder is on, when the brief was split into steps; null otherwise. */
    step?: number | null;
  } | null;
}

/**
 * The composer's agent, execution and model replaced by the Implementer's, so everything Auto already does around a
 * working turn (usage windows, the API fallback, the conversation's recorded settings) applies to the agent that is
 * actually doing the work. The split itself rides along untouched.
 */
export function withImplementer(input: AutoStartInput): AutoStartInput {
  const split = input.architect;
  if (!architectSplitActive(split)) return input;
  const target: RoleTarget = split.implementer;
  if (target.execution === 'api') {
    return {
      ...input,
      execution: 'api',
      route: 'direct',
      ...(target.api?.model ? { model: target.api.model } : {}),
    };
  }
  const { model: _composerModel, ...rest } = input;
  return {
    ...rest,
    execution: 'cli',
    agent: target.agent ?? input.agent,
    ...(target.model ? { model: target.model } : {}),
  };
}

/** A split's briefing, found only by the exact marker and the JSON after it - never by reading the prose around it. */
export function parseAutoSplitDirective(output: string): AutoSplitDirective | null {
  const index = output.lastIndexOf(AUTO_SPLIT_SENTINEL);
  if (index === -1) return null;
  const rest = output.slice(index + AUTO_SPLIT_SENTINEL.length);
  const start = rest.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let end = -1;
  for (let position = start; position < rest.length; position += 1) {
    if (rest[position] === '{') depth += 1;
    else if (rest[position] === '}') {
      depth -= 1;
      if (depth === 0) { end = position; break; }
    }
  }
  if (end === -1) return null;
  try {
    const parsed = lenient(autoSplitDirectiveSchema).safeParse(JSON.parse(rest.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Tells the model how to hand off work it cannot finish here, without letting it do so by accident in prose. */
function splitProtocol(): string {
  return `\n\nIf this task is bigger than one session can finish, hand the remainder over instead of stopping. End your reply with its own line:\n${AUTO_SPLIT_SENTINEL} {"title": "short name for the rest", "briefing": "exactly what is left, in enough detail that a fresh session carries on without you"}\nUse it only when you truly cannot finish the task here.`;
}

/**
 * The next step of a task that is not finished. Small on purpose: the model needs the failure, not a restatement.
 * A check nobody agreed on may be failing for reasons older than the run, and the model has to be free to say so.
 */
function continuationPrompt(command: string, failure: string, agreed: boolean): string {
  return [
    `The task is not finished: the check \`${command}\` did not pass.`,
    agreed
      ? 'Carry on in this conversation. Do not restate the plan; make the change and run the check again.'
      : ' If your own changes caused this, fix it and run the check again. If the failures come from something your changes did not touch, say so in a sentence or two and stop: do not edit unrelated code.',
    failure ? `\nThe check reported:\n${failure.slice(-TAIL_CHARS)}` : '',
    splitProtocol(),
  ].join('');
}

/** The whole task again, with what went wrong, for a turn that cannot see the earlier ones. */
function recoveryPrompt(task: string, command: string, why: string, changed: string[]): string {
  return [
    'Start this task again with a clear head. An earlier attempt got stuck, and you cannot see its conversation.',
    `\nThe task:\n${task}`,
    `\nWhy the earlier attempt stopped: ${why}`,
    changed.length ? `\nFiles with uncommitted changes, which may be half done: ${changed.slice(0, 30).join(', ')}` : '',
    command ? `\nIt is finished when \`${command}\` passes. Do not weaken the check or the tests.` : '',
    '\nRead the files that matter before changing anything, take a different approach, and update the saved plan.',
    splitProtocol(),
  ].filter(Boolean).join('\n');
}

/** Says a task was set aside, once a second attempt has been spent on it. */
function setAside(active: { retried: boolean }, detail: string): string {
  return active.retried ? `Set aside: a second attempt with a clean context did not get further. ${detail}` : detail;
}

/** The weakened-test notices a turn saved since this run began. */
function weakenedNotes(result: AgentRunResult | null, since: number): string[] {
  const events = (result?.conversation?.events ?? []) as Array<{ type?: string; message?: string; timestamp?: string }>;
  return events
    .filter((event) => event.type === 'notice' && event.message?.startsWith(WEAKER_TEST_NOTICE) && Date.parse(event.timestamp ?? '') >= since)
    .map((event) => event.message!.slice(WEAKER_TEST_NOTICE.length).trim());
}

/**
 * A stable signature of a failing check's output, for repeat detection only. Runners append timings ("Duration
 * 1.23s", "(1.6s)") that differ on every run and colour codes that differ by terminal, so the raw tail would make
 * the same failure read as a new one every time and the repeat detector would never reach its limit. What the model
 * and the person are shown keeps its raw form.
 */
export function checkFailureSignature(output: string): string {
  return output
    .slice(-400)
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|minutes?|mins?|seconds?|secs?|s|m)\b/gi, '<time>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Carries one composer task to its check, on its own, switching provider when the CLI's usage window runs out. */
export class DesktopAutoSession {
  private readonly runs = new Map<string, ActiveAutoRun>();
  private readonly statuses = new Map<string, AutoStatus>();

  constructor(
    private readonly ports: AutoSessionPorts,
    private readonly windows: AutoWindowPort,
    /** The Architect's side of a split run. Without it a run that asks for a split is refused, not quietly run alone. */
    private readonly coach?: ArchitectCoach,
  ) {}

  status(conversationId: string): AutoStatus | null {
    return this.statuses.get(conversationId) ?? null;
  }

  isRunning(conversationId: string): boolean {
    return this.runs.has(conversationId);
  }

  async start(requested: AutoStartInput, ownerWindowId: number, options: { opened?: boolean } = {}): Promise<AutoStatus> {
    if (architectSplitActive(requested.architect) && !this.coach) {
      throw new Error('The Architect / Implementer split is not available in this build.');
    }
    const input = withImplementer(requested);
    const conversation = await this.resolveConversation(input);
    const live = this.runs.get(conversation.id);
    if (live) {
      // The agent asked something and the person answered while the loop was parked or between turns. Refusing
      // left the answer sitting in the chat with nothing reading it; it becomes the next turn instead, and a run
      // parked on a repeated failure is given fresh attempts because a person has now said something new.
      const answer = input.prompt.trim();
      if (!answer) throw new Error('Auto is already running on this conversation.');
      live.pendingAnswer = answer;
      live.repeatSignature = null;
      live.repeatFiles = null;
      live.repeatCount = 0;
      live.retried = false;
      live.paused = false;
      live.wake?.();
      this.record(conversation.id, live.ownerWindowId, 'info', 'Your answer will be the next turn.');
      return this.statuses.get(conversation.id) ?? this.fresh(conversation, input, '');
    }
    // A blank box means the project's own test command, when there is one. With neither, the agent's plan is the
    // only account of the work and nothing confirms it — which is a legitimate way to run, not a reason to refuse.
    // The task's own check comes first: it is what was agreed for this piece of work.
    const command = input.taskScope?.checkCommand?.trim() || input.checkCommand.trim()
      || (await this.ports.suggestCheck(input.projectId).catch(() => null)) || '';
    let fallbackSaid = false;
    const active: ActiveAutoRun = {
      controller: new AbortController(),
      ownerWindowId,
      done: Promise.resolve(),
      opened: options.opened ?? false,
      paused: false,
      pauseReason: null,
      wake: null,
      acknowledged: new Set(),
      repeatSignature: null,
      repeatFiles: null,
      repeatCount: 0,
      restStreak: 0,
      restedMs: 0,
      capability: null,
      pendingAnswer: null,
      retried: false,
      failedChecks: 0,
      cleanNext: false,
      weakened: new Set(),
      accepted: new Set(),
      architect: architectSplitActive(input.architect)
        ? {
            composer: { agent: requested.agent, execution: requested.execution, route: requested.route, autonomy: requested.autonomy },
            brief: null,
            revisions: 0,
            stepIns: 0,
            steppedInOn: null,
            context: {
              split: input.architect,
              projectId: input.projectId,
              base: { conversationId: conversation.id, route: input.route, autonomy: input.autonomy, placeholderAgent: input.agent },
              ownerWindowId,
              firstTurn: {
                ...(input.goal ? { goal: input.goal } : {}),
                ...(input.skills?.length ? { skills: input.skills } : {}),
                ...(input.selectedPaths?.length ? { selectedPaths: input.selectedPaths } : {}),
                ...(input.contextChips?.length ? { contextChips: input.contextChips } : {}),
              },
              // Said the first time only; the status line keeps showing that a stand-in is working.
              onFallback: (message) => {
                if (fallbackSaid) return;
                fallbackSaid = true;
                this.record(conversation.id, ownerWindowId, 'warn', message);
              },
              // The run keeps its own log of the planning turns: an unreadable brief and a dropped plan step are
              // said in the run, not only in the app's diagnostics.
              onBriefFailure: (message) => this.record(conversation.id, ownerWindowId, 'warn', message),
              onLog: (message) => this.record(conversation.id, ownerWindowId, 'info', message),
            },
          }
        : null,
    };
    const state = this.fresh(conversation, input, command);
    this.runs.set(conversation.id, active);
    this.statuses.set(conversation.id, state);
    this.record(conversation.id, ownerWindowId, 'info', 'Auto started.');
    // Said once, up front, because it is what the run will be judged by and it is worth knowing before the work.
    this.record(conversation.id, ownerWindowId, 'info', command
      ? `The agent decides when the task is done; \`${command}\` is run to confirm it.`
      : 'No check command to confirm with, so the agent\'s own plan is the finish.');
    if (input.taskScope?.allowedFiles.length) {
      this.record(conversation.id, ownerWindowId, 'info', `Task file scope: ${input.taskScope.allowedFiles.join(', ')}.`);
      if (input.execution === 'cli') this.record(conversation.id, ownerWindowId, 'warn', 'A CLI agent edits files itself, so KAI cannot hold it to this list. It names anything changed outside it at the end.');
    }
    if (input.execution === 'cli') this.record(conversation.id, ownerWindowId, 'info', 'A CLI agent cannot stop to ask, so git push is switched off while Auto runs it. Push yourself when you have looked at the work.');
    if (!active.opened) {
      active.opened = true;
      this.ports.openConversation(ownerWindowId, conversation);
    }
    // Room for the agent's own request and the read-only helpers it starts beside it. A provider that pushes back
    // with a 429 slows the pacer by itself, so no smaller number is guessed here.
    this.ports.setPacer(new RequestPacer({ maxConcurrent: 4, minGapMs: input.minGapSeconds * 1_000 }));
    active.done = this.scored(input, conversation.id, active, () => this.drive(input, conversation.id, command, active)).finally(() => {
      this.runs.delete(conversation.id);
      this.ports.setPacer(undefined);
    });
    return this.statuses.get(conversation.id)!;
  }

  async stop(conversationId: string): Promise<AutoStatus | null> {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
    active.controller.abort(new Error('Auto was stopped.'));
    active.wake?.();
    this.ports.cancelAgent(conversationId);
    await active.done.catch(() => undefined);
    return this.status(conversationId);
  }

  /** Stops the loop from starting another turn; the turn already in flight is left to finish. */
  pause(conversationId: string): AutoStatus | null {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
    active.paused = true;
    return this.status(conversationId);
  }

  /** Picks a parked run back up. A cap the person has chosen to pass is not raised again this run. */
  resume(conversationId: string): AutoStatus | null {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
    active.paused = false;
    if (active.pauseReason === 'repeated-failure') {
      // Give it a fresh set of attempts rather than silencing the rule for the rest of the run.
      active.repeatSignature = null;
      active.repeatFiles = null;
      active.repeatCount = 0;
      active.retried = false;
    } else if (active.pauseReason && active.pauseReason !== 'no-fallback') {
      active.acknowledged.add(active.pauseReason);
    }
    active.wake?.();
    return this.status(conversationId);
  }

  /** A turn has reached an approval prompt; say so, and let the turn itself carry on once it is answered. */
  onApprovalRequest(conversationId: string, title: string): void {
    const active = this.runs.get(conversationId);
    const state = this.statuses.get(conversationId);
    if (!active || !state) return;
    state.waitReason = 'approval';
    state.waitDetail = `Waiting for you to approve: ${title}`.slice(0, 600);
    this.phase(conversationId, active.ownerWindowId, 'waiting-for-you', `Waiting for you: ${title}`);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.runs.keys()].map((conversationId) => this.stop(conversationId)));
  }

  // ---------------------------------------------------------------------------------------------------------

  private async resolveConversation(input: AutoStartInput): Promise<ConversationRecord> {
    if (input.conversationId) {
      const existing = await this.ports.getConversation(input.conversationId);
      if (!existing) throw new Error('Conversation not found.');
      return existing;
    }
    // A conversation opened for the task carries the settings the task was started with, the way a split's
    // remainder does. A record that states none of them sends the composer back to its defaults, so Auto used to
    // open the conversation it had just made and reset the very choices the run was started from: the person picked
    // Auto and the API provider, and watched the composer go back to CLI as the run began.
    const created = await this.ports.createConversation(input.projectId, input.prompt.slice(0, 64));
    return this.ports.saveConversation({
      ...created,
      activeAgent: input.agent,
      execution: input.execution,
      route: input.route,
      autonomy: input.autonomy,
    });
  }

  private async drive(input: AutoStartInput, conversationId: string, command: string, active: ActiveAutoRun): Promise<void> {
    const owner = active.ownerWindowId;
    const startedAt = this.ports.now();
    const deadline = input.maxHours > 0 ? startedAt + input.maxHours * 3_600_000 : Infinity;
    let first = true;
    let lastStuckReason: string | null = null;
    let prompt = input.prompt;
    let displaySource: 'user' | 'kai' = 'user';
    let handsOnApprovedPrompt: string | null = null;
    /** The plan is read against the task once per run, not once per turn. */
    let reviewed = false;
    // A check the person or the task named is the goal. One KAI found by itself only vouches for what the run changed.
    const agreed = Boolean(input.taskScope?.checkCommand?.trim() || input.checkCommand.trim());
    /** The files as they were when a failing check was last sent back to the agent. */
    let sentBackWith: string | null = null;
    try {
      const startedWith = agreed ? null : await this.ports.workState?.(input.projectId, null).catch(() => null) ?? null;
      const filesNow = async (): Promise<string | null> => (startedWith
        ? (await this.ports.workState?.(input.projectId, startedWith.base).catch(() => null))?.files ?? null
        : null);
      // What was already uncommitted, so only this run's changes are held against the task's file list.
      const changedBefore = input.taskScope?.allowedFiles.length
        ? new Set(await this.ports.changedFilesFor(input.projectId).catch(() => []))
        : new Set<string>();
      // With the split on, the Architect plans first and the Implementer works from its brief. Both are checked to be
      // ready before any planning is paid for, so a dead agent fails here with its name on it, not halfway through.
      // Whether this run can commit or push. When it cannot, a plan item that is only a commit or push is the person's.
      const publishNote = active.architect
        ? await this.coach!.publishing(active.architect.context, input.prompt)
        : (await this.ports.publishingNote?.(input.projectId, conversationId, input.prompt).catch(() => null)) ?? null;
      if (active.architect) prompt = await this.architectPlan(input, conversationId, active);
      for (;;) {
        if (active.controller.signal.aborted) return this.settle(conversationId, owner, 'stopped', 'Auto was stopped.');
        // The Architect found the work done, at its plan or a step-in: there is nothing for the Implementer to build.
        const doneBrief = active.architect?.brief;
        if (doneBrief?.nothingLeft) return this.settle(conversationId, owner, 'finished', nothingLeftMessage(doneBrief, publishNote));
        if (active.paused && !active.pendingAnswer) await this.pauseForHuman(conversationId, active, null, 'Paused. Press Resume and Auto carries on from here.');
        if (active.pendingAnswer) { prompt = active.pendingAnswer; displaySource = 'user'; active.pendingAnswer = null; }

        const cap = this.capReached(input, conversationId, active, deadline);
        if (cap) {
          await this.pauseForHuman(conversationId, active, cap.reason, cap.detail);
          continue;
        }

        const chosen = await this.chooseExecution(input, conversationId, active);
        if (!chosen) {
          await this.pauseForHuman(conversationId, active, 'no-fallback',
            'The CLI usage window is spent and there is no API provider to carry on with. Add one in Settings, or press Resume to try again.');
          continue;
        }
        const state = this.state(conversationId);
        if (active.architect && (active.architect.context.split.participation ?? 'automatic') === 'handsOn' && handsOnApprovedPrompt !== prompt) {
          const arch = active.architect;
          const step = typeof arch.step === 'number' ? arch.brief?.steps?.[arch.step] : null;
          const block = step ? `The Architect proposes block ${arch.step! + 1} of ${arch.brief?.steps?.length}: ${step}` : 'The Architect proposes the next implementation block.';
          await this.pauseForHuman(conversationId, active, null, `${block} Press Resume to send it to the Implementer, or Stop to finish here.`);
          if (active.controller.signal.aborted) return this.settle(conversationId, owner, 'stopped', 'Auto was stopped before the next block.');
          handsOnApprovedPrompt = prompt;
        }
        state.activeProvider = chosen.execution;
        state.fallbackProvider = chosen.execution === 'api' ? chosen.provider : null;
        // Said every turn, so a run that has just been resumed or has come back from a limit stops reading as idle.
        this.phase(conversationId, owner, 'working', state.turnCount > 0 ? `Working on the task, turn ${state.turnCount + 1}.` : 'Working on the task.');

        const clean = active.cleanNext;
        active.cleanNext = false;
        const turn = await this.runTurn(input, conversationId, active, chosen.execution, prompt, first, displaySource, clean, startedAt);
        if (active.controller.signal.aborted) return this.settle(conversationId, owner, 'stopped', 'Auto was stopped.');
        if (turn.kind === 'switch') continue;
        if (turn.kind === 'parked') {
          await this.pauseForHuman(conversationId, active, turn.reason, turn.detail);
          continue;
        }

        first = false;
        displaySource = 'kai';
        state.turnCount += 1;
        if (state.waitReason === 'approval') { state.waitReason = null; state.waitDetail = null; }

        if (turn.kind === 'failed') {
          // Stopped, not broken. Auto stops with it, and says so, rather than counting it towards the failures that
          // would park the session on a person.
          if (turn.cancelled) return this.settle(conversationId, owner, 'stopped', 'The run was stopped, so Auto stopped too.');
          // The cloud supervisor may have stopped the run on purpose; that decision stands, so Auto stops with it.
          const supervisorStop = takeSupervisionStop(conversationId);
          if (supervisorStop) return this.settle(conversationId, owner, 'failed', `Cloud supervision stopped this run: ${supervisorStop}`);
          this.record(conversationId, owner, 'warn', `The turn ended with an error: ${turn.error.slice(0, 300)}`);
          const turnSignature = `turn:${turn.error.slice(-400)}`;
          if (await this.noteFailure(input, active, turnSignature)) continue;
          const turnStepIn = await this.tryStepIn(input, conversationId, active, turnSignature, `The Implementer's turns keep ending in the same error: ${turn.error.slice(0, 300)}`);
          if (turnStepIn) { prompt = turnStepIn; continue; }
          const turnRetry = await this.freshAttempt(input, conversationId, active, command, `its turns kept ending in the same error: ${turn.error.slice(0, 300)}`);
          if (turnRetry) { prompt = turnRetry; continue; }
          await this.pauseForHuman(conversationId, active, 'repeated-failure', setAside(active,
            `The same error came back ${input.maxRepeatedFailures} turns in a row with no files changed, which points at the setup rather than the work: ${turn.error.slice(0, 300)}`));
          continue;
        }

        // The Implementer said it cannot make progress: the Architect steps in before anything else is tried.
        if (active.architect && (implementerIsStuck(turn.output) || repeatsItself(turn.output))) {
          const asked = implementerIsStuck(turn.output);
          const reason = asked ? stuckReason(turn.output) : 'its reply repeats the same paragraphs';
          this.record(conversationId, owner, 'info', asked ? `The Implementer asked for help${reason ? `: ${reason}` : '.'}` : 'The Implementer\'s reply repeats itself, so it is treated as stuck.');
          const cause = namedStuckCause(reason);
          if (cause) this.record(conversationId, owner, 'info', cause);
          // The same blocker twice running means another brief will not help: park on the person instead of looping.
          if (sameStuckReason(reason, lastStuckReason)) {
            lastStuckReason = null;
            const stuckRetry = await this.freshAttempt(input, conversationId, active, command, `it was stuck on the same thing twice${reason ? `: ${reason}` : ''}`);
            if (stuckRetry) { prompt = stuckRetry; continue; }
            await this.pauseForHuman(conversationId, active, 'repeated-failure', setAside(active,
              `The Implementer is stuck on the same thing again${reason ? ` (${reason})` : ''}, and another brief is unlikely to change that.`));
            continue;
          }
          lastStuckReason = reason;
          prompt = await this.architectStepIn(input, conversationId, active, reason ? `The Implementer said it is stuck: ${reason}` : 'The Implementer said it is stuck.');
          continue;
        }
        lastStuckReason = null;

        // A local builder working through steps: the step is ticked, and the next one runs as a fresh turn. Only after
        // the last step does the run go on to the plan, the check and the Architect's review.
        const stepping = active.architect && typeof active.architect.step === 'number' && active.architect.brief?.steps?.length ? active.architect : null;
        if (stepping) {
          const steps = stepping.brief!.steps!;
          const done = stepping.step!;
          const corrections = await this.architectGate(input, conversationId, active, turn.output);
          if (corrections) {
            prompt = corrections;
            continue;
          }
          // A local block is complete only after the Architect gate approves it; the builder finishing a turn
          // alone is not enough to persist a checkmark.
          await this.ports.tickStep?.(input.projectId, conversationId, done).catch(() => undefined);
          if (done < steps.length - 1) {
            stepping.step = done + 1;
            this.record(conversationId, owner, 'info', `Step ${done + 1} of ${steps.length} done; on to step ${done + 2}.`);
            prompt = stepPrompt(stepping.brief!, input.prompt, this.coach!.label(stepping.context.split.implementer!), done + 1, this.ports.writeSteps ? stepFilePath(conversationId) : undefined);
            continue;
          }
          stepping.step = null;
          this.record(conversationId, owner, 'info', `All ${steps.length} steps done; checking the work.`);
        }

        // The model may say the task is bigger than one session can finish. That is a request for help rather than a
        // status, and it is taken before anything else — pushing such a run on with its own plan would be arguing
        // with the one account of the work that matters.
        const split = parseAutoSplitDirective(turn.output);
        if (split) {
          // A task Build with me is running belongs in Build with me's own composer, with its file list, its decisions
          // taken on its own and its progress shown there. A new tab would be an ordinary chat that knows none of
          // that, and it asked the person about every file outside the list although the build was on its own.
          const source = await this.ports.getConversation(conversationId).catch(() => null);
          if (source?.origin?.kind === 'build') {
            this.record(conversationId, owner, 'info', `The task is big, so it goes on in this conversation, one piece at a time, instead of opening a new tab: "${split.title}".`);
            prompt = `Carry on with the rest of this task here, one piece at a time, and keep the plan up to date. What is left:\n\n${split.briefing}`;
            continue;
          }
          // Whether the hand-off actually happened. It used to be reported as done either way, so at the split limit
          // Auto said "Handed the rest to a new tab" while dropping the rest of the work on the floor — the one
          // message a person would read as "this is being handled".
          const handed = await this.split(input, conversationId, active, split);
          if (handed) return this.settle(conversationId, owner, 'finished', `Handed the rest to a new tab: "${split.title}".`);
          await this.pauseForHuman(
            conversationId,
            active,
            'split-limit',
            `The task is still too big to finish, and Auto cannot hand it on again — it has already been split ${MAX_SPLIT_DEPTH} times. Split it yourself, or ask for a smaller piece.`,
          );
        }

        // What is left, in the agent's own words. The plan is the finish signal; no plan at all is not a finished
        // one but an absent one, which leaves the check as the only thing to judge by — what Auto did before plans.
        let plan = await this.ports.readPlan(input.projectId, conversationId).catch(() => null);

        // Once a run, before the loop starts following it: a second reader that adds what the plan never mentioned.
        // The plan is what closes an unattended run, so a thin one is a way to look finished; nothing the agent wrote
        // is ever removed, and this only runs while there is a plan to read.
        if (!reviewed && plan) {
          reviewed = true;
          const added = await this.ports.reviewPlan(input.projectId, conversationId, input.prompt).catch(() => null);
          if (added?.length) {
            this.record(conversationId, owner, 'info',
              `The plan did not mention ${added.length} thing${added.length === 1 ? '' : 's'} the task asks for; added: ${added.map((item) => item.text).join('; ')}`);
            plan = await this.ports.readPlan(input.projectId, conversationId).catch(() => null);
          }
        }

        // A commit or push this run cannot make is left for the person, said once, and not chased round after round.
        const leftForPerson = publishNote ? openPlanItems(plan).filter((item) => isPublishStep(item.text)) : [];
        if (leftForPerson.length && !active.publishNoted) {
          active.publishNoted = true;
          this.record(conversationId, owner, 'info', `Left for you: ${leftForPerson.map((item) => item.text).join('; ')}.${readyToCommit(publishNote)}`);
        }
        const open = openPlanItems(plan).filter((item) => !leftForPerson.includes(item));
        if (plan && planIsUnfinished(plan) && open.length) {
          this.record(conversationId, owner, 'info', `The plan still has ${open.length} item${open.length === 1 ? '' : 's'}; carrying on with the next one.`);
          // Judged the same way a failing check is: the same items and the same working tree twice running means
          // nothing is moving, however the model describes it.
          const planSignature = `plan:${open.map((item) => item.text).join('\n')}`;
          if (!(await this.noteFailure(input, active, planSignature))) {
            const planStepIn = await this.tryStepIn(input, conversationId, active, planSignature, `The Implementer keeps coming back with the same plan items open: ${open.map((item) => item.text).join('; ').slice(0, 400)}`);
            if (planStepIn) { prompt = planStepIn; continue; }
            const planRetry = await this.freshAttempt(input, conversationId, active, command, `these plan items stayed open and no files changed: ${open.map((item) => item.text).join('; ').slice(0, 400)}`);
            if (planRetry) { prompt = planRetry; continue; }
            await this.pauseForHuman(conversationId, active, 'repeated-failure', setAside(active,
              `The same plan came back unchanged ${input.maxRepeatedFailures} times with no files changed in between, so pushing on is not moving it. Left on the plan: ${open[0]?.text ?? ''}`));
            continue;
          }
          prompt = openPlanReminder(plan);
          continue;
        }

        if (!command) {
          // The Architect reads the work before it is called finished. Sent back, the run carries on with the fixes.
          const sentBack = await this.architectGate(input, conversationId, active, turn.output);
          if (sentBack) { prompt = sentBack; continue; }
          // Nothing to confirm it with, and the plan says the work is done: the agent's own account is the finish.
          // Said plainly rather than dressed up as verification that never happened.
          if (!(await this.acceptFinish(input, conversationId, active, changedBefore))) continue;
          return this.settle(conversationId, owner, 'finished',
            `Finished, not verified: the agent said the task was done after ${turns(state.turnCount)}, with no check command to confirm it.${readyToCommit(publishNote)}`);
        }

        // A run that only read and answered has nothing for the check to judge. Running it anyway, and handing the
        // agent failures that were there before, turned a question into an order to go and fix them.
        if (startedWith && await filesNow() === startedWith.files) {
          const sentBack = await this.architectGate(input, conversationId, active, turn.output);
          if (sentBack) { prompt = sentBack; continue; }
          if (!(await this.acceptFinish(input, conversationId, active, changedBefore))) continue;
          return this.settle(conversationId, owner, 'finished',
            `Finished after ${turns(state.turnCount)}. No files changed, so \`${command}\` was not run.${readyToCommit(publishNote)}`);
        }

        // The tree is judged as it stood before the check ran: a check that writes its own artifacts (snapshots,
        // coverage reports) would otherwise always read as files the agent changed.
        const filesBeforeCheck = await filesNow();
        this.phase(conversationId, owner, 'checking', `Checking with \`${command}\`.`);
        const check = await this.ports.runCheck(input.projectId, command, active.controller.signal);
        state.checkStatus = check.passed ? 'passing' : 'failing';
        if (check.passed) {
          this.record(conversationId, owner, 'check', `The check passed after ${turns(state.turnCount)}.`);
          const sentBack = await this.architectGate(input, conversationId, active, turn.output);
          if (sentBack) { prompt = sentBack; continue; }
          // Said right under it, because this is the sentence the run closes on: a lint that passed is not the same
          // claim as a test that passed, and files nothing is named for are not confirmed by either.
          const coverage = await this.ports
            .checkCoverage(input.projectId, command, await this.ports.changedFilesFor(input.projectId).catch(() => []))
            .catch(() => null);
          if (coverage) this.record(conversationId, owner, 'info', coverage);
          if (!(await this.acceptFinish(input, conversationId, active, changedBefore))) continue;
          return this.settle(conversationId, owner, 'finished', `Done: \`${command}\` passed after ${turns(state.turnCount)}.${readyToCommit(publishNote)}`);
        }

        // A check cut off at its time limit never finished, so it says nothing about the change. Telling the agent it
        // "failed" sends it hunting a failure that is not there; the honest answer is to narrow the check instead.
        const failure = check.timedOut
          ? `The check \`${command}\` was stopped at KAI's time limit before it finished, so its result is unknown; this is not a failing test. Confirm the change with the narrowest command that covers it (one test file, or a typecheck), and say plainly that the whole suite was not run. Raise the limit in Settings under Agent defaults if the full check needs longer. Output so far:\n${check.output.slice(-TAIL_CHARS)}`
          : `The check \`${command}\` failed${check.exitCode === null ? '' : ` (exit ${check.exitCode})`}. Fix the cause, do not weaken the check. Output:\n${check.output.slice(-TAIL_CHARS)}`;
        this.record(conversationId, owner, 'check', check.timedOut ? `Check stopped at its time limit after ${turns(state.turnCount)}.` : `Check failed after ${turns(state.turnCount)}.`);
        active.failedChecks += 1;
        // Told about it once, the agent changed nothing more: sending it again would only push it into unrelated work.
        // The mark taken before the check ran, so what the check itself writes is not counted as the agent's edits.
        const filesAtFailure = filesBeforeCheck;
        if (sentBackWith !== null && filesAtFailure === sentBackWith) {
          return this.settle(conversationId, owner, 'finished',
            check.timedOut
              ? `Finished, not verified: \`${command}\` was stopped at its time limit and the agent changed nothing more when told, so KAI stopped sending it back. Raise the check timeout, or confirm the change with a narrower check.`
              : `Finished, not verified: \`${command}\` is failing and the agent changed nothing more when told, so KAI stopped sending it back. The failures may be older than this run.`);
        }
        sentBackWith = filesAtFailure;
        const checkSignature = `check:${checkFailureSignature(check.output)}`;
        const repeatFingerprint = filesAtFailure
          ?? [...await this.ports.changedFilesFor(input.projectId).catch(() => ['unknown'])].sort().join('\n');
        if (!(await this.noteFailure(input, active, checkSignature, repeatFingerprint))) {
          const checkStepIn = await this.tryStepIn(input, conversationId, active, checkSignature, `The check \`${command}\` keeps failing the same way: ${check.output.slice(-400)}`);
          if (checkStepIn) { prompt = checkStepIn; continue; }
          const checkRetry = await this.freshAttempt(input, conversationId, active, command, `the check kept failing the same way. It reported: ${check.output.slice(-TAIL_CHARS)}`);
          if (checkRetry) { prompt = checkRetry; continue; }
          await this.pauseForHuman(conversationId, active, 'repeated-failure', setAside(active,
            `The check failed the same way ${input.maxRepeatedFailures} times with no files changed in between, so running it again will not help: \`${command}\``));
          continue;
        }
        prompt = continuationPrompt(command, failure, agreed);
      }
    } catch (error) {
      // The person stopped an Architect run while it was working: Auto stops with it, as it does for any stopped turn.
      if (active.controller.signal.aborted || error instanceof RunStoppedError) return this.settle(conversationId, owner, 'stopped', 'Auto was stopped.');
      const message = error instanceof Error ? error.message : String(error);
      this.record(conversationId, owner, 'warn', message);
      return this.settle(conversationId, owner, 'failed', message);
    }
  }

  /**
   * Runs the loop and files how it went. A run that was stopped before any check ran says nothing about the model, so it
   * is left out. Keeping score never delays or fails the run.
   */
  private async scored(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, drive: () => Promise<void>): Promise<void> {
    if (!this.ports.recordScore) return drive();
    const startedAt = this.ports.now();
    const changed = (): Promise<string[]> => this.ports.changedFilesFor(input.projectId).catch(() => []);
    const before = new Set(await changed());
    await drive();
    const state = this.statuses.get(conversationId);
    if (!state || (state.phase === 'stopped' && state.checkStatus === 'unknown')) return;
    const files = (await changed()).filter((file) => !before.has(file) && !file.startsWith('.kai/'));
    const execution = state.activeProvider;
    const implementer = architectSplitActive(input.architect) ? input.architect.implementer : null;
    const asked = implementer
      ? implementer.api?.model ?? implementer.model
      : execution === 'api' ? input.apiConnection?.model : input.model;
    const model = asked ?? (execution === 'api' ? (await this.ports.settings?.().catch(() => undefined))?.directApi.model : undefined);
    await this.ports.recordScore({
      projectId: input.projectId,
      agent: input.agent,
      execution,
      ...(model ? { model } : {}),
      level: classifyWork(input.prompt).level,
      completed: state.phase === 'finished',
      checkPassed: state.checkStatus === 'unknown' ? null : state.checkStatus === 'passing',
      fixRounds: active.failedChecks,
      filesChanged: files.length,
      ...(files.length ? { files: files.slice(0, 100) } : {}),
      durationMs: Math.max(0, this.ports.now() - startedAt),
      ...(state.costUsd ? { costUsd: state.costUsd } : {}),
    }).catch(() => undefined);
  }

  // -- Proof of done, and one way back from a dead end -----------------------------------------------------------

  /**
   * The last look before a run is called finished. Changes outside the task's file list are named, and a weakened test
   * is put to the person, because the check that passed may be the one that was weakened. False carries the run on
   * with what they said.
   */
  private async acceptFinish(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, changedBefore: Set<string>): Promise<boolean> {
    const owner = active.ownerWindowId;
    const scope = input.taskScope?.allowedFiles ?? [];
    if (scope.length > 0) {
      const outside = (await this.ports.changedFilesFor(input.projectId).catch(() => []))
        .filter((file) => !changedBefore.has(file) && !file.startsWith('.kai/') && !inScope(file, scope));
      if (outside.length > 0) this.record(conversationId, owner, 'warn', `Changed outside this task's file list, so check these: ${outside.join(', ')}`);
    }
    if (active.weakened.size === 0) return true;
    const found = [...active.weakened].join(' ');
    for (const note of active.weakened) active.accepted.add(note);
    active.weakened.clear();
    if (input.deferTestReview) {
      this.record(conversationId, owner, 'warn', `A test change is left for the review to judge: ${found.slice(0, 380)}`);
      return true;
    }
    await this.pauseForHuman(conversationId, active, null,
      `Not called done yet: a test was weakened during this run. ${found.slice(0, 380)} Press Resume to accept it, or say what to put back.`);
    return !active.pendingAnswer && !active.controller.signal.aborted;
  }

  /**
   * A second attempt that starts without the earlier turns, which on a small window are often what keeps a model going
   * round. Once per dead end, and only on the person's own models. Null when there is no attempt left.
   */
  private async freshAttempt(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, command: string, why: string): Promise<string | null> {
    if (active.retried || !(await this.ports.ownHardware?.(input).catch(() => false))) return null;
    const changed = await this.ports.changedFilesFor(input.projectId).catch(() => []);
    active.retried = true;
    active.cleanNext = true;
    active.repeatSignature = null;
    active.repeatFiles = null;
    active.repeatCount = 0;
    this.record(conversationId, active.ownerWindowId, 'info', 'Stuck, so KAI is trying once more with a clean context.');
    return recoveryPrompt(input.prompt, command, why, changed);
  }

  // -- The Architect's side ---------------------------------------------------------------------------------------

  /** The Architect plans; the Implementer's first prompt is the brief. Throws with the agent's name if either is unavailable. */
  private async architectPlan(input: AutoStartInput, conversationId: string, active: ActiveAutoRun): Promise<string> {
    const arch = active.architect!;
    const coach = this.coach!;
    const owner = active.ownerWindowId;
    const implementer = await coach.implementerTarget(arch.context);
    // A local builder gets the brief as steps, each its own short turn (see the Architect loop).
    arch.context.smallBuilder = isSmallBuilder(implementer, await this.ports.settings?.());
    const architectLabel = coach.label(arch.context.split.architect!);
    // The task may name a folder outside the open project: KAI watches changes, runs its terminal and keeps its
    // notes in the open project only, so real work there can look like no change at all. Warn before planning is
    // paid for, and tell the Architect the same, so its brief accounts for the folder KAI cannot see. A warning,
    // never a stop.
    if (this.ports.projectRoot) {
      try {
        const root = await this.ports.projectRoot(input.projectId);
        if (root) {
          const folders = foreignFolders(input.prompt, root);
          if (folders.length) {
            arch.context.foreignNote = foreignFolderPlanNote(folders, root);
            this.record(conversationId, owner, 'warn', foreignFolderWarning(folders, root));
          }
        }
      } catch {
        // Reading the open project's folder is a courtesy here; a failure must not stop the run.
      }
    }
    this.phase(conversationId, owner, 'working', `The Architect is planning (${architectLabel}).`);
    const planned = await coach.plan(arch.context, input.prompt).catch((error: unknown) => {
      // The two planning turns cost what they cost even though no brief came from them.
      if (error instanceof ArchitectBriefError) this.state(conversationId).costUsd += error.costUsd;
      throw error;
    });
    this.state(conversationId).costUsd += planned.costUsd;
    arch.brief = planned.brief;
    this.record(conversationId, owner, 'info', `Architect (${planned.label}) wrote the brief: ${planned.brief.goal}`);
    return this.firstBuildPrompt(input, conversationId, active, coach.label(implementer));
  }

  /**
   * The Implementer's first prompt for the current brief: step one of it for a local builder whose brief has steps, with
   * the step file written first; the whole brief otherwise.
   */
  private async firstBuildPrompt(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, label: string): Promise<string> {
    const arch = active.architect!;
    const brief = arch.brief!;
    const steps = brief.steps ?? [];
    if (!arch.context.smallBuilder || steps.length < 2) {
      arch.step = null;
      return implementPrompt(brief, input.prompt, label);
    }
    if (this.ports.writeSteps) await this.ports.writeSteps(input.projectId, conversationId, brief, input.prompt).catch(() => undefined);
    await this.ports.seedPlan?.(input.projectId, conversationId, steps).catch(() => undefined);
    arch.step = 0;
    this.record(conversationId, active.ownerWindowId, 'info', `${label} is a local model, so the brief runs as ${steps.length} short steps, each a fresh turn.`);
    return stepPrompt(brief, input.prompt, label, 0, this.ports.writeSteps ? stepFilePath(conversationId) : undefined);
  }

  /** The Architect reads the work before Auto lets it finish. Null means approved; otherwise what the Implementer does next. */
  private async architectGate(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, implementerNote: string): Promise<string | null> {
    const arch = active.architect;
    if (!arch?.brief) return null;
    const coach = this.coach!;
    const owner = active.ownerWindowId;
    this.phase(conversationId, owner, 'working', 'The Architect is reviewing the work.');
    const notes = arch.context.smallBuilder ? await this.ports.stepNotes?.(input.projectId, conversationId).catch(() => '') ?? '' : '';
    const step = typeof arch.step === 'number' && arch.brief.steps?.length ? { index: arch.step, of: arch.brief.steps.length } : undefined;
    const scope = stepReviewNote(arch.brief, step);
    let reviewed: Reviewed;
    for (;;) {
      reviewed = await coach.review(arch.context, arch.brief, input.prompt, implementerNote, active.controller.signal, undefined, Boolean(step), { scope, stepNotes: notes });
      this.state(conversationId).costUsd += reviewed.costUsd;
      if (reviewed.readable) break;
      // A review nobody can read says nothing about the work, so nothing goes back to the builder: the person decides.
      this.record(conversationId, owner, 'warn', 'The review could not be read, so the work has not been judged. Nothing was sent back to the builder.');
      await this.pauseForHuman(conversationId, active, null, `KAI could not read the Architect's review (${reviewed.label}). The work itself is untouched. Press Resume to have it reviewed again, or say what to do next.`);
      const said = active.pendingAnswer;
      if (said) { active.pendingAnswer = null; return said; }
      // Stopped while waiting: the loop sees the stop before it uses this.
      if (active.controller.signal.aborted) return implementerNote || 'Stopped.';
      this.phase(conversationId, owner, 'working', 'The Architect is reviewing the work again.');
    }
    if (reviewed.check) {
      this.record(conversationId, owner, 'check', reviewed.check.ran
        ? `The brief's check "${reviewed.check.command}" ${reviewed.check.passed ? 'passed' : 'failed'}.`
        : `The brief's check "${reviewed.check.command}" was not run: ${reviewed.check.skipped ?? 'no reason'}.`);
    }
    const verdict = reviewed.verdict;
    this.record(conversationId, owner, 'info', `Architect (${reviewed.label}): ${verdict.verdict.toUpperCase()}. ${verdict.summary}`);
    if (verdict.verdict === 'approve') {
      arch.revisions = 0;
      arch.stepIns = 0;
      await coach.approved(arch.context);
      const later = followUpText(arch.context.ledger).trim();
      if (later && !(step && step.index < step.of - 1)) this.record(conversationId, owner, 'info', later.slice(0, 1_500));
      return null;
    }
    arch.revisions = verdict.verdict === 'revise' ? arch.revisions + 1 : 0;
    if (reviewed.progress) arch.stepIns = 0;
    if (verdict.verdict === 'replan' || arch.revisions >= REVISIONS_BEFORE_STEP_IN) {
      // Two new briefs that brought nothing new: a third is not going to, so the person is asked first.
      if (arch.stepIns >= 2) {
        arch.stepIns = 0;
        await this.pauseForHuman(conversationId, active, 'repeated-failure', `The Architect has written two new briefs and the work still does not pass. Its last note: ${verdict.summary.slice(0, 300)} Press Resume to let it try again, or say what to do.`);
        const said = active.pendingAnswer;
        if (said) { active.pendingAnswer = null; return said; }
      }
      arch.stepIns += 1;
      const why = verdict.verdict === 'replan'
        ? `Your review found the approach is wrong: ${verdict.summary}`
        : `The Implementer has failed review ${arch.revisions} times in a row. Latest problems: ${verdict.corrections.join('; ') || verdict.summary}`;
      return this.architectStepIn(input, conversationId, active, why, verdict.verdict === 'replan' ? verdict.brief : undefined);
    }
    return correctionPrompt(verdict, arch.brief, coach.label(arch.context.split.implementer!));
  }

  /** The Architect re-plans or points the Implementer in the right direction; the Implementer then carries on from the new brief. */
  private async architectStepIn(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, why: string, given?: ArchitectBrief): Promise<string> {
    const arch = active.architect!;
    const coach = this.coach!;
    const owner = active.ownerWindowId;
    this.phase(conversationId, owner, 'working', 'The Architect is stepping in.');
    if (given) {
      arch.brief = given;
      if (arch.context.ledger) startNextPiece(arch.context.ledger);
      this.record(conversationId, owner, 'info', 'Architect issued a new brief.');
    } else {
      const stepped = await coach.stepIn(arch.context, arch.brief ?? { goal: input.prompt.slice(0, 2_000), files: [], avoid: [], doneChecks: ['The task is done as requested.'] }, input.prompt, why);
      this.state(conversationId).costUsd += stepped.costUsd;
      arch.brief = stepped.brief;
      this.record(conversationId, owner, 'info', stepped.readable
        ? `Architect (${stepped.label}) stepped in with a new brief.`
        : `Architect (${stepped.label}) stepped in, but the new brief could not be read; the old one stands.`);
    }
    arch.revisions = 0;
    return this.firstBuildPrompt(input, conversationId, active, coach.label(arch.context.split.implementer!));
  }

  /**
   * A wall the same failure keeps hitting: the Architect gets one go at it before the person is asked. Once per wall,
   * judged by the failure itself, so a different wall later gets the Architect's help again.
   */
  private async tryStepIn(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, signature: string, why: string): Promise<string | null> {
    const arch = active.architect;
    if (!arch || arch.steppedInOn === signature) return null;
    arch.steppedInOn = signature;
    active.repeatSignature = null;
    active.repeatFiles = null;
    active.repeatCount = 0;
    return this.architectStepIn(input, conversationId, active, why);
  }

  /**
   * Runs one turn, and on a burst limit rests and runs the same turn again. A spent CLI window is not rested on: it
   * is reported so the loop can move to the other provider, which is the whole point of the switch.
   */
  private async runTurn(
    input: AutoStartInput,
    conversationId: string,
    active: ActiveAutoRun,
    execution: 'cli' | 'api',
    prompt: string,
    first: boolean,
    displaySource: 'user' | 'kai',
    clean: boolean,
    startedAt: number,
  ): Promise<
    | { kind: 'ok'; output: string }
    | { kind: 'failed'; error: string; cancelled?: boolean }
    | { kind: 'switch' }
    | { kind: 'parked'; reason: AutoWaitReason; detail: string }
  > {
    for (;;) {
      if (active.controller.signal.aborted) throw new Error('Auto was stopped.');
      let result: AgentRunResult | null = null;
      let thrown: unknown = null;
      try {
        result = await this.ports.runAgent(this.request(input, conversationId, prompt, execution, first, displaySource, clean), active.ownerWindowId);
      } catch (error) {
        if (active.controller.signal.aborted) throw error;
        thrown = error;
      }
      if (result?.costUsd) this.state(conversationId).costUsd += result.costUsd;
      for (const note of weakenedNotes(result, startedAt)) {
        if (active.accepted.has(note)) continue;
        active.weakened.add(note);
        if (!input.deferTestReview) continue;
        const state = this.state(conversationId);
        state.testChanges = [...new Set([...state.testChanges ?? [], note.slice(0, 600)])].slice(-20);
      }

      // A run the person cancelled is not a failure. Counting it as one fed the repeat detector, and the repeat
      // detector parks the session on a human — so stopping a run made Auto stop and wait to be resumed, which is the
      // behaviour that had to be reset by hand every time.
      //
      // Read from this run's own result, not from the conversation's events. Scanning the transcript meant any
      // cancelled run anywhere in the conversation's past made every later genuine failure read as "the run was
      // stopped", which returned early and skipped the rate-limit rest and the provider switch with it.
      const cancelled = result?.cancelled === true;

      const failed = thrown !== null || result?.status === 'failed' || Boolean(result?.error);
      if (!failed) return { kind: 'ok', output: result?.output ?? '' };

      const message = thrown instanceof Error ? thrown.message : thrown ? String(thrown) : (result?.error ?? result?.output.slice(-600) ?? 'The agent failed.');
      if (cancelled) return { kind: 'failed', error: message, cancelled };
      const limited = detectRateLimit(thrown ?? message);
      if (!limited) {
        // A wall the rate-limit reader does not recognise is still often nameable, and the name is what the person
        // is shown when Auto parks on it. The runtime's own string is the symptom.
        const diagnosis = diagnoseRun({
          status: 'failed',
          error: message,
          events: (result?.conversation?.events ?? []) as Array<{ type?: string; name?: string; status?: string; message?: string }>,
        });
        return { kind: 'failed', error: diagnosis ? `${message} ${diagnosisLine(diagnosis)}` : message };
      }

      if (limited.window) {
        if (execution === 'cli') {
          const state = this.state(conversationId);
          const until = new Date(this.ports.now() + cooldownMs(active.restStreak + 1, limited.retryAfterMs, true)).toISOString();
          state.cliResumeAt = until;
          await this.windows.set(input.agent, until).catch(() => undefined);
          // The capability may have changed while the window was open; read it fresh at the switch.
          active.capability = null;
          this.record(conversationId, active.ownerWindowId, 'provider', `${input.agent}'s usage window is spent until ${clock(until)}.`);
          this.phase(conversationId, active.ownerWindowId, 'switching-provider', `${input.agent}'s usage window is spent until ${clock(until)}. Moving to the API provider.`);
          return { kind: 'switch' };
        }
        return {
          kind: 'parked',
          reason: 'no-fallback',
          detail: 'The API provider says its usage window is spent, and Auto has no other provider to run on. Wait for it to reopen, then press Resume.',
        };
      }

      // A burst limit: rest and try the same turn again, exactly as the board Autopilot does.
      active.restStreak += 1;
      const wait = cooldownMs(active.restStreak, limited.retryAfterMs, false);
      active.restedMs += wait;
      if (active.restedMs > MAX_REST_WITHOUT_PROGRESS_MS) {
        throw new Error(`The provider is still refusing after ${formatDuration(MAX_REST_WITHOUT_PROGRESS_MS)} of rest. It may be out of quota or credit. Check the account, then start Auto again.`);
      }
      await this.rest(conversationId, active, wait, message);
    }
  }

  private request(input: AutoStartInput, conversationId: string, prompt: string, execution: 'cli' | 'api', first: boolean, displaySource: 'user' | 'kai', clean: boolean): AgentRunRequest {
    return {
      conversationId,
      prompt,
      agent: input.agent,
      execution,
      route: input.route,
      // A split run's Implementer must be able to edit, whatever agent it is: read-only access would make it report itself stuck forever.
      autonomy: architectSplitActive(input.architect) ? implementerAutonomy(input.autonomy) : input.autonomy,
      ...(input.goal ? { goal: input.goal } : {}),
      ...(input.model ? { model: input.model } : {}),
      // What gets filed about this turn names the person's task, not the plan reminder, the failure text or the brief.
      taskText: input.prompt,
      displaySource,
      // Auto carries a plan on by itself, so a step such as "commit and push" would otherwise publish with nobody asked.
      askBeforePublish: true,
      ...(clean ? { cleanContext: true } : {}),
      ...(input.taskScope ? { taskScope: input.taskScope } : {}),
      ...(architectSplitActive(input.architect) ? { splitRole: 'implementer' as const } : {}),
      // A local builder that is stuck does not stop on its own; at this many rounds it reports and the Architect steps in.
      // The Implementer's own API connection, while it is the one running. After a fall back from a spent CLI window
      // the global API connection applies instead, exactly as it did before the split existed.
      ...(execution === 'api' && architectSplitActive(input.architect) && input.architect.implementer.execution === 'api' && input.architect.implementer.api
        ? { apiConnection: input.architect.implementer.api }
        : {}),
      // The provider picked for this conversation. A split's roles choose their own, and a fall back from a CLI uses
      // the one in Settings.
      ...(execution === 'api' && input.execution === 'api' && !architectSplitActive(input.architect) && input.apiConnection
        ? { apiConnection: input.apiConnection }
        : {}),
      // The heavy context belongs to the first turn; later turns are the same task being pushed at.
      ...((first || clean) && input.skills ? { skills: input.skills } : {}),
      ...((first || clean) && input.selectedPaths ? { selectedPaths: input.selectedPaths } : {}),
      ...((first || clean) && input.contextChips ? { contextChips: input.contextChips } : {}),
    };
  }

  /** Which provider the next turn runs on, or null when there is nothing left to run on. */
  private async chooseExecution(
    input: AutoStartInput,
    conversationId: string,
    active: ActiveAutoRun,
  ): Promise<{ execution: 'cli' | 'api'; provider: AutoProviderRef | null } | null> {
    // The API has no usage window; the runtime's own retries cover a burst, so it is always the one to run.
    if (input.execution === 'api') return { execution: 'api', provider: null };

    const state = this.state(conversationId);
    const now = this.ports.now();
    if (state.cliResumeAt && Date.parse(state.cliResumeAt) <= now) {
      state.cliResumeAt = null;
      await this.windows.clear(input.agent).catch(() => undefined);
    }
    if (!state.cliResumeAt) {
      // A window recorded by an earlier session is still shut; do not spend a request rediscovering it.
      const remembered = await this.windows.resumeAt(input.agent, now).catch(() => null);
      if (remembered) {
        state.cliResumeAt = remembered;
        this.record(conversationId, active.ownerWindowId, 'provider', `${input.agent}'s usage window is still spent until ${clock(remembered)}.`);
      }
    }
    if (!state.cliResumeAt) return { execution: 'cli', provider: null };
    if (!input.apiFallback) return null;
    const capability = await this.capability(active);
    if (!capability.available) return null;
    return { execution: 'api', provider: { name: capability.name, model: capability.model } };
  }

  private async capability(active: ActiveAutoRun): Promise<AutoProviderCapability> {
    if (!active.capability) {
      active.capability = await this.ports.capability().catch(() => ({ available: false, name: 'the API provider', model: null }));
    }
    return active.capability;
  }

  private capReached(
    input: AutoStartInput,
    conversationId: string,
    active: ActiveAutoRun,
    deadline: number,
  ): { reason: AutoWaitReason; detail: string } | null {
    const state = this.state(conversationId);
    // A cap of zero is no cap: a long, productive run is not cut off by a round number, and one that is set parks
    // for the person rather than ending the work.
    if (input.maxTurns > 0 && state.turnCount >= input.maxTurns && !active.acknowledged.has('turn-cap')) {
      return { reason: 'turn-cap', detail: `Reached the ${input.maxTurns}-turn limit set for this run.` };
    }
    if (input.maxCostUsd > 0 && state.costUsd >= input.maxCostUsd && !active.acknowledged.has('cost-cap')) {
      return { reason: 'cost-cap', detail: `Spend reached about $${state.costUsd.toFixed(2)}, past the $${input.maxCostUsd.toFixed(2)} limit set for this run.` };
    }
    if (this.ports.now() >= deadline && !active.acknowledged.has('time-cap')) {
      return { reason: 'time-cap', detail: `Reached the ${input.maxHours}-hour limit set for this run.` };
    }
    return null;
  }

  /**
   * Notes a failure and says whether Auto should press on (true) or stop and ask (false). The test is a real one:
   * the same failure text and the same working tree means nothing moved, however the model describes it.
   */
  private async noteFailure(input: AutoStartInput, active: ActiveAutoRun, signature: string, fingerprint?: string): Promise<boolean> {
    const files = fingerprint
      ?? [...await this.ports.changedFilesFor(input.projectId).catch(() => ['unknown'])].sort().join('\n');
    if (active.repeatSignature === signature && active.repeatFiles === files) {
      active.repeatCount += 1;
    } else {
      active.repeatSignature = signature;
      active.repeatFiles = files;
      active.repeatCount = 1;
    }
    return active.repeatCount < input.maxRepeatedFailures;
  }

  /**
   * Hands the rest of an oversized task to a fresh tab, which picks it up with its own Auto session.
   *
   * Answers whether the hand-off happened. At the limit it does not, and the caller has to say something true about
   * that rather than the hand-off message it used to give regardless.
   */
  private async split(input: AutoStartInput, conversationId: string, active: ActiveAutoRun, directive: AutoSplitDirective): Promise<boolean> {
    const owner = active.ownerWindowId;
    if (input.splitDepth >= MAX_SPLIT_DEPTH) {
      this.record(conversationId, owner, 'warn', `Auto would hand this on again, but the task has already been split ${MAX_SPLIT_DEPTH} times.`);
      return false;
    }
    this.phase(conversationId, owner, 'splitting', `Handing the rest to a new tab: "${directive.title}".`);
    const source = await this.ports.getConversation(conversationId).catch(() => null);
    const fresh = await this.ports.createConversation(input.projectId, directive.title);
    const now = new Date(this.ports.now()).toISOString();
    const seeded: ConversationRecord = {
      ...fresh,
      title: directive.title.slice(0, 120),
      activeAgent: input.agent,
      execution: input.execution,
      route: input.route,
      autonomy: input.autonomy,
      turns: [
        {
          id: `turn_${crypto.randomUUID()}`,
          role: 'user',
          text: `I am continuing "${source?.title ?? 'an earlier task'}" in a new tab. Here is what is left:\n\n${directive.briefing}`,
          createdAt: now,
        },
        { id: `turn_${crypto.randomUUID()}`, role: 'assistant', text: 'I have the briefing and will carry on from here.', createdAt: now },
      ],
    };
    const saved = await this.ports.saveConversation(seeded);
    this.ports.openNewTab(owner, saved);
    this.state(conversationId).splitCount += 1;
    this.record(conversationId, owner, 'split', `"${directive.title}" has its own tab now; this one stops here and the new one carries on.`);
    // Not awaited: this run is finished, and the new tab's session runs on its own.
    void this.start(
      { ...input, conversationId: saved.id, prompt: 'Carry on with the work described in the briefing above.', turnsUsed: 0, splitDepth: input.splitDepth + 1 },
      owner,
      { opened: true },
    ).catch(() => undefined);
    return true;
  }

  private async rest(conversationId: string, active: ActiveAutoRun, ms: number, reason: string): Promise<void> {
    const state = this.state(conversationId);
    const resumeAt = new Date(this.ports.now() + ms);
    state.resumeAt = resumeAt.toISOString();
    state.restReason = reason.slice(0, 400);
    this.phase(conversationId, active.ownerWindowId, 'cooling', `The provider's limit is reached. Resting until ${clock(state.resumeAt)}, then carrying on.`);
    this.record(conversationId, active.ownerWindowId, 'rest', `Rate limited. Resting ${formatDuration(ms)} (rest ${active.restStreak} in a row).`);
    try {
      await sleepAbortable(ms, active.controller.signal);
    } finally {
      state.resumeAt = null;
      state.restReason = null;
    }
  }

  /** Parks the loop on something only a person can settle, and waits until they press Resume. */
  private async pauseForHuman(conversationId: string, active: ActiveAutoRun, reason: AutoWaitReason | null, detail: string): Promise<void> {
    if (active.controller.signal.aborted) return;
    const state = this.state(conversationId);
    active.pauseReason = reason;
    state.waitReason = reason;
    state.waitDetail = detail.slice(0, 600);
    this.phase(conversationId, active.ownerWindowId, 'waiting-for-you', detail);
    // A pause a person asked for, or one waiting on their answer, is not a problem to flag at them.
    const kind = reason === null || reason === 'approval' ? 'info' : 'warn';
    this.record(conversationId, active.ownerWindowId, kind, detail.slice(0, 500));
    await new Promise<void>((resolve) => { active.wake = resolve; });
    active.wake = null;
    active.pauseReason = null;
    state.waitReason = null;
    state.waitDetail = null;
  }

  private fresh(conversation: ConversationRecord, input: AutoStartInput, command: string): AutoStatus {
    const now = new Date(this.ports.now()).toISOString();
    return {
      conversationId: conversation.id,
      projectId: input.projectId,
      phase: 'starting',
      message: 'Starting.',
      turnCount: input.turnsUsed,
      maxTurns: input.maxTurns,
      checkCommand: command,
      checkStatus: 'unknown',
      activeProvider: input.execution,
      fallbackProvider: null,
      cliResumeAt: null,
      resumeAt: null,
      restReason: null,
      waitReason: null,
      waitDetail: null,
      splitCount: 0,
      costUsd: 0,
      startedAt: now,
      updatedAt: now,
      log: [],
    };
  }

  private state(conversationId: string): AutoStatus {
    const state = this.statuses.get(conversationId);
    if (!state) throw new Error('Auto has no state for this conversation.');
    return state;
  }

  private phase(conversationId: string, owner: number, phase: AutoStatus['phase'], message: string): void {
    const state = this.state(conversationId);
    state.phase = phase;
    state.message = message.slice(0, 600);
    this.publish(conversationId, owner);
  }

  private settle(conversationId: string, owner: number, phase: 'finished' | 'stopped' | 'failed', message: string): void {
    const state = this.state(conversationId);
    state.resumeAt = null;
    state.restReason = null;
    state.waitReason = null;
    state.waitDetail = null;
    this.record(conversationId, owner, phase === 'failed' ? 'warn' : 'info', message);
    this.phase(conversationId, owner, phase, message);
    forgetSupervisionStop(conversationId);
    forgetRunBrief(conversationId);
    // A split run leaves the conversation recorded as whichever role ran last; put the composer's own choices back.
    const run = this.runs.get(conversationId);
    if (run?.architect) void Promise.resolve(this.ports.restoreComposer?.(conversationId, run.architect.composer)).catch(() => undefined);
  }

  private record(conversationId: string, owner: number, kind: AutoLogEntry['kind'], text: string): void {
    const state = this.state(conversationId);
    state.log = [...state.log, { at: new Date(this.ports.now()).toISOString(), kind, text: text.slice(0, 500) }].slice(-LOG_LIMIT);
    this.publish(conversationId, owner);
  }

  private publish(conversationId: string, owner: number): void {
    const state = this.state(conversationId);
    state.updatedAt = new Date(this.ports.now()).toISOString();
    this.ports.announce(owner, state);
  }
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "1 turn" / "3 turns", so a status line never reads like a filled-in template. */
function turns(count: number): string {
  return `${count} turn${count === 1 ? '' : 's'}`;
}
