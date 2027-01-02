import { buildCommandRisk, type CommandRisk } from './build-safety';
import { lastReplyObject } from './reply-json';

export type CloudSupervisionMode = 'off' | 'key-moments' | 'close';
export type SupervisionAction = 'continue' | 'redirect' | 'stop';
export interface SupervisionReply { action: SupervisionAction; instruction: string }
export interface SupervisionActivity {
  rounds: number;
  sinceLookMs: number;
  changedFiles: readonly string[];
  previousFiles: readonly string[];
  planWritten: boolean;
  firstPlanLookDone: boolean;
  lastLookAt: number;
  mode: CloudSupervisionMode;
  looks: number;
  lookLimit: number;
  warning: string | null;
  activitySinceLook: boolean;
}

export type RuntimeSupervisionDecision = { action: SupervisionAction; instruction: string; costUsd?: number; look?: number; redirects?: number; stops?: number } | null;
export interface SupervisionLookReport {
  look: number;
  reason: string;
  decision: RuntimeSupervisionDecision;
  redirects: number;
  stops: number;
}
export interface RuntimeSupervisionRound {
  round: number;
  calls: ReadonlyArray<{ name: string; arguments: string }>;
  results: string;
}
export type RuntimeSupervisionCall = (input: {
  reason: string;
  round: RuntimeSupervisionRound;
}, signal: AbortSignal) => Promise<RuntimeSupervisionDecision>;

/**
 * A supervision stop as its own error type. The instruction is written by the cloud model, so its wording carries no
 * guarantee: what tells a deliberate stop apart from a provider failure is this type and the recorded decision behind
 * it, never a match on the failure message (KAI-FIX-REPORT F4).
 */
export class SupervisionStoppedError extends Error {
  constructor(readonly reason: string) {
    super(`Cloud supervision stopped this turn: ${reason}`);
    this.name = 'SupervisionStoppedError';
  }
}

/**
 * The stops the cloud supervisor decided on, recorded the moment a decision is parsed — while it is still a decision,
 * before the runtime turns it into an ordinary failed turn — and consumed once by the Architect loop, so it ends the
 * run instead of retrying the turn. Keyed by the conversation the builder's turns carry, like the run briefs; the cap
 * keeps entries from piling up over a long uptime.
 */
const stopsByConversation = new Map<string, string>();
const SUPERVISION_STOP_REGISTRY_LIMIT = 200;

export function rememberSupervisionStop(conversationId: string, instruction: string): void {
  stopsByConversation.set(conversationId, instruction);
  while (stopsByConversation.size > SUPERVISION_STOP_REGISTRY_LIMIT) {
    const oldest = stopsByConversation.keys().next();
    if (oldest.done) break;
    stopsByConversation.delete(oldest.value);
  }
}

/** The recorded stop for this conversation, removed: a stop is acted on once. */
export function takeSupervisionStop(conversationId: string): string | undefined {
  const stop = stopsByConversation.get(conversationId);
  if (stop !== undefined) stopsByConversation.delete(conversationId);
  return stop;
}

export function forgetSupervisionStop(conversationId: string): void {
  stopsByConversation.delete(conversationId);
}

/**
 * The first stop a run receives becomes a redirect: the builder is asked to say what is missing or blocking before
 * going on, so a stop caused by a blank the reviewer was shown — scope KAI itself left empty — does not end the run.
 * Any stop after the first is obeyed as written. Only a stop is ever softened; other replies pass through untouched.
 */
export function softenFirstStop(
  reply: { action: 'continue' | 'redirect' | 'stop'; instruction: string },
  stopsSoFar: number,
): { action: 'continue' | 'redirect' | 'stop'; instruction: string } {
  if (reply.action !== 'stop' || stopsSoFar > 0) return reply;
  return {
    action: 'redirect',
    instruction: `The supervisor would stop this run: ${reply.instruction}. Before going on, say in one or two sentences what is missing or blocking. Then carry on if you can; if you cannot, stop and report why.`,
  };
}

/** The shared gate used by the run coordinator before it creates a reviewer call. */
export function supervisionEligibility(input: {
  builderOnOwnHardware: boolean;
  canEdit: boolean;
  mode: CloudSupervisionMode;
  cloudReviewerAvailable: boolean;
  cloudAllowed: boolean;
}): { eligible: boolean; reason?: string } {
  if (!input.builderOnOwnHardware) return { eligible: false, reason: 'the builder is not running on your own hardware' };
  if (!input.canEdit) return { eligible: false, reason: 'this is a read-only run' };
  if (input.mode === 'off') return { eligible: false, reason: 'Cloud supervision is off' };
  if (!input.cloudAllowed) return { eligible: false, reason: 'cloud help is off for this run' };
  if (!input.cloudReviewerAvailable) return { eligible: false, reason: 'no cloud reviewer is available' };
  return { eligible: true };
}

/** Tracks tool-round timing and applies the shared policy before making the injected cloud call. */
/**
 * Whether a shell command changes files. A builder that edits through a shell tool (`run_command`, the kai-terminal
 * tools) is not idle: its command may rewrite files without any tool named like a write, and counting it as a write
 * keeps the two write-stall warnings honest.
 */
export function shellCommandWrites(command: string): boolean {
  const text = command.trim();
  if (!text) return false;
  if (/\b(?:Set-Content|Add-Content|Out-File|New-Item)\b/i.test(text)) return true;
  if (/\b(?:sed|perl)\b[^\n;&|]*\s-i\b/.test(text)) return true;
  if (/\bgit\s+(?:apply|mv)\b/.test(text)) return true;
  if (/\b(?:npm\s+(?:install|i)|pnpm\s+add|yarn\s+add|bun\s+add)\b/.test(text)) return true;
  if (/(?:^|[;&|]\s*|\bsudo\s+|\benv\s+|\bxargs\s+)(?:tee|touch|mkdir|rm|mv|cp|patch)(?:\s|$)/.test(text)) return true;
  return redirectWrites(text);
}

/**
 * An output redirect writes a file, except an fd duplication (`2>&1`) or a throwaway sink (`/dev/null`, `nul`).
 */
function redirectWrites(command: string): boolean {
  for (const match of command.matchAll(/>{1,2}\s*(\S*)/g)) {
    const target = match[1] ?? '';
    if (target.startsWith('&')) continue;
    if (/^(?:\/dev\/null|nul(?::\d+)?|null)$/i.test(target)) continue;
    return true;
  }
  return false;
}

/**
 * Whether a shell command is a long-running build, install, package or test. Such a command can run for minutes
 * without touching a tracked file, so running it is progress, not an idle stall: it resets the time-based write
 * stall (not the twelve-round count one, which a single long command never trips anyway).
 */
export function shellCommandIsLongRunning(command: string): boolean {
  const text = command.trim();
  if (!text) return false;
  return /\b(?:build|rebuild|compile|bundle|package|dist|release|install|setup|tsc|webpack|vite|rollup|esbuild|swc|tauri|electron-builder|cargo|rustc|make|msbuild|gradle|gradlew|mvn|xcodebuild|dotnet|cmake|ninja|vitest|jest|mocha|pytest|playwright|cypress|test)\b/i.test(text);
}

const SHELL_TOOL_NAME = /^(?:run_command|mcp_kai[-_](?:terminal_terminal_(?:run|start|write)|window_app_open))$/;

/** A shell call whose command changes files counts as a write, like a tool named like one; its files are not tracked. */
function shellCallWritesFile(item: { name: string; arguments: string }): boolean {
  if (!SHELL_TOOL_NAME.test(item.name)) return false;
  let parsed: { command?: unknown; input?: unknown };
  try {
    parsed = JSON.parse(item.arguments) as { command?: unknown; input?: unknown };
  } catch {
    return false;
  }
  const command = parsed.command ?? parsed.input;
  return typeof command === 'string' && shellCommandWrites(command);
}

/** A shell call that runs a long build, install, package or test, parsed the same way as shellCallWritesFile. */
function shellCallIsLongRunning(item: { name: string; arguments: string }): boolean {
  if (!SHELL_TOOL_NAME.test(item.name)) return false;
  let parsed: { command?: unknown; input?: unknown };
  try {
    parsed = JSON.parse(item.arguments) as { command?: unknown; input?: unknown };
  } catch {
    return false;
  }
  const command = parsed.command ?? parsed.input;
  return typeof command === 'string' && shellCommandIsLongRunning(command);
}

export class CloudSupervisionObserver {
  private rounds = 0;
  private planWritten = false;
  private firstPlanLookDone = false;
  private looks = 0;
  private lastLookAt = 0;
  private firstRoundAt = 0;
  private lastToolSignature = '';
  private repeatedToolRounds = 0;
  private lastResultSignature = '';
  private repeatedResultRounds = 0;
  private lastCheckFailure = '';
  private repeatedCheckFailures = 0;
  private lastWriteRound = 0;
  private lastWriteAt = 0;
  private readonly changedFiles = new Set<string>();
  private redirects = 0;
  private stops = 0;
  private lastWarningSent = '';
  private noPlanLookDone = false;

  constructor(
    private readonly call: RuntimeSupervisionCall,
    private readonly lookLimit = 6,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = 120_000,
    private readonly mode: CloudSupervisionMode = 'key-moments',
    private readonly canLook: () => boolean = () => true,
    private readonly onLook?: (report: SupervisionLookReport) => void,
    /**
     * Read each round, not once at construction: whether this run is expected to change files can change mid-run.
     * False for a run whose task is not expected to change files, which never gets the two write-stall warnings.
     */
    private readonly expectsWrites: () => boolean = () => true,
  ) {}

  async afterToolRound(round: RuntimeSupervisionRound, signal: AbortSignal): Promise<RuntimeSupervisionDecision> {
    this.rounds = Math.max(this.rounds, round.round);
    const now = this.now();
    if (!this.firstRoundAt) this.firstRoundAt = now;
    if (round.calls.some((item) => item.name === 'update_plan' && hasPlanItems(item.arguments))) this.planWritten = true;
    const toolSignature = JSON.stringify(round.calls);
    this.repeatedToolRounds = toolSignature === this.lastToolSignature ? this.repeatedToolRounds + 1 : 1;
    this.lastToolSignature = toolSignature;
    const resultSignature = round.results.trim().slice(0, 1_000);
    this.repeatedResultRounds = resultSignature && resultSignature === this.lastResultSignature ? this.repeatedResultRounds + 1 : 1;
    this.lastResultSignature = resultSignature;
    const checkFailure = /(?:test|check|typecheck|lint|build|verify).*(?:failed|error|exit code [1-9])|(?:failed|error|exit code [1-9]).*(?:test|check|typecheck|lint|build|verify)/i.test(round.results)
      ? round.results.trim().slice(-600)
      : '';
    this.repeatedCheckFailures = checkFailure && checkFailure === this.lastCheckFailure ? this.repeatedCheckFailures + 1 : checkFailure ? 1 : 0;
    this.lastCheckFailure = checkFailure;
    const writeCall = round.calls.find((item) => /(?:write|edit|patch|create|replace|delete|rename)/i.test(item.name));
    if (writeCall) {
      this.lastWriteRound = round.round;
      this.lastWriteAt = now;
      const file = /(?:"path"\s*:\s*"([^"]+)"|"file"\s*:\s*"([^"]+)")/.exec(writeCall.arguments);
      if (file) this.changedFiles.add(file[1] ?? file[2]!);
    } else if (round.calls.some(shellCallWritesFile)) {
      // A shell command that changes files is a write too; which files it touched stays unknown.
      this.lastWriteRound = round.round;
      this.lastWriteAt = now;
    } else if (round.calls.some(shellCallIsLongRunning)) {
      // A long build, install, package or test can run for minutes without touching a tracked file; running it is
      // progress, not an idle stall, so it resets the time-based write stall. The twelve-round count stall and the
      // repeat stalls stay strict, so a run that only spins is still caught.
      this.lastWriteAt = now;
    }
    const expectsWrites = this.expectsWrites();
    const rawWarning = this.repeatedToolRounds >= 3 ? 'the same tool call repeated three times'
      : this.repeatedResultRounds >= 3 ? 'the same tool result repeated three times'
      : this.repeatedCheckFailures >= 2 ? 'the same check failed twice'
      : expectsWrites && this.rounds - this.lastWriteRound >= 12 ? 'no file write in twelve tool rounds'
      : expectsWrites && now - (this.lastWriteAt || this.firstRoundAt) >= 10 * 60_000 ? 'no file write for ten minutes'
      : null;
    const warning = rawWarning && rawWarning !== this.lastWarningSent ? rawWarning : null;
    if (!rawWarning) this.lastWarningSent = '';
    const activity: SupervisionActivity = {
      rounds: this.rounds,
      sinceLookMs: this.lastLookAt ? this.now() - this.lastLookAt : 0,
      changedFiles: [...this.changedFiles],
      previousFiles: [...this.changedFiles],
      planWritten: this.planWritten,
      firstPlanLookDone: this.firstPlanLookDone,
      lastLookAt: this.lastLookAt,
      mode: this.mode,
      looks: this.looks,
      lookLimit: this.lookLimit,
      warning,
      activitySinceLook: round.calls.length > 0,
    };
    const reason = supervisionTrigger(activity, this.now());
    const effectiveReason = reason === 'the builder has completed three tool rounds without a step plan' && this.noPlanLookDone ? null : reason;
    if (!effectiveReason || signal.aborted || !this.canLook()) return null;
    if (warning) this.lastWarningSent = warning;
    return this.consultLook(effectiveReason, round, signal);
  }

  /** Loop and thinking cut-offs need a look before the reply is retried, even during tool-look cooldown. */
  async afterReplyCutoff(reason: string, repeatedBlock: string, signal: AbortSignal): Promise<RuntimeSupervisionDecision> {
    if (this.mode === 'off' || this.looks >= this.lookLimit || signal.aborted || !this.canLook()) return null;
    const excerpt = safeSupervisionExcerpt('', repeatedBlock, 400) ?? '[sensitive excerpt omitted]';
    return this.consultLook(`${reason}; Repeated block: “${excerpt}”`, {
      round: this.rounds,
      calls: [],
      results: `Repeated block: ${excerpt}`,
    }, signal);
  }

  private async consultLook(reason: string, round: RuntimeSupervisionRound, signal: AbortSignal): Promise<RuntimeSupervisionDecision> {
    this.looks += 1;
    if (this.planWritten) this.firstPlanLookDone = true;
    if (!this.planWritten && this.rounds >= 3) this.noPlanLookDone = true;
    let lookedDecision: RuntimeSupervisionDecision = null;
    try {
      const decision = await callWithSupervisionTimeout(this.call, { reason, round }, signal, this.timeoutMs);
      if (!decision || !(['continue', 'redirect', 'stop'] as const).includes(decision.action) || !decision.instruction.trim()) return null;
      if (decision.action === 'redirect') this.redirects += 1;
      if (decision.action === 'stop') this.stops += 1;
      lookedDecision = { ...decision, instruction: decision.instruction.trim().slice(0, 600), look: this.looks, redirects: this.redirects, stops: this.stops };
      return lookedDecision;
    } catch {
      return null;
    } finally {
      // Cooldown starts when the look finishes, so its network wait does not consume builder time.
      this.lastLookAt = this.now();
      try { this.onLook?.({ look: this.looks, reason, decision: lookedDecision, redirects: this.redirects, stops: this.stops }); } catch { /* Reporting must never interrupt the builder. */ }
    }
  }
}

async function callWithSupervisionTimeout(
  call: RuntimeSupervisionCall,
  input: { reason: string; round: RuntimeSupervisionRound },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RuntimeSupervisionDecision> {
  const controller = new AbortController();
  const abort = (): void => controller.abort(signal.reason);
  let cancelLook: (() => void) | undefined;
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(input, controller.signal),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
      }),
      new Promise<null>((resolve) => {
        cancelLook = () => resolve(null);
        if (signal.aborted) cancelLook();
        else signal.addEventListener('abort', cancelLook, { once: true });
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    if (cancelLook) signal.removeEventListener('abort', cancelLook);
  }
}

export function parseSupervisionReply(text: string): SupervisionReply | null {
  const reply = lastReplyObject(text, (value): value is SupervisionReply => {
    if (!value || typeof value !== 'object') return false;
    const parsed = value as Record<string, unknown>;
    return (parsed.action === 'continue' || parsed.action === 'redirect' || parsed.action === 'stop')
      && typeof parsed.instruction === 'string' && parsed.instruction.trim().length > 0;
  });
  // Only a next step can name a command the builder would run; a stop's wording ends the run as it is (KAI-FIX-REPORT).
  return reply && reply.action !== 'stop' ? { action: reply.action, instruction: screenSupervisorInstruction(reply.instruction) } : reply;
}

/**
 * Commands the reviewer tells the builder to run that KAI's own safety layer refuses are flagged before the builder
 * reaches them: buildCommandRisk is the single source of truth for what KAI refuses, so the warning names the command,
 * says why it is refused, and asks for another way to the same goal.
 */
export function screenSupervisorInstruction(instruction: string): string {
  const refused = [...new Map(
    [...instruction.matchAll(/`([^`\n]+)`/g)]
      .map((match) => match[1]!.trim())
      .filter((command) => command.length > 0)
      .map((command) => [command, buildCommandRisk(command)] as const),
  )]
    .filter(([, risk]) => risk !== null)
    .map(([command, risk]) => ({ command, reason: (risk as NonNullable<CommandRisk>).reason }));
  if (refused.length === 0) return instruction;
  const listed = refused.map(({ command, reason }) => `\`${command}\` (${reason})`).join(', ');
  return `${instruction} Note: KAI will refuse ${listed}, so the builder must reach the same goal another way.`;
}

/**
 * The two warnings that only make sense for a task expected to change files (KAI-FIX-REPORT F3). A brief that only
 * runs tests or checks has no files to edit, so for that run these warnings are noise, not signal.
 */
export const WRITE_WARNING_REASONS = ['no file write in twelve tool rounds', 'no file write for ten minutes'] as const;

export function isWriteWarningReason(reason: string): boolean {
  return (WRITE_WARNING_REASONS as readonly string[]).includes(reason);
}

export function supervisionTrigger(state: SupervisionActivity, now: number): string | null {
  if (state.mode === 'off' || state.looks >= state.lookLimit) return null;
  const firstPlan = state.planWritten && !state.firstPlanLookDone;
  if (firstPlan) return 'the builder wrote its first step plan';
  if (state.lastLookAt > 0 && now - state.lastLookAt < 180_000) return null;
  if (!state.planWritten && state.rounds >= 3) return 'the builder has completed three tool rounds without a step plan';
  if (!state.warning && state.mode === 'close' && state.activitySinceLook && state.lastLookAt > 0 && now - state.lastLookAt >= 180_000) return 'three minutes of new activity';
  if (!state.warning) return null;
  return state.warning;
}

const SECRET = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._-]{12,})\b/g;
const SECRET_FILE = /(^|\/)(\.env(?:\.|$)|.*(?:credential|secret|token|\.pem$|\.key$).*)/i;

export function safeSupervisionExcerpt(path: string, text: string, limit = 1_000): string | null {
  const normalized = path.replace(/\\/g, '/');
  if (SECRET_FILE.test(normalized)) return null;
  return text.replace(SECRET, '[redacted]').slice(0, limit);
}

export function supervisionPrompt(input: {
  task: string; acceptance: string[]; files: string[]; declined: string[]; plan: string;
  calls: Array<{ call: string; result: string }>; changed: string[]; reason: string;
}): string {
  const safe = (value: string, limit: number): string => value.replace(SECRET, '[redacted]').slice(0, limit);
  const lines = [
    'You supervise a builder running on the user’s own hardware. You have no tools and must not edit files. Return exactly one JSON object: {"action":"continue"|"redirect"|"stop","instruction":"one short concrete next step or reason"}. A redirect cannot widen the approved file list, permissions, or away policy, and cannot approve anything. A redirect stays inside the step or task the builder was given: never point it at other work, even when you see other work left to do. KAI refuses commands that discard or rewrite work or history (for example git restore, git checkout of a file, git reset, git clean, git rm, git push, and git subcommands it does not know), so never instruct the builder to run them; suggest a safe alternative or say what is blocked.',
    `Task: ${safe(input.task, 900)}`,
    `Acceptance checks: ${safe(input.acceptance.join('; '), 700)}`,
    `Allowed files: ${safe(input.files.join(', '), 500)}`,
    `Person's declined items: ${safe(input.declined.join('; '), 350)}`,
    `Builder plan: ${safe(input.plan, 700)}`,
    `Recent calls/results: ${safe(input.calls.map((item) => `${item.call} => ${item.result}`).join('\n'), 1_700)}`,
    `Files changed: ${safe(input.changed.join(', '), 500)}`,
    `Why looking: ${safe(input.reason, 250)}`,
  ];
  return lines.join('\n').slice(0, 6_000);
}

/** A plan call with no steps (`{}`) was refused by the tool, so it is not a plan written. */
function hasPlanItems(argumentsText: string | undefined): boolean {
  try {
    const items = (JSON.parse(argumentsText ?? '') as { items?: unknown } | null)?.items;
    return Array.isArray(items) && items.length > 0;
  } catch {
    // Arguments cut for length are still a real plan.
    return /"items"\s*:\s*\[\s*\{/.test(argumentsText ?? '');
  }
}
