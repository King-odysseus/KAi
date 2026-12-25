import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHITECT_BRIEF_SENTINEL,
  ARCHITECT_REPORT_SENTINEL,
  ARCHITECT_STUCK_SENTINEL,
  ARCHITECT_VERDICT_SENTINEL,
  architectRunInputSchema,
  architectSplitActive,
  autoStartInputSchema,
  createDefaultSettings,
  isPlanningGradeModel,
  isSafeCheckCommand,
  isPlanningGradeTarget,
  roleTargetKey,
  roleTargetSchema,
  isLocalProvider,
  directProviderPreset,
  type AgentRunRequest,
  type AgentRunResult,
  type ArchitectSplit,
  type ArchitectStatus,
  type AutoStatus,
  type ConversationRecord,
  type RoleTarget,
} from '@kai/contracts';
import {
  ArchitectCoach,
  ArchitectLoop,
  extractJsonAfter,
  parseBrief,
  parseVerdict,
  repeatsItself,
  implementerAutonomy,
  limitKey,
  failedOnLimit,
  parseReport,
  changedPaths,
  crossCheckReport,
  sameStuckReason,
  stuckReason,
  namedStuckCause,
  REVISIONS_BEFORE_STEP_IN,
  ROUNDS_BEFORE_ASKING,
  BRIEF_LOG_REPLY_CHARS,
  logExcerpt,
  briefParseFailure,
  briefWithinTask,
  rememberRunBrief,
  runBriefFor,
  forgetRunBrief,
  setBriefFailureLog,
  isSmallBuilder,
  planPrompt,
  stepPrompt,
  stepReviewNote,
  stripSelfVerdict,
  askSuggestion,
  SelfVerdictLog,
  type ArchitectLoopPorts,
  type ComposerRecord,
} from '../apps/desktop/src/main/architect-loop';
import { rememberSupervisionStop, takeSupervisionStop } from '../apps/desktop/src/main/cloud-supervision';
import { DesktopAutoSession, withImplementer, type AutoSessionPorts, type AutoWindowPort } from '../apps/desktop/src/main/auto-session';
import { resolveApiConnection } from '../apps/desktop/src/main/api-connection';
import { RepeatWatch, onRepeatDetected, withRepeatNotice } from '../apps/desktop/src/main/repeat-watch';

const BRIEF = { goal: 'Add the parser', files: ['src/parser.ts'], avoid: ['src/legacy.ts'], doneChecks: ['parser.test.ts passes'] };
const brief = (goal = BRIEF.goal): string => `Here is the plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, goal })}`;
const verdict = (kind: 'approve' | 'revise' | 'replan', extra: Record<string, unknown> = {}): string =>
  `Reviewed.\n${ARCHITECT_VERDICT_SENTINEL} ${JSON.stringify({ verdict: kind, summary: `${kind} it`, corrections: kind === 'revise' ? ['Fix the off-by-one in parse()'] : [], ...extra })}`;

const CLAUDE: RoleTarget = { execution: 'cli', agent: 'claude', model: 'opus' };
const CODEX: RoleTarget = { execution: 'cli', agent: 'codex' };
const KIMI_API: RoleTarget = { execution: 'api', api: { provider: 'moonshot', credentialId: 'provider.kimi-work', model: 'kimi-k3' } };
const LOCAL: RoleTarget = { execution: 'api', api: { provider: 'ollama', model: 'qwen2.5-coder' } };

function split(overrides: Partial<ArchitectSplit> = {}): ArchitectSplit {
  return { enabled: true, architect: CLAUDE, implementer: CODEX, fallback: null, ...overrides };
}

interface Script {
  /** What the Architect says to the Nth review (1-based). The last entry repeats. */
  verdicts?: string[];
  /** What the Implementer prints on the Nth build turn. The last entry repeats. */
  built?: string[];
  /** Targets that cannot run, by key. */
  down?: RoleTarget[];
  planOutput?: string;
  /** What the Architect replies to the Nth plan ask (1-based, counting the retry after an unreadable reply). The last entry repeats. */
  planOutputs?: string[];
  /** What running the brief's check command gives, per call (last repeats). Without it the port is absent. */
  checks?: Array<{ passed: boolean; exitCode?: number | null; output?: string }>;
  /** What each role's runs cost, in USD. */
  architectCost?: number;
  implementerCost?: number;
  /** The working tree never changes, whatever the Implementer does. */
  unchanged?: boolean;
  /** The review material never changes, but the content fingerprint does (an edit the diff text cannot show). */
  fingerprintChanges?: boolean;
  /** The first build turn fails once. */
  failFirstBuild?: boolean;
  /** The first build turn fails the way a supervision stop does: the stop is recorded, as ipc.ts records it. */
  supervisionStopFirstBuild?: string;
  /** The first build turn does not end until it is cancelled. */
  hangFirstBuild?: boolean;
  /** The project's own test command, offered when the brief names none. */
  suggested?: string;
  /** Agents whose subscription has hit its usage limit: every run on them fails with that message. */
  limitAgents?: string[];
  /** The open project's folder, given when the loop should be told where the project lives. */
  projectRoot?: string;
  /** Why the run cannot commit or push, when it cannot. */
  publishNote?: string;
}

function scripted(script: Script = {}) {
  const requests: AgentRunRequest[] = [];
  const architectPrompts: string[] = [];
  const buildPrompts: string[] = [];
  const announced: ArchitectStatus[] = [];
  let reviews = 0;
  let builds = 0;
  let plans = 0;
  let release: (() => void) | null = null;
  const checkCalls: string[] = [];
  const restored: Array<{ conversationId: string; composer: ComposerRecord }> = [];
  const down = new Set((script.down ?? []).map(roleTargetKey));
  const pick = <T,>(list: T[] | undefined, n: number, fallback: T): T => (list && list.length ? list[Math.min(n, list.length) - 1]! : fallback);

  const ports: ArchitectLoopPorts = {
    runAgent: async (request): Promise<AgentRunResult> => {
      requests.push(request);
      if (script.limitAgents?.includes(request.agent as string) && request.execution !== 'api') {
        return { conversation: {} as never, status: 'failed', error: 'You have hit your usage limit. It resets at 3pm.', output: '', costUsd: 0 };
      }
      if (request.freshSession) {
        architectPrompts.push(request.prompt);
        if (request.prompt.includes('reviewing the Implementer')) {
          reviews += 1;
          return { conversation: {} as never, status: 'completed', output: pick(script.verdicts, reviews, verdict('approve')), costUsd: script.architectCost ?? 0 };
        }
        if (request.prompt.includes('the Implementer is stuck')) return { conversation: {} as never, status: 'completed', output: brief('A better plan'), costUsd: script.architectCost ?? 0 };
        plans += 1;
        return { conversation: {} as never, status: 'completed', output: pick(script.planOutputs, plans, script.planOutput ?? brief()), costUsd: script.architectCost ?? 0 };
      }
      builds += 1;
      buildPrompts.push(request.prompt);
      if (script.failFirstBuild && builds === 1) return { conversation: {} as never, status: 'failed', error: 'connection dropped', output: '', costUsd: 0 };
      if (script.supervisionStopFirstBuild && builds === 1) {
        // What the runtime does when the cloud supervisor says stop, and what ipc.ts records when it parses that decision.
        rememberSupervisionStop(request.conversationId, script.supervisionStopFirstBuild);
        return { conversation: {} as never, status: 'failed', error: `Cloud supervision stopped this turn: ${script.supervisionStopFirstBuild}`, output: '', costUsd: 0 };
      }
      if (script.hangFirstBuild && builds === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
        return { conversation: {} as never, status: 'completed', cancelled: true, output: 'half done', costUsd: 0 };
      }
      return { conversation: {} as never, status: 'completed', output: pick(script.built, builds, 'Built it.'), costUsd: script.implementerCost ?? 0 };
    },
    ...(script.checks ? {
      runCheck: async (_projectId: string, command: string) => {
        checkCalls.push(command);
        const next = pick(script.checks, checkCalls.length, { passed: true });
        return { passed: next.passed, exitCode: next.exitCode ?? (next.passed ? 0 : 1), output: next.output ?? '' };
      },
    } : {}),
    restoreComposer: async (conversationId: string, composer: ComposerRecord) => { restored.push({ conversationId, composer }); },
    ready: async (target) => (down.has(roleTargetKey(target)) ? { ready: false, reason: 'signed out' } : { ready: true }),
    reviewMaterial: async () => (script.unchanged ? '--- src/parser.ts\n+ export function parse() {}' : `--- src/parser.ts\n+ export function parse() {} // build ${builds}`),
    cancelAgent: () => { release?.(); return true; },
    ...(script.fingerprintChanges ? { fingerprint: async () => `fp-${builds}` } : {}),
    ...(script.suggested ? { suggestCheck: async () => script.suggested! } : {}),
    ...(script.projectRoot !== undefined ? { projectRoot: async () => script.projectRoot! } : {}),
    ...(script.publishNote !== undefined ? { publishingNote: async () => script.publishNote! } : {}),
    announce: (_owner, status) => { announced.push(structuredClone(status)); },
    now: () => Date.now(),
    agentNames: () => ({ claude: 'Claude', codex: 'Codex' }),
  };
  return { ports, requests, architectPrompts, buildPrompts, announced, checkCalls, restored, reviews: () => reviews, builds: () => builds };
}

const input = (s: ArchitectSplit, overrides: Record<string, unknown> = {}) =>
  architectRunInputSchema.parse({
    conversationId: 'conv-1', projectId: 'p1', prompt: 'Add a parser for the config file.', split: s,
    route: 'direct', autonomy: 'full', agent: 'claude', ...overrides,
  });

async function finish(loop: ArchitectLoop, id = 'conv-1'): Promise<ArchitectStatus> {
  await vi.waitFor(() => {
    const status = loop.status(id);
    if (loop.isRunning(id) && status?.phase !== 'waiting-for-you') throw new Error('still running');
  }, { timeout: 4_000 });
  return loop.status(id)!;
}

describe('the split\'s contract', () => {
  it('needs an agent for a CLI role and a connection for an API role', () => {
    expect(roleTargetSchema.safeParse({ execution: 'cli' }).success).toBe(false);
    expect(roleTargetSchema.safeParse({ execution: 'api' }).success).toBe(false);
    expect(roleTargetSchema.safeParse(CLAUDE).success).toBe(true);
    expect(roleTargetSchema.safeParse(KIMI_API).success).toBe(true);
  });

  it('is active only when it is on and both main roles are chosen', () => {
    expect(architectSplitActive(split())).toBe(true);
    expect(architectSplitActive(split({ enabled: false }))).toBe(false);
    expect(architectSplitActive(split({ implementer: null }))).toBe(false);
    expect(architectSplitActive(undefined)).toBe(false);
  });

  it('flags strong models for the Architect without ever blocking a choice', () => {
    for (const model of ['claude-opus-5-5', 'gpt-6.1-sol', 'gemini-3.8-pro', 'deepseek-v4-pro', 'kimi-k3']) expect(isPlanningGradeModel(model)).toBe(true);
    for (const model of ['claude-haiku-5-5', 'gpt-6-luna', 'gemini-3.8-flash', 'deepseek-flash', 'llama-3.1-8b-instant']) expect(isPlanningGradeModel(model)).toBe(false);
    expect(isPlanningGradeTarget(CLAUDE)).toBe(true);
    expect(isPlanningGradeTarget(LOCAL)).toBe(false);
  });

  it('treats the local servers as local: no key, nothing billed', () => {
    for (const provider of ['lmstudio', 'ollama', 'llamacpp', 'vllm'] as const) {
      expect(isLocalProvider(provider)).toBe(true);
      expect(directProviderPreset(provider).defaultBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    }
    expect(isLocalProvider('anthropic')).toBe(false);
  });
});

describe('reading the Architect\'s answers', () => {
  it('finds the JSON after the exact marker, through nested braces and braces inside strings', () => {
    const text = `prose {not json}\n${ARCHITECT_BRIEF_SENTINEL} {"goal":"use } carefully","files":[],"avoid":[],"doneChecks":["a {b}"]}`;
    expect(parseBrief(text)?.goal).toBe('use } carefully');
    expect(parseBrief('a plan with no marker')).toBeNull();
    expect(extractJsonAfter(`${ARCHITECT_BRIEF_SENTINEL} nope`, ARCHITECT_BRIEF_SENTINEL)).toBeNull();
  });

  it('rejects a brief with no done-checks and a verdict that is not one of the three', () => {
    expect(parseBrief(`${ARCHITECT_BRIEF_SENTINEL} {"goal":"x","doneChecks":[]}`)).toBeNull();
    expect(parseVerdict(`${ARCHITECT_VERDICT_SENTINEL} {"verdict":"maybe","summary":"x"}`)).toBeNull();
    expect(parseVerdict(verdict('revise'))?.corrections).toEqual(['Fix the off-by-one in parse()']);
  });
});

describe('a connection for one role', () => {
  const settings = { enabled: false, provider: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com/v1', credentialId: 'provider.anthropic' } as const;

  it('uses the saved key for a provider named alone, and the preset for any other provider', () => {
    expect(resolveApiConnection(settings, { provider: 'anthropic' })).toMatchObject({ enabled: true, credentialId: 'provider.anthropic', model: 'claude-sonnet-5-5' });
    expect(resolveApiConnection(settings, { provider: 'moonshot' })).toMatchObject({ enabled: true, provider: 'moonshot', credentialId: 'provider.moonshot', baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k3' });
  });

  it('lets a role carry its own key and model, so two roles can use two accounts of one vendor', () => {
    expect(resolveApiConnection(settings, { provider: 'anthropic', credentialId: 'provider.anthropic-work', model: 'claude-opus-5-5' }))
      .toMatchObject({ credentialId: 'provider.anthropic-work', model: 'claude-opus-5-5' });
  });

  it('is on even when Settings has the direct API off: choosing a connection for a run is the instruction', () => {
    expect(resolveApiConnection(settings, { provider: 'ollama' }).enabled).toBe(true);
  });
});

describe('the Architect / Implementer loop', () => {
  it('plans, builds from the brief, reviews, and finishes on approval', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.round).toBe(1);
    expect(s.buildPrompts[0]).toContain('Add the parser');
    expect(s.buildPrompts[0]).toContain('parser.test.ts passes');
  });

  it('runs a delivery itself, with no Architect plan or review', async () => {
    const s = scripted({ built: ['Ran it.\n<<KAI_REPORT>> {"filesChanged":[],"checksRun":["bun run tauri build: exit 0"],"unfinished":[]}'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'rebuild and install the app' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.builds()).toBe(1);
    expect(s.reviews()).toBe(0);
    expect(s.architectPrompts).toHaveLength(0);
  });

  it('still reviews a delivery whose report admits it did not launch', async () => {
    const s = scripted({ built: ['Installed.\nNOT LAUNCHED: no display on this headless box\n<<KAI_REPORT>> {"filesChanged":[],"checksRun":["install: exit 0"],"unfinished":[]}'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'rebuild and install the app' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.reviews()).toBe(1);
    expect(s.architectPrompts).toHaveLength(1);
  });

  it('warns before planning when the task names a folder outside the open project, and tells the Architect', async () => {
    const s = scripted({ projectRoot: 'C:\\Users\\mm\\proj' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'Fix the parser in "C:\\Users\\mm\\proj U0".' }), 1);
    const final = await finish(loop);
    const warning = final.log.find((entry) => entry.text.includes('outside the open project'));
    expect(warning).toBeDefined();
    // Said once, as KAI's own note in the log, naming the folder and the open project it is not in.
    expect(final.log.filter((entry) => entry.text.includes('outside the open project'))).toHaveLength(1);
    expect(warning?.role).toBeNull();
    // Read back as the task wrote it, not lower-cased.
    expect(warning?.text).toContain('C:\\Users\\mm\\proj U0');
    expect(warning?.text).toContain('C:\\Users\\mm\\proj');
    expect(warning?.text).toContain('Open that folder as the project to work there.');
    // The Architect's plan prompt carries the same warning, and the cd instruction with it.
    expect(s.architectPrompts[0]).toContain('outside the open project');
    expect(s.architectPrompts[0]).toContain('must cd into it explicitly');
  });

  it('says nothing when the task names only folders inside the open project', async () => {
    const s = scripted({ projectRoot: 'C:\\Users\\mm\\proj' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'Fix the parser in C:\\Users\\mm\\proj\\src\\parser.ts.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => entry.text.includes('outside the open project'))).toBe(false);
    expect(s.architectPrompts[0]).not.toContain('cd into it explicitly');
  });

  it('says nothing when the task names a web route rather than a folder', async () => {
    const s = scripted({ projectRoot: 'C:\\Users\\mm\\proj' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'Add the GET /settings route and fix the parser.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => entry.text.includes('outside the open project'))).toBe(false);
    expect(s.architectPrompts[0]).not.toContain('cd into it explicitly');
  });

  it('keeps the Architect read-only and the Implementer on the agent that was chosen', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { autonomy: 'full', agent: 'qwen' }), 1);
    await finish(loop);
    const architectRuns = s.requests.filter((request) => request.freshSession);
    const builderRuns = s.requests.filter((request) => !request.freshSession);
    expect(architectRuns.length).toBeGreaterThanOrEqual(2);
    for (const request of architectRuns) {
      expect(request).toMatchObject({ agent: 'claude', model: 'opus', autonomy: 'plan', execution: 'cli' });
      // Marked as the Architect's, so nothing is filed about it, and carrying the person's request, not KAI's prompt.
      expect(request).toMatchObject({ splitRole: 'architect', taskText: 'Add a parser for the config file.' });
    }
    // The composer showed qwen, but the Implementer is codex: the chosen role wins, not the composer's agent.
    for (const request of builderRuns) {
      expect(request).toMatchObject({ agent: 'codex', execution: 'cli', autonomy: 'full', splitRole: 'implementer', taskText: 'Add a parser for the config file.' });
      // What is filed about the build is the request, not "You are the Implementer...".
      expect(request.taskText).not.toContain('You are the Implementer');
    }
  });

  it('runs the Implementer through the API it was given, direct, with its own key and model', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: KIMI_API }), { route: 'proxy' }), 1);
    await finish(loop);
    const builder = s.requests.find((request) => !request.freshSession)!;
    expect(builder).toMatchObject({ execution: 'api', route: 'direct', apiConnection: { provider: 'moonshot', credentialId: 'provider.kimi-work', model: 'kimi-k3' } });
    // Never the Architect's connection and never the Settings one: this request names its own.
    expect(builder.model).toBeUndefined();
  });

  it('can use a local model for either role', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ architect: CLAUDE, implementer: LOCAL })), 1);
    await finish(loop);
    expect(s.requests.find((request) => !request.freshSession)).toMatchObject({ execution: 'api', apiConnection: { provider: 'ollama', model: 'qwen2.5-coder' } });
  });

  it('sends work back with the Architect\'s own corrections, then finishes when it is right', async () => {
    const s = scripted({ verdicts: [verdict('revise'), verdict('approve')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.round).toBe(2);
    expect(s.buildPrompts[1]).toContain('Fix the off-by-one in parse()');
    expect(s.buildPrompts[1]).toContain('parser.test.ts passes');
  });

  it('does not wave through a review it could not read', async () => {
    const s = scripted({ verdicts: ['Looks fine to me, ship it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    // Not approved, and not the builder's fault either: the person is asked, and nothing was built again.
    expect(final.phase).toBe('waiting-for-you');
    expect(final.ask?.kind).toBe('unreadable');
    expect(s.builds()).toBe(1);
    expect(final.log.some((entry) => /could not be read/.test(entry.text))).toBe(true);
    loop.stop('conv-1');
  });

  it('steps in with a new brief when the Implementer asks for help', async () => {
    const s = scripted({ built: [`I cannot find the config loader.\n${ARCHITECT_STUCK_SENTINEL} no loader exists`, 'Built it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.architectPrompts.some((prompt) => prompt.includes('the Implementer is stuck'))).toBe(true);
    // The Implementer continues from the Architect's new brief.
    expect(s.buildPrompts[1]).toContain('A better plan');
  });

  it(`steps in after ${REVISIONS_BEFORE_STEP_IN} reviews in a row that send the work back`, async () => {
    const s = scripted({ verdicts: [verdict('revise'), verdict('revise'), verdict('revise'), verdict('approve')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.architectPrompts.filter((prompt) => prompt.includes('failed review 3 times in a row')).length).toBe(1);
    expect(s.buildPrompts[3]).toContain('A better plan');
  });

  it('takes a replacement brief straight from a replan verdict', async () => {
    const newBrief = { goal: 'Start over with a streaming parser', files: [], avoid: [], doneChecks: ['streams'] };
    const s = scripted({ verdicts: [verdict('replan', { brief: newBrief }), verdict('approve')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await finish(loop);
    expect(s.buildPrompts[1]).toContain('Start over with a streaming parser');
  });

  it('asks Continue or Finish instead of cutting a run off, and finishes when told to', async () => {
    const s = scripted({ verdicts: [verdict('revise')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const waiting = await finish(loop);
    expect(waiting.phase).toBe('waiting-for-you');
    expect(waiting.round).toBeGreaterThanOrEqual(ROUNDS_BEFORE_ASKING);
    loop.answer('conv-1', false);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.message).toMatch(/without the Architect's approval/);
  });

  it('carries on past the question when told to continue', async () => {
    const s = scripted({ verdicts: [verdict('revise')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const first = await finish(loop);
    const roundAtQuestion = first.round;
    loop.answer('conv-1', true);
    await vi.waitFor(() => expect(loop.status('conv-1')!.round).toBeGreaterThan(roundAtQuestion), { timeout: 4_000 });
    await loop.stop('conv-1');
  });

  it('uses the fallback when the Architect is unavailable, and says so', async () => {
    const s = scripted({ down: [CLAUDE] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ fallback: KIMI_API })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.fallbackUsed).toBe(true);
    expect(final.log.some((entry) => /unavailable.*standing in/.test(entry.text) && /signed out/.test(entry.text))).toBe(true);
    const architectRuns = s.requests.filter((request) => request.freshSession);
    for (const request of architectRuns) expect(request).toMatchObject({ execution: 'api', autonomy: 'plan', apiConnection: { provider: 'moonshot' } });
  });

  it('falls back to the Implementer when no fallback was chosen', async () => {
    const s = scripted({ down: [CLAUDE] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.fallbackUsed).toBe(true);
    expect(s.requests.filter((request) => request.freshSession).every((request) => request.agent === 'codex')).toBe(true);
  });

  it('moves on to the next available model when the Architect and its chosen fallback are both unavailable', async () => {
    const s = scripted({ down: [CLAUDE, KIMI_API] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ fallback: KIMI_API })), 1);
    const final = await finish(loop);
    // The Implementer is the next one in the split that can run, so it plans and reviews instead of the run failing.
    expect(final.phase).toBe('finished');
    expect(final.fallbackUsed).toBe(true);
    expect(s.requests.filter((request) => request.freshSession).every((request) => request.agent === 'codex')).toBe(true);
    expect(final.log.some((entry) => /Claude · opus.*unavailable/.test(entry.text))).toBe(true);
  });

  it('fails before any planning is paid for when the Implementer is unavailable', async () => {
    const s = scripted({ down: [KIMI_API] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: KIMI_API })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    expect(final.message).toMatch(/Implementer/);
    expect(final.message).toMatch(/signed out/);
    expect(s.requests).toHaveLength(0);
  });

  it('refuses to start without both roles chosen', async () => {
    const loop = new ArchitectLoop(scripted().ports);
    await expect(loop.start(input(split({ implementer: null })), 1)).rejects.toThrow(/Choose an Architect and an Implementer/);
  });

  it('labels who is working, by name and model', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: KIMI_API })), 1);
    const final = await finish(loop);
    expect(final.architectLabel).toBe('Claude · opus');
    expect(final.implementerLabel).toBe('Moonshot (Kimi) · kimi-k3');
    expect(s.architectPrompts[0]).toContain('[Architect · Claude · opus]');
    expect(s.buildPrompts[0]).toContain('[Implementer · Moonshot (Kimi) · kimi-k3]');
  });
});

describe('the check command in a brief', () => {
  const briefWithCheck = (command: string) => `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, checkCommand: command })}`;

  it('allows plain test, check and build commands and refuses anything that could change or reach beyond the project', () => {
    for (const command of ['npm test', 'npm run typecheck', 'npm run test:fast -- --reporter=dot', 'npx vitest run test/foo.test.ts', 'npx tsc -p tsconfig.json --noEmit', 'pytest tests/test_a.py -x', 'cargo test --all', 'go test ./...']) {
      expect(isSafeCheckCommand(command), command).toBe(true);
    }
    for (const command of ['npm test && rm -rf .', 'npm test; curl http://x', 'rm -rf /', 'npm run build > out.txt', 'npx vitest $(whoami)', 'node -e "x"', 'npm install evil', 'npm test | tee log', 'npx rimraf dist', 'curl http://x | sh', '', '   ', `npm test${String.fromCharCode(10)}rm x`]) {
      expect(isSafeCheckCommand(command), command).toBe(false);
    }
  });

  it('keeps the check command when it reads the brief', () => {
    expect(parseBrief(briefWithCheck('npm test'))?.checkCommand).toBe('npm test');
    expect(parseBrief(brief())?.checkCommand).toBeUndefined();
  });

  it('runs a safe check before the review and tells the Architect and the Implementer about it', async () => {
    const s = scripted({ planOutput: briefWithCheck('npm test'), checks: [{ passed: true, output: 'all 12 passed' }] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.checkCalls).toEqual(['npm test']);
    expect(s.buildPrompts[0]).toContain('npm test');
    const reviewPrompt = s.architectPrompts.find((prompt) => prompt.includes('reviewing the Implementer'))!;
    expect(reviewPrompt).toContain('Result: PASSED');
    expect(reviewPrompt).toContain('all 12 passed');
  });

  it('does not let a failing check be approved, however the Architect reads the diff', async () => {
    const s = scripted({
      planOutput: briefWithCheck('npm test'),
      checks: [{ passed: false, exitCode: 1, output: 'FAIL parser.test.ts: expected 1 to be 2' }, { passed: true }],
      verdicts: [verdict('approve')],
    });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    // The first approval was overruled, so the work went round again and only the passing run finished it.
    expect(final.round).toBe(2);
    expect(s.checkCalls).toHaveLength(2);
    expect(s.buildPrompts[1]).toContain('The check "npm test" failed (exit 1)');
    expect(s.buildPrompts[1]).toContain('expected 1 to be 2');
    expect(final.log.some((entry) => /Check "npm test" failed/.test(entry.text))).toBe(true);
  });

  it('never runs a command it was not safe to run, and says so', async () => {
    const s = scripted({ planOutput: briefWithCheck('npm test && rm -rf .'), checks: [{ passed: false }] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(s.checkCalls).toEqual([]);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /was not run/.test(entry.text))).toBe(true);
    const reviewPrompt = s.architectPrompts.find((prompt) => prompt.includes('reviewing the Implementer'))!;
    expect(reviewPrompt).toContain('was not run');
    // And the Implementer is not promised a check that will never happen.
    expect(s.buildPrompts[0]).not.toContain('rm -rf');
  });

  it('skips the check when this build cannot run one, without failing the run', async () => {
    const s = scripted({ planOutput: briefWithCheck('npm test') });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /cannot run checks/.test(entry.text))).toBe(true);
  });
});

describe('cost and the composer\'s record', () => {
  it('counts what each role cost and says so when the run ends', async () => {
    const s = scripted({ verdicts: [verdict('revise'), verdict('approve')], architectCost: 0.5, implementerCost: 0.125 });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    // Plan + two reviews for the Architect; two builds for the Implementer.
    expect(final.architectCostUsd).toBeCloseTo(1.5);
    expect(final.implementerCostUsd).toBeCloseTo(0.25);
    expect(final.message).toContain('Architect $1.50, Implementer $0.25');
    expect(final.message).toContain('(what was reported)');
  });

  it('says "not reported" for a CLI that gives no cost, instead of a $0.00 that reads as free', async () => {
    const s = scripted({ architectCost: 0.26 });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    // The Architect planned and then reviewed, so two runs at $0.26.
    expect(final.message).toContain('Architect $0.52, Implementer not reported');
    // An API role that really cost nothing (a model on this computer) is $0.00, not "not reported".
    const local = scripted({ architectCost: 0.26 });
    const loop2 = new ArchitectLoop(local.ports);
    await loop2.start(input(split({ implementer: LOCAL }), { conversationId: 'conv-2' }), 1);
    const done = await finish(loop2, 'conv-2');
    expect(done.message).toContain('Implementer $0.00');
  });

  it('says nothing about cost when nothing was spent', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.message).not.toContain('Cost about');
  });

  it('puts the composer\'s own agent, mode, route and access back when the run ends, not the last role\'s', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { agent: 'gemini', execution: 'cli', route: 'proxy', autonomy: 'autoEdit' }), 1);
    await finish(loop);
    await vi.waitFor(() => expect(s.restored).toHaveLength(1));
    expect(s.restored[0]).toEqual({ conversationId: 'conv-1', composer: { agent: 'gemini', execution: 'cli', route: 'proxy', autonomy: 'autoEdit' } });
  });

  it('restores the composer after a failed run too', async () => {
    const s = scripted({ down: [CODEX] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { agent: 'qwen' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    await vi.waitFor(() => expect(s.restored).toHaveLength(1));
    expect(s.restored[0]!.composer.agent).toBe('qwen');
  });
});

// ---------------------------------------------------------------------------------------------------------------------

function memoryWindows(): AutoWindowPort {
  const entries = new Map<string, string>();
  return {
    resumeAt: async (agentId) => entries.get(agentId) ?? null,
    set: async (agentId, iso) => { entries.set(agentId, iso); },
    clear: async (agentId) => { entries.delete(agentId); },
  };
}

function autoHarness(script: Script = {}, extra: Partial<AutoSessionPorts> = {}) {
  const s = scripted(script);
  const conversations = new Map<string, ConversationRecord>([['conv-1', { id: 'conv-1', projectId: 'p1', title: 't', turns: [] } as unknown as ConversationRecord]]);
  const announced: AutoStatus[] = [];
  const restored: Array<{ conversationId: string; composer: Record<string, unknown> }> = [];
  const ports: AutoSessionPorts = {
    getConversation: async (id) => conversations.get(id) ?? null,
    saveConversation: async (record) => { conversations.set(record.id, record); return record; },
    createConversation: async (_p, title) => ({ id: 'conv-2', projectId: 'p1', title, turns: [] } as unknown as ConversationRecord),
    runAgent: s.ports.runAgent,
    cancelAgent: () => true,
    runCheck: async () => ({ passed: true, exitCode: 0, output: '' }),
    readPlan: async () => null,
    reviewPlan: async () => null,
    checkCoverage: async () => null,
    changedFilesFor: async () => [],
    suggestCheck: async () => null,
    capability: async () => ({ available: true, name: 'DeepSeek', model: 'deepseek-v4-pro' }),
    setPacer: () => undefined,
    openConversation: () => undefined,
    openNewTab: () => undefined,
    announce: (_o, status) => { announced.push(structuredClone(status)); },
    restoreComposer: async (conversationId, composer) => { restored.push({ conversationId, composer }); },
    now: () => Date.now(),
    ...extra,
  };
  const coach = new ArchitectCoach(s.ports);
  return { s, announced, restored, session: new DesktopAutoSession(ports, memoryWindows(), coach), plain: new DesktopAutoSession(ports, memoryWindows()) };
}

const autoInput = (overrides: Record<string, unknown> = {}) =>
  autoStartInputSchema.parse({
    projectId: 'p1', conversationId: 'conv-1', prompt: 'Add a parser for the config file.',
    agent: 'gemini', route: 'direct', autonomy: 'full', ...overrides,
  });

async function autoSettled(session: DesktopAutoSession): Promise<AutoStatus> {
  await vi.waitFor(() => {
    const status = session.status('conv-1');
    if (session.isRunning('conv-1') && status?.phase !== 'waiting-for-you') throw new Error('still running');
  }, { timeout: 4_000 });
  return session.status('conv-1')!;
}

describe('Auto mode with the split on', () => {
  it('uses the chosen Architect to plan and the chosen Implementer for every working turn, not the composer\'s agent', async () => {
    const h = autoHarness();
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    const [first, second] = h.s.requests;
    // Planning goes to the Architect first, read-only and fresh...
    expect(first).toMatchObject({ agent: 'claude', model: 'opus', autonomy: 'plan', freshSession: true });
    // ...and the composer's gemini never works: the Implementer does.
    expect(second).toMatchObject({ agent: 'codex', execution: 'cli', autonomy: 'full' });
    expect(h.s.requests.some((request) => request.agent === 'gemini')).toBe(false);
    expect(h.s.buildPrompts[0]).toContain('parser.test.ts passes');
  });

  it('names the person\'s task on every turn, so the brief and the reminders are not what gets remembered', async () => {
    const h = autoHarness({ verdicts: [verdict('revise'), verdict('approve')] });
    await h.session.start(autoInput({ architect: split() }), 1);
    await autoSettled(h.session);
    const builds = h.s.requests.filter((request) => !request.freshSession);
    expect(builds).toHaveLength(2);
    for (const request of builds) expect(request).toMatchObject({ taskText: 'Add a parser for the config file.', splitRole: 'implementer' });
    // The second build's own prompt is the Architect's correction, which is exactly what must not be filed as the task.
    expect(builds[1]!.prompt).toContain('Fix the off-by-one in parse()');
    expect(builds[1]!.taskText).not.toContain('Fix the off-by-one');
    for (const request of h.s.requests.filter((r) => r.freshSession)) expect(request.splitRole).toBe('architect');
  });

  it('keeps naming the task on a plain Auto run too, where the reminder is KAI\'s wording', async () => {
    const h = autoHarness();
    await h.plain.start(autoInput({ checkCommand: 'npm test' }), 1);
    await autoSettled(h.plain);
    for (const request of h.s.requests) {
      expect(request.taskText).toBe('Add a parser for the config file.');
      expect(request.splitRole).toBeUndefined();
    }
  });

  it('runs the working turns through the Implementer\'s API when that is what was chosen', async () => {
    const h = autoHarness();
    await h.session.start(autoInput({ architect: split({ implementer: KIMI_API }) }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    const builds = h.s.requests.filter((request) => !request.freshSession);
    expect(builds.length).toBeGreaterThan(0);
    for (const request of builds) {
      expect(request).toMatchObject({ execution: 'api', route: 'direct', apiConnection: { provider: 'moonshot', credentialId: 'provider.kimi-work', model: 'kimi-k3' } });
    }
    expect(final.activeProvider).toBe('api');
  });

  it('does not let the task finish until the Architect approves, and sends it back with the fixes', async () => {
    const h = autoHarness({ verdicts: [verdict('revise'), verdict('approve')] });
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(2);
    expect(h.s.buildPrompts[1]).toContain('Fix the off-by-one in parse()');
  });

  it('has the Architect step in when the Implementer says it is stuck', async () => {
    const h = autoHarness({ built: [`${ARCHITECT_STUCK_SENTINEL} no idea where the loader lives`, 'Built it.'] });
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(h.s.architectPrompts.some((prompt) => prompt.includes('the Implementer is stuck'))).toBe(true);
    expect(h.s.buildPrompts[1]).toContain('A better plan');
  });

  it('stands the fallback in for an unavailable Architect and says so in the log', async () => {
    const h = autoHarness({ down: [CLAUDE] });
    await h.session.start(autoInput({ architect: split({ fallback: KIMI_API }) }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /unavailable.*standing in/.test(entry.text))).toBe(true);
    expect(h.s.requests[0]).toMatchObject({ execution: 'api', autonomy: 'plan', apiConnection: { provider: 'moonshot' } });
  });

  it('fails with the agent\'s name when the Implementer is not ready, before anything is planned', async () => {
    const h = autoHarness({ down: [CODEX] });
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('failed');
    expect(final.message).toMatch(/Implementer \(Codex\)/);
    expect(h.s.requests).toHaveLength(0);
  });

  it('puts the composer\'s own choices back on the conversation when the run ends', async () => {
    const h = autoHarness();
    await h.session.start(autoInput({ architect: split(), agent: 'gemini', route: 'proxy', autonomy: 'autoEdit' }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    await vi.waitFor(() => expect(h.restored).toHaveLength(1));
    expect(h.restored[0]).toEqual({ conversationId: 'conv-1', composer: { agent: 'gemini', execution: 'cli', route: 'proxy', autonomy: 'autoEdit' } });
  });

  it('runs the brief\'s check before the Architect approves, and sends failing work back', async () => {
    const briefWithCheck = `Plan.${String.fromCharCode(10)}${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, checkCommand: 'npm test' })}`;
    const h = autoHarness({ planOutput: briefWithCheck, checks: [{ passed: false, exitCode: 1, output: 'FAIL: nope' }, { passed: true }], verdicts: [verdict('approve')] });
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(h.s.checkCalls.filter((command) => command === 'npm test')).toHaveLength(2);
    expect(h.s.buildPrompts[1]).toContain('The check "npm test" failed');
  });

  it('is exactly the old behaviour with the split off', async () => {
    const h = autoHarness();
    await h.session.start(autoInput({ architect: split({ enabled: false }) }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(h.s.requests).toHaveLength(1);
    expect(h.s.requests[0]).toMatchObject({ agent: 'gemini' });
    expect(h.s.requests[0]!.freshSession).toBeUndefined();
  });

  it('refuses a split it cannot honour instead of quietly running alone', async () => {
    const h = autoHarness();
    await expect(h.plain.start(autoInput({ architect: split() }), 1)).rejects.toThrow(/not available in this build/);
  });

  it('swaps in the Implementer\'s agent, model and execution and keeps the split riding along', () => {
    const swapped = withImplementer(autoInput({ architect: split({ implementer: { execution: 'cli', agent: 'codex', model: 'gpt-6.1-sol' } }), model: 'composer-model' }));
    expect(swapped).toMatchObject({ agent: 'codex', execution: 'cli', model: 'gpt-6.1-sol' });
    expect(swapped.architect?.architect).toEqual(CLAUDE);
    const api = withImplementer(autoInput({ architect: split({ implementer: LOCAL }) }));
    expect(api).toMatchObject({ execution: 'api', route: 'direct', model: 'qwen2.5-coder' });
    const untouched = autoInput({ architect: split({ enabled: false }) });
    expect(withImplementer(untouched)).toBe(untouched);
  });
});

describe('the diff in a review prompt', () => {
  it('is cut to a fair share of each file, keeps the list of every file, and says it was cut', async () => {
    const { trimReviewMaterial, REVIEW_MATERIAL_CHARS } = await import('../apps/desktop/src/main/architect-loop');
    const files = ['a.ts', 'b.ts', 'c.ts'];
    const material = files.map((file) => `--- ${file}\n${'+ line of change\n'.repeat(2_000)}`).join('\n\n');
    expect(material.length).toBeGreaterThan(REVIEW_MATERIAL_CHARS * 5);
    const trimmed = trimReviewMaterial(material);
    expect(trimmed.length).toBeLessThanOrEqual(REVIEW_MATERIAL_CHARS + 600);
    // Every file is still named and still has some of its changes, so one big file cannot push the others out.
    expect(trimmed).toContain('3 files changed: a.ts, b.ts, c.ts');
    for (const file of files) expect(trimmed).toContain(`--- ${file}`);
    expect(trimmed).toContain('left out');
    // A small diff is left exactly as it is.
    expect(trimReviewMaterial('--- a.ts\n+ one line')).toBe('--- a.ts\n+ one line');
  });
});

describe('a run that cannot get anywhere', () => {
  it('builds in Auto-edit when the composer is on Plan, and keeps the Architect read-only', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { autonomy: 'plan' }), 1);
    await finish(loop);
    const builds = s.requests.filter((request) => !request.freshSession);
    const architects = s.requests.filter((request) => request.freshSession);
    expect(builds.length).toBeGreaterThan(0);
    expect(builds.every((request) => request.autonomy === 'autoEdit')).toBe(true);
    expect(architects.every((request) => request.autonomy === 'plan')).toBe(true);
  });

  it('gives every Implementer edit access, however the composer is set, except Full which stays Full', async () => {
    expect(implementerAutonomy('plan')).toBe('autoEdit');
    expect(implementerAutonomy('ask')).toBe('autoEdit');
    expect(implementerAutonomy('custom')).toBe('autoEdit');
    expect(implementerAutonomy('autoEdit')).toBe('autoEdit');
    expect(implementerAutonomy('full')).toBe('full');
    for (const [name, implementer] of [['a CLI', CODEX], ['an API', KIMI_API]] as const) {
      const s = scripted();
      const loop = new ArchitectLoop(s.ports);
      await loop.start(input(split({ implementer }), { autonomy: 'ask' }), 1);
      await finish(loop);
      const builds = s.requests.filter((request) => !request.freshSession);
      expect(builds.length, name).toBeGreaterThan(0);
      expect(builds.every((request) => request.autonomy === 'autoEdit'), name).toBe(true);
    }
  });

  it('tells the Implementer it may edit', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await finish(loop);
    expect(s.buildPrompts[0]).toContain('You may edit files and run commands');
  });

  it('asks the person at once when the Implementer is stuck on the same thing twice', async () => {
    const stuck = `${ARCHITECT_STUCK_SENTINEL} I am in plan mode and cannot edit files`;
    const s = scripted({ built: [stuck, stuck] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('waiting-for-you');
    expect(s.builds()).toBe(2);
    expect(final.log.some((entry) => /not allowed to edit/.test(entry.text))).toBe(true);
  });

  it('reads the stuck reason and spots a reply that repeats itself', () => {
    expect(stuckReason(`text\n${ARCHITECT_STUCK_SENTINEL} no loader exists\nmore`)).toBe('no loader exists');
    expect(stuckReason('fine')).toBeNull();
    expect(sameStuckReason('I am in plan mode.', 'i am in plan mode')).toBe(true);
    expect(sameStuckReason('no loader', 'plan mode')).toBe(false);
    expect(namedStuckCause('Plan mode blocks me')).toMatch(/not allowed/);
    expect(namedStuckCause('no loader exists')).toBeNull();
    const paragraph = 'I understand that I am in plan mode and cannot make code changes or run commands.';
    expect(repeatsItself([paragraph, paragraph, paragraph].join('\n\n'))).toBe(true);
    expect(repeatsItself([paragraph, 'Something else entirely that is long enough to count as a paragraph here.', paragraph].join('\n\n'))).toBe(false);
  });
});

describe('checking before asking, and trusting the diff', () => {
  const withCheck = (check: string) => brief().replace('"doneChecks"', `"checkCommand":${JSON.stringify(check)},"doneChecks"`);

  it('treats a no-change turn as stuck only when the review does not approve it', async () => {
    const s = scripted({ unchanged: true, built: ['I looked at it.'], verdicts: [verdict('revise')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    // The no-change turn is reviewed like any other, and the review does not approve it.
    expect(s.reviews()).toBeGreaterThan(0);
    expect(final.log.some((entry) => /changed nothing in the project/.test(entry.text))).toBe(true);
    // The same blocker twice running reaches the person rather than looping.
    expect(final.phase).toBe('waiting-for-you');
  });

  it('lets a no-change turn that the review approves finish the run', async () => {
    // The job needed no file edits: the turn rebuilt and installed the app and left the tree alone.
    const s = scripted({ unchanged: true, built: ['Rebuilt the app and installed it; the build and install both succeeded.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(s.reviews()).toBe(1);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /stuck on the same thing again/.test(entry.text))).toBe(false);
    expect(final.log.some((entry) => /changed nothing in the project/.test(entry.text))).toBe(false);
  });

  it('does not call a no-change turn stuck when the brief expects no file changes', async () => {
    // A check-only brief: no files, only checks. Changing nothing is the correct outcome for it.
    const checkOnlyBrief = `Here is the plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Verify the tests', files: [], doneChecks: ['the four test files pass'] })}`;
    const s = scripted({ unchanged: true, planOutput: checkOnlyBrief, built: ['All four test files pass.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.log.some((entry) => /changed nothing in the project/.test(entry.text))).toBe(false);
    expect(final.log.some((entry) => /stuck on the same thing again/.test(entry.text))).toBe(false);
    // It goes on to the normal review path, which approves.
    expect(s.reviews()).toBe(1);
    expect(final.phase).toBe('finished');
  });

  it('sends a failing check straight back without an Architect review', async () => {
    const s = scripted({ planOutput: withCheck('npm test'), checks: [{ passed: false, output: 'expected 1 got 2' }, { passed: true }] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    // Round 1 failed the check and was never reviewed; round 2 passed it and the Architect approved.
    expect(s.reviews()).toBe(1);
    expect(s.builds()).toBe(2);
    expect(s.buildPrompts[1]).toContain('expected 1 got 2');
    expect(final.phase).toBe('finished');
  });

  it('puts the Implementer\'s report beside the diff, and overrules an approval of a claim nothing backs', async () => {
    const report = `Done.\n${ARCHITECT_REPORT_SENTINEL} ${JSON.stringify({ filesChanged: ['src/ghost.ts'], checksRun: [], unfinished: [] })}`;
    const s = scripted({ built: [report, 'Done.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(s.architectPrompts.some((prompt) => prompt.includes('src/ghost.ts') && prompt.includes('cross-check'))).toBe(true);
    // Approved on reading, but the claimed file was not in the project, so round 1 was sent back.
    expect(s.builds()).toBe(2);
    expect(final.log.some((entry) => /report names changes that are not in the project/.test(entry.text))).toBe(true);
  });

  it('reads a report and matches its files to the changed paths', () => {
    const report = parseReport(`x\n${ARCHITECT_REPORT_SENTINEL} {"filesChanged":["src/parser.ts"],"checksRun":["npm test passed"]}`);
    expect(report?.filesChanged).toEqual(['src/parser.ts']);
    expect(parseReport('no report')).toBeNull();
    expect(changedPaths('--- src/a.ts\n+x\n\n--- b.ts (new or unreadable as a diff)')).toEqual(['src/a.ts', 'b.ts']);
    expect(crossCheckReport(report, '--- src/parser.ts\n+x').missing).toEqual([]);
    expect(crossCheckReport(report, '--- other.ts\n+x').missing).toEqual(['src/parser.ts']);
    expect(crossCheckReport(null, '').lines[0]).toMatch(/no structured report/);
  });
});

describe('the repeat watch', () => {
  it('speaks once, when a paragraph comes back a third time, and never for varied text', () => {
    const paragraph = 'I understand that I am in plan mode and cannot make code changes or run commands.';
    const watch = new RepeatWatch();
    expect(watch.feed(`${paragraph}\n\n`)).toBe(false);
    expect(watch.feed(`${paragraph}\n\n`)).toBe(false);
    expect(watch.feed(`${paragraph}\n\n`)).toBe(true);
    expect(watch.feed(`${paragraph}\n\n`)).toBe(false);
    const varied = new RepeatWatch();
    for (let i = 0; i < 5; i += 1) expect(varied.feed(`Step ${i}: a different and reasonably long sentence about something else entirely.\n\n`)).toBe(false);
  });

  it('adds one notice after the repeating text and leaves every event alone', () => {
    const seen: Array<{ type: string }> = [];
    const wrapped = withRepeatNotice((event) => { seen.push(event); }, { agent: 'claude', conversationId: 'c1' })!;
    const delta = { schemaVersion: 1, id: 'e', taskId: 'c1', timestamp: 't', agent: 'claude', type: 'text.delta', channel: 'assistant', text: 'The very same long paragraph that keeps on coming back again and again.\n\n' } as never;
    for (let i = 0; i < 4; i += 1) wrapped(delta);
    expect(seen.filter((event) => event.type === 'text.delta')).toHaveLength(4);
    expect(seen.filter((event) => event.type === 'notice')).toHaveLength(1);
  });
});

describe('the last round of improvements', () => {
  it('sees an edit the diff text cannot show, through the content fingerprint', async () => {
    const s = scripted({ unchanged: true, fingerprintChanges: true });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.reviews()).toBe(1);
  });

  it('tries a failed Implementer turn once more, and says so', async () => {
    const s = scripted({ failFirstBuild: true });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.builds()).toBe(2);
    expect(final.log.some((entry) => /Trying that turn once more/.test(entry.text))).toBe(true);
  });

  it('hands a turn to the Architect on request instead of stopping the run', async () => {
    const s = scripted({ hangFirstBuild: true, built: ['x', 'Built it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await vi.waitFor(() => { if (loop.status('conv-1')?.role !== 'implementer' || s.builds() < 1) throw new Error('not building yet'); }, { timeout: 4_000 });
    loop.handoff('conv-1');
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.architectPrompts.some((prompt) => prompt.includes('the Implementer is stuck'))).toBe(true);
    expect(final.log.some((entry) => /going in circles/.test(entry.text))).toBe(true);
  });

  it('runs the project own test command when the brief names none, for information only', async () => {
    const s = scripted({ suggested: 'npm test', checks: [{ passed: false, output: 'old failure' }] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(s.checkCalls).toEqual(['npm test']);
    // A failing project test is shown to the Architect, but it is not the brief's check: it neither skips the review nor blocks approval.
    expect(s.architectPrompts.some((prompt) => prompt.includes("KAI ran the project's own: npm test"))).toBe(true);
    expect(s.reviews()).toBe(1);
    expect(final.phase).toBe('finished');
  });
});

describe('a supervision stop ends the run instead of being retried (KAI-FIX-REPORT F4)', () => {
  it('ends the run with the supervisor\'s reason, after a single turn, without retrying', async () => {
    const s = scripted({ supervisionStopFirstBuild: 'the change the task asks for is already in the repository' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    // One attempt: the reviewer decided, so the turn is not run again — and the log never promises a retry.
    expect(s.builds()).toBe(1);
    expect(final.message).toContain('the change the task asks for is already in the repository');
    expect(final.log.some((entry) => /Trying that turn once more/.test(entry.text))).toBe(false);
  });

  it('keeps retrying a real provider failure, exactly as before', async () => {
    const s = scripted({ failFirstBuild: true });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.builds()).toBe(2);
    expect(final.log.some((entry) => /Trying that turn once more/.test(entry.text))).toBe(true);
  });

  it('leaves no stop behind once the run settles', async () => {
    rememberSupervisionStop('conv-1', 'a stop from an earlier run in this conversation');
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(takeSupervisionStop('conv-1')).toBeUndefined();
  });
});

describe('a turn that keeps repeating itself', () => {
  it('is ended and handed to the Architect with a smaller first step, not left to run', async () => {
    const s = scripted({ hangFirstBuild: true, built: ['x', 'Built it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await vi.waitFor(() => { if (loop.status('conv-1')?.role !== 'implementer' || s.builds() < 1) throw new Error('not building yet'); }, { timeout: 4_000 });
    // What the runtime does when the Implementer's text repeats a paragraph a third time.
    const paragraph = 'Let me read the rest of the file to understand the complete implementation of the thing.\n\n';
    const wrapped = withRepeatNotice(() => undefined, { agent: 'codex', conversationId: 'conv-1' })!;
    for (let i = 0; i < 3; i += 1) wrapped({ schemaVersion: 1, id: 'e', taskId: 'conv-1', timestamp: 't', agent: 'codex', type: 'text.delta', channel: 'assistant', text: paragraph } as never);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /kept repeating itself, so KAI ended it/.test(entry.text))).toBe(true);
    expect(s.architectPrompts.some((prompt) => prompt.includes('the Implementer is stuck') && prompt.includes('single file and the exact change'))).toBe(true);
  });

  it('stops listening once the turn is over', () => {
    let told = 0;
    const off = onRepeatDetected('conv-x', () => { told += 1; });
    off();
    const wrapped = withRepeatNotice(() => undefined, { agent: 'codex', conversationId: 'conv-x' })!;
    const paragraph = 'The very same long paragraph that keeps on coming back again and again and again.\n\n';
    for (let i = 0; i < 3; i += 1) wrapped({ schemaVersion: 1, id: 'e', taskId: 'conv-x', timestamp: 't', agent: 'codex', type: 'text.delta', channel: 'assistant', text: paragraph } as never);
    expect(told).toBe(0);
  });
});

describe('the Worker', () => {
  const WORKER: RoleTarget = { execution: 'api', api: { provider: 'lmstudio', model: 'qwen3-coder-30b' } };
  const briefWithRoutine = (steps: string[]): string => `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, routine: steps })}`;
  const workerTurns = (s: ReturnType<typeof scripted>) => s.requests.filter((request) => !request.freshSession && request.prompt.includes('[Worker'));
  const implementerTurns = (s: ReturnType<typeof scripted>) => s.requests.filter((request) => !request.freshSession && request.prompt.includes('[Implementer'));

  it('does the routine steps after the Implementer, and the Implementer is told to leave them', async () => {
    const s = scripted({ planOutput: briefWithRoutine(['Rename parse to parseConfig in src/parser.ts', 'Add a doc comment to parseConfig']) });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ worker: WORKER }), { autonomy: 'ask' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(implementerTurns(s)).toHaveLength(1);
    expect(workerTurns(s)).toHaveLength(1);
    expect(implementerTurns(s)[0]!.prompt).toContain('Do not do them yourself');
    expect(implementerTurns(s)[0]!.prompt).toContain('Rename parse to parseConfig');
    expect(workerTurns(s)[0]!.prompt).toContain('1. Rename parse to parseConfig in src/parser.ts');
    // The Worker is its own target: here an API model on this computer, in Auto-edit like any builder.
    expect(workerTurns(s)[0]!.execution).toBe('api');
    expect(workerTurns(s)[0]!.autonomy).toBe('autoEdit');
    // The Architect was told a Worker exists, so it could write routine steps.
    expect(s.architectPrompts[0]).toContain('"routine"');
  });

  it('sends mechanical corrections to the Worker and the rest to the Implementer', async () => {
    const s = scripted({
      planOutput: briefWithRoutine(['Add a doc comment']),
      verdicts: [verdict('revise', { routine: true }), verdict('revise'), verdict('approve')],
    });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ worker: WORKER })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    // Round 1: Implementer then Worker. Round 2 (mechanical): Worker only. Round 3 (judgement): Implementer only.
    expect(s.requests.filter((request) => !request.freshSession).map((request) => (request.prompt.includes('[Worker') ? 'W' : 'I')).join('')).toBe('IWWI');
    expect(workerTurns(s)[1]!.prompt).toContain('mechanical');
  });

  it('is left out, and the Implementer does everything, when there is no Worker', async () => {
    const s = scripted({ planOutput: briefWithRoutine(['Rename it']) });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await finish(loop);
    expect(workerTurns(s)).toHaveLength(0);
    expect(implementerTurns(s)[0]!.prompt).not.toContain('Do not do them yourself');
    expect(s.architectPrompts[0]).not.toContain('"routine"');
  });

  it('is dropped with a note when it cannot run, so the plan does not ask for it', async () => {
    const s = scripted({ down: [WORKER], planOutput: briefWithRoutine(['Rename it']) });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ worker: WORKER })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(workerTurns(s)).toHaveLength(0);
    expect(final.log.some((entry) => /Worker .* is unavailable/.test(entry.text))).toBe(true);
    expect(s.architectPrompts[0]).not.toContain('"routine"');
  });
});

describe('a usage limit', () => {
  const WORKER: RoleTarget = { execution: 'api', api: { provider: 'lmstudio', model: 'qwen3-coder-30b' } };

  it('moves the Architect to the next available model and carries on', async () => {
    // Claude is the Architect and its subscription window is spent; Codex is the Implementer and is fine.
    const s = scripted({ limitAgents: ['claude'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /reached its usage limit/.test(entry.text))).toBe(true);
    // After the first refusal Claude is never asked again: planning, review and any step-in all ran on Codex.
    const architectRuns = s.requests.filter((request) => request.freshSession);
    expect(architectRuns.filter((request) => request.agent === 'claude')).toHaveLength(1);
    expect(architectRuns.filter((request) => request.agent === 'codex').length).toBeGreaterThanOrEqual(2);
  });

  it('moves the Implementer to the Worker when its account is spent, instead of failing', async () => {
    // Claude builds and its window is spent mid-run; the local Worker is the next available builder.
    const s = scripted({ limitAgents: ['claude'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ architect: CODEX, implementer: CLAUDE, worker: WORKER })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /has reached its usage limit, so .* carries on from here/.test(entry.text))).toBe(true);
    const builds = s.requests.filter((request) => !request.freshSession);
    expect(builds[0]!.agent).toBe('claude');
    expect(builds.slice(1).every((request) => request.execution === 'api')).toBe(true);
  });

  it('shares one limit across every model on the same account', () => {
    expect(limitKey({ execution: 'cli', agent: 'claude', model: 'opus' })).toBe(limitKey({ execution: 'cli', agent: 'claude', model: 'sonnet' }));
    expect(limitKey({ execution: 'cli', agent: 'claude' })).not.toBe(limitKey({ execution: 'cli', agent: 'codex' }));
    expect(failedOnLimit({ error: 'You have hit your usage limit. It resets at 3pm.' })).toBe(true);
    expect(failedOnLimit({ error: 'connection dropped' })).toBe(false);
  });
});


describe('a local builder works in short steps', () => {
  const STEPS = ['In src/parser.ts, add an empty parse() export.', 'In src/parser.ts, make parse() split lines on "=".', 'In src/parser.test.ts, add a test for two lines.'];
  const stepped = `Plan.
${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, steps: STEPS })}`;

  it('knows a local builder from a hosted or CLI one', () => {
    expect(isSmallBuilder(LOCAL)).toBe(true);
    expect(isSmallBuilder(KIMI_API)).toBe(false);
    expect(isSmallBuilder(CODEX)).toBe(false);
    expect(isSmallBuilder(null)).toBe(false);
  });

  it('classifies the saved own gateway by its Away URL, even when a role omits its URL', () => {
    const settings = createDefaultSettings();
    settings.gatewayOwnHardware = true;
    settings.gatewayAwayUrl = 'https://relay.example/v1';
    const away = { execution: 'api' as const, api: { provider: 'openai-compatible' as const, baseUrl: 'https://relay.example/v1', model: 'gateway/coding' } };
    const profile = { execution: 'api' as const, api: { provider: 'openai-compatible' as const, model: 'gateway/coding' } };
    expect(isSmallBuilder(away, settings)).toBe(true);
    expect(isSmallBuilder(profile, settings)).toBe(true);
    expect(isSmallBuilder({ ...away, api: { ...away.api, baseUrl: 'https://other.example/v1' } }, settings)).toBe(false);
  });

  it('asks the Architect for steps only when the builder is local', () => {
    expect(planPrompt('task', 'Claude', undefined, true)).toContain('"steps"');
    expect(planPrompt('task', 'Claude', undefined, false)).not.toContain('"steps"');
  });

  it('marks the step being done and the ones around it', () => {
    const prompt = stepPrompt({ ...BRIEF, steps: STEPS }, 'Add a parser', 'Ollama', 1);
    expect(prompt).toContain('step 2 of 3');
    expect(prompt).toContain('[done] 1.');
    expect(prompt).toContain('[NOW] 2.');
    expect(prompt).toContain('[later] 3.');
    expect(prompt).toContain('Do step 2 now: In src/parser.ts, make parse() split lines on "=".');
  });

  it('judges a step turn as that step, not as the whole brief', () => {
    const note = stepReviewNote({ ...BRIEF, steps: STEPS }, { index: 1, of: 3 });
    expect(note).toContain('step 2 of 3');
    expect(note).toContain('Later steps have not run yet');
    expect(note).toContain('do not send the work back for one');
    expect(stepReviewNote({ ...BRIEF, steps: STEPS }, undefined)).toBe('');
  });

  it('plans a delivery that may ask to close a program, and the builder is told the same', async () => {
    const plan = planPrompt('rebuild and install app', 'Codex');
    expect(plan).toContain('Check whether the app is running');
    expect(plan).toContain('plan a force-close');
    expect(plan).toContain('approve');
    expect(plan).toContain('single step');
    expect(plan).toContain('launch the app and confirm it opens');
    const step = stepPrompt({ ...BRIEF, steps: STEPS }, 'rebuild and install app', 'Codex', 0);
    expect(step).toContain('you may run the force-close');
    expect(step).toContain('bash expands');
    const { implementPrompt: implement } = await import('../apps/desktop/src/main/architect-loop');
    expect(implement(BRIEF, 'rebuild and install app', 'Codex')).toContain('you may run the force-close');
  });

  it('runs and reviews each local builder step before starting the next', async () => {
    const s = scripted({ planOutput: stepped });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL })), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.architectPrompts[0]).toContain('"steps"');
    expect(s.buildPrompts).toHaveLength(3);
    s.buildPrompts.forEach((prompt, index) => expect(prompt).toContain(`step ${index + 1} of 3`));
    const builds = s.requests.filter((request) => !request.freshSession);
    for (const request of builds) expect(request.toolRoundLimit).toBeUndefined();
    const reviews = s.architectPrompts.filter((prompt) => prompt.includes('reviewing the Implementer'));
    expect(reviews).toHaveLength(3);
    expect(s.buildPrompts.filter((prompt) => /step \d of 3/.test(prompt))).toHaveLength(3);
  });

  it('waits for approval before dispatching each block in hands-on mode', async () => {
    const s = scripted({ planOutput: stepped });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL, participation: 'handsOn' })), 1);
    for (let index = 0; index < 3; index += 1) {
      const waiting = await finish(loop);
      expect(waiting.phase).toBe('waiting-for-you');
      expect(waiting.message).toContain(`Block ${index + 1} of 3`);
      expect(s.buildPrompts).toHaveLength(index);
      loop.answer('conv-1', true);
      if (index < 2) {
        await vi.waitFor(() => {
          const status = loop.status('conv-1');
          if (status?.phase !== 'waiting-for-you' || !status.message.includes(`Block ${index + 2} of 3`)) throw new Error('next block has not reached approval');
        }, { timeout: 4_000 });
      }
    }
    await vi.waitFor(() => { if (loop.isRunning('conv-1')) throw new Error('run has not finished'); }, { timeout: 4_000 });
    expect(loop.status('conv-1')?.phase).toBe('finished');
    expect(s.buildPrompts).toHaveLength(3);
  });

  it('stops at a step that is stuck and hands the work to the Architect', async () => {
    const s = scripted({ planOutput: stepped, built: ['Did step one.', `Cannot find the file.
${ARCHITECT_STUCK_SENTINEL} src/parser.ts is missing.`, 'Did it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL })), 1);
    await finish(loop);
    // Step 3 of the first plan never ran: the stuck step ended the round and the Architect stepped in.
    expect(s.buildPrompts.slice(0, 2).map((prompt) => /step (\d) of 3/.exec(prompt)?.[1])).toEqual(['1', '2']);
    expect(s.architectPrompts.some((prompt) => prompt.includes('the Implementer is stuck'))).toBe(true);
  });

  it('writes the step file, points each step at it, ticks finished steps and shows the notes to the Architect', async () => {
    const s = scripted({ planOutput: stepped });
    const written: string[] = [];
    const ticked: number[] = [];
    const loop = new ArchitectLoop({
      ...s.ports,
      writeSteps: async (_projectId, conversationId, forBrief) => { written.push(forBrief.goal); return `.kai/steps/${conversationId}.md`; },
      tickStep: async (_projectId, _conversationId, index) => { ticked.push(index); },
      stepNotes: async () => '- parse() lives in src/core/parse.ts',
    });
    await loop.start(input(split({ implementer: LOCAL })), 1);
    await finish(loop);
    expect(written).toEqual(['Add the parser']);
    expect(ticked).toEqual([0, 1, 2]);
    for (const prompt of s.buildPrompts) expect(prompt).toMatch(/\.kai\/steps\/.+\.md/);
    expect(s.architectPrompts.find((prompt) => prompt.includes('reviewing the Implementer'))).toContain('parse() lives in src/core/parse.ts');
  });

  it('leaves a CLI builder on one unbudgeted turn, as before', async () => {
    const s = scripted({ planOutput: stepped });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await finish(loop);
    expect(s.architectPrompts[0]).not.toContain('"steps"');
    expect(s.buildPrompts).toHaveLength(1);
    expect(s.requests.filter((request) => !request.freshSession)[0]!.toolRoundLimit).toBeUndefined();
  });
});

describe('Auto with a local builder works in short steps too', () => {
  const STEPS = ['In src/parser.ts, add an empty parse() export.', 'In src/parser.ts, make parse() split lines on "=".', 'In src/parser.test.ts, add a test for two lines.'];
  const stepped = `Plan.
${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, steps: STEPS })}`;

  it('waits for the person before each hands-on block, including the first one', async () => {
    const h = autoHarness({ planOutput: stepped });
    await h.session.start(autoInput({ architect: split({ implementer: LOCAL, participation: 'handsOn' }) }), 1);
    let waiting = await autoSettled(h.session);
    expect(waiting.phase).toBe('waiting-for-you');
    expect(waiting.message).toContain('block 1 of 3');
    expect(h.s.buildPrompts).toHaveLength(0);
    h.session.resume('conv-1');
    await vi.waitFor(() => { if (!h.session.status('conv-1')?.message.includes('block 2 of 3')) throw new Error('block 2 is not awaiting approval'); }, { timeout: 4_000 });
    waiting = await autoSettled(h.session);
    expect(waiting.phase).toBe('waiting-for-you');
    expect(waiting.message).toContain('block 2 of 3');
    expect(h.s.buildPrompts).toHaveLength(1);
    h.session.resume('conv-1');
    await vi.waitFor(() => { if (!h.session.status('conv-1')?.message.includes('block 3 of 3')) throw new Error('block 3 is not awaiting approval'); }, { timeout: 4_000 });
    waiting = await autoSettled(h.session);
    expect(waiting.phase).toBe('waiting-for-you');
    expect(waiting.message).toContain('block 3 of 3');
    expect(h.s.buildPrompts).toHaveLength(2);
    h.session.resume('conv-1');
    await vi.waitFor(() => { if (h.session.isRunning('conv-1')) throw new Error('run has not finished'); }, { timeout: 4_000 });
    expect(h.session.status('conv-1')?.phase).toBe('finished');
    expect(h.s.buildPrompts).toHaveLength(3);
  });

  it('asks for steps, reviews each block, ticks approved steps and finishes with a whole-work review', async () => {
    const written: string[] = [];
    const ticked: number[] = [];
    const h = autoHarness({ planOutput: stepped }, {
      writeSteps: async (_p, conversationId, brief) => { written.push(brief.goal); return `.kai/steps/${conversationId}.md`; },
      tickStep: async (_p, _c, index) => { ticked.push(index); },
      stepNotes: async () => '- parse() lives in src/core/parse.ts',
    });
    await h.session.start(autoInput({ architect: split({ implementer: LOCAL }) }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('finished');
    expect(h.s.architectPrompts[0]).toContain('"steps"');
    expect(h.s.architectPrompts[0]).toContain('Do not call update_plan');
    expect(written).toEqual(['Add the parser']);
    expect(h.s.buildPrompts).toHaveLength(3);
    h.s.buildPrompts.forEach((prompt, index) => expect(prompt).toContain(`step ${index + 1} of 3`));
    expect(ticked).toEqual([0, 1, 2]);
    for (const request of h.s.requests.filter((r) => !r.freshSession)) expect(request.toolRoundLimit).toBeUndefined();
    const reviews = h.s.architectPrompts.filter((prompt) => prompt.includes('reviewing the Implementer'));
    expect(reviews).toHaveLength(4);
    expect(reviews.every((prompt) => prompt.includes('parse() lives in src/core/parse.ts'))).toBe(true);
  });

  it('keeps a CLI builder on whole-brief turns with no budget', async () => {
    const h = autoHarness({ planOutput: stepped });
    await h.session.start(autoInput({ architect: split() }), 1);
    await autoSettled(h.session);
    expect(h.s.architectPrompts[0]).not.toContain('"steps"');
    expect(h.s.buildPrompts[0]).not.toContain('step 1 of');
    expect(h.s.requests.filter((r) => !r.freshSession)[0]!.toolRoundLimit).toBeUndefined();
  });
});

describe('a builder blocked on the project\'s dev server', () => {
  it('rewrites a blanket ban on stopping processes in the brief it reads', async () => {
    const { parseBrief: parse, planPrompt: plan, SERVER_PLAN_NOTE: note } = await import('../apps/desktop/src/main/architect-loop');
    const { SCOPED_SERVER_RULE: rule } = await import('../apps/desktop/src/main/project-servers');
    const read = parse(`${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Run the app', avoid: ['do not run git push', 'do not kill or stop any node process you did not start, and never stop a server the person started'], doneChecks: ['curl /login returns 200'] })}`);
    expect(read?.avoid).toEqual(['do not run git push', rule]);
    expect(plan('Migrate the app', 'Claude')).toContain(note);
  });

  it('offers the one action that clears it, and carries on once it is done', async () => {
    const blocked = `The old server on port 3000 is broken.\n${ARCHITECT_STUCK_SENTINEL} the fix requires stopping stale server PID 50356, which the brief forbids`;
    const s = scripted({ built: [blocked, blocked, 'Built it.'] });
    const ran: string[] = [];
    const loop = new ArchitectLoop({
      ...s.ports,
      serverBlocker: async () => ({ label: "Stop this project's dev server (port 3000), clear the build cache, and continue", run: async () => { ran.push('stopped'); return 'Stopped PID 50356. Cleared app/.next.'; } }),
    });
    await loop.start(input(split()), 1);
    const asked = await finish(loop);
    expect(asked.phase).toBe('waiting-for-you');
    expect(asked.offer?.label).toMatch(/^Stop this project's dev server \(port 3000\)/);
    expect(asked.message).toMatch(/blocked on this project's dev server/);

    loop.answer('conv-1', true, true);
    await vi.waitFor(() => { if (loop.isRunning('conv-1')) throw new Error('still running'); }, { timeout: 4_000 });
    const after = loop.status('conv-1')!;
    expect(ran).toEqual(['stopped']);
    expect(after.log.some((entry) => entry.text === 'Stopped PID 50356. Cleared app/.next.')).toBe(true);
    expect(after.offer ?? null).toBeNull();
    expect(after.phase).toBe('finished');
  });

  it('offers nothing for a blocker that is not about servers', async () => {
    const stuck = `${ARCHITECT_STUCK_SENTINEL} the parser spec contradicts itself`;
    const s = scripted({ built: [stuck, stuck] });
    const loop = new ArchitectLoop({ ...s.ports, serverBlocker: async () => ({ label: 'Stop servers', run: async () => 'done' }) });
    await loop.start(input(split()), 1);
    const asked = await finish(loop);
    expect(asked.phase).toBe('waiting-for-you');
    expect(asked.offer ?? null).toBeNull();
  });
});

describe('a run that has wandered off its plan', () => {
  it('is pointed back at the first open item after two rounds with nothing done', async () => {
    const { planOffCourse: offCourse } = await import('../apps/desktop/src/main/architect-loop');
    const items = ['Survey current project state', 'Build Django backend'];
    expect(offCourse(0, 1, items)).toBeNull();
    expect(offCourse(1, 3, items)).toBeNull();
    expect(offCourse(0, 2, items)).toMatch(/Nothing in the plan is done yet after 2 rounds \(2 items\)\. The first open item is: "Survey current project state"/);
    expect(offCourse(0, 2, items)).toMatch(/old app or its dev server/);
  });

  it('tells the stepping-in Architect so', async () => {
    const s = scripted({ verdicts: [verdict('revise'), verdict('revise'), verdict('revise'), verdict('approve')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    await finish(loop);
    const stepIn = s.architectPrompts.find((prompt) => prompt.includes('the Implementer is stuck'));
    expect(stepIn).toContain('Nothing in the plan is done yet');
  });
});

describe('a builder writing its own review', () => {
  it('strips the verdict line and the Summary and Closing that follow it, and keeps the prose', () => {
    const reply = [
      'I edited src/parser.ts and the tests pass.',
      '**Review: Approved**',
      'Summary: the parser works and the tests are green.',
      'Closing: nothing is left for you to do.',
    ].join('\n');
    const result = stripSelfVerdict(reply);
    expect(result.stripped).toBe(true);
    expect(result.text).toBe('I edited src/parser.ts and the tests pass.');
    expect(result.text).not.toContain('Approved');
  });

  it('keeps ordinary prose, a "Summary of changes:" that is not after a verdict line, and a Review: line without a verdict', () => {
    const reply = [
      'I looked at the parser and it already does what the brief asks.',
      '',
      'Summary of changes: none were needed.',
      'Review: it looks fine to me.',
      'I will report the result to the Architect.',
    ].join('\n');
    const result = stripSelfVerdict(reply);
    expect(result.stripped).toBe(false);
    expect(result.text).toBe(reply);
  });

  it('returns stripped false when nothing matches', () => {
    const plain = 'Built it. The parser splits lines on "=" now.';
    const result = stripSelfVerdict(plain);
    expect(result.stripped).toBe(false);
    expect(result.text).toBe(plain);
  });

  it('tells the builder not to write a review in the Implementer and Worker prompts', async () => {
    const { implementPrompt: implement, stepPrompt: step, workerPrompt: worker, correctionPrompt: correction } = await import('../apps/desktop/src/main/architect-loop');
    expect(implement(BRIEF, 'task', 'Codex')).toContain('Do not write a review, a verdict (Approved / Revise), a Summary: or Closing: section, or say the work is approved');
    expect(step(BRIEF, 'task', 'Codex', 0)).toContain('Do not write a review, a verdict (Approved / Revise), a Summary: or Closing: section, or say the work is approved');
    expect(correction({ verdict: 'revise', summary: 'fix it', corrections: ['Fix the off-by-one'] }, BRIEF, 'Codex')).toContain('Do not write a review');
    expect(worker(BRIEF, 'task', 'Codex', ['1. rename'])).toContain('You are the Worker. Do not write a review');
  });

  it('says when the Implementer wrote its own review, and the review still sees the full text', async () => {
    const reply = [
      'I edited src/parser.ts.',
      '**Review: Approved**',
      'Summary: the work is done.',
      'Closing: nothing is left for you to do.',
    ].join('\n');
    const s = scripted({ built: [reply] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => entry.text === SelfVerdictLog)).toBe(true);
    // The Architect's review still sees the builder's full words; only what KAI says in its own name is stripped.
    const review = s.architectPrompts.find((prompt) => prompt.includes('reviewing the Implementer'))!;
    expect(review).toContain('**Review: Approved**');
  });

  it('says nothing when the builder wrote no review', async () => {
    const s = scripted({ built: ['Built it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.log.some((entry) => entry.text.includes('wrote its own review'))).toBe(false);
  });
});

describe('the question that asks the person', () => {
  it('says why there is no approval: the rounds, the last review and its summary', async () => {
    const s = scripted({ verdicts: [verdict('revise', { summary: 'The off-by-one is still in parse().' })] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const waiting = await finish(loop);
    expect(waiting.phase).toBe('waiting-for-you');
    expect(waiting.message).toContain('without the Architect\'s approval');
    expect(waiting.message).toContain('Last review (Claude · opus): revise');
    expect(waiting.message).toContain('The off-by-one is still in parse().');
    expect(waiting.message).toMatch(/Continue, or finish here\?$/);
    // The same facts ride as data, so the screen can explain the question.
    expect(waiting.ask?.kind).toBe('rounds');
    expect(waiting.ask?.lastVerdict).toMatchObject({ verdict: 'revise', label: 'Claude · opus' });
    expect(waiting.ask?.rounds).toBe(waiting.round);
    loop.answer('conv-1', true);
    await loop.stop('conv-1');
    // The run moved on: the facts of the parked question do not survive it.
    expect(loop.status('conv-1')?.ask ?? null).toBeNull();
  });

  it('suggests finishing when the last turns changed nothing and the work looks done, and continuing on a specific correction', () => {
    const base = { rounds: 6, lastVerdict: null, unchangedTurns: 0, stuckReason: null, planAllDone: false, builderSaysDone: false, hasCorrections: false };
    expect(askSuggestion({ ...base, kind: 'rounds', unchangedTurns: 2, planAllDone: true })).toBe('finish');
    expect(askSuggestion({ ...base, kind: 'rounds', unchangedTurns: 3, builderSaysDone: true })).toBe('finish');
    // Two unchanged turns alone are not enough: the work has to look done too.
    expect(askSuggestion({ ...base, kind: 'rounds', unchangedTurns: 2 })).toBeNull();
    expect(askSuggestion({ ...base, kind: 'rounds', lastVerdict: { verdict: 'revise', summary: 'fix', label: 'Claude' }, hasCorrections: true })).toBe('continue');
    expect(askSuggestion({ ...base, kind: 'rounds', lastVerdict: { verdict: 'approve', summary: 'fine', label: 'Claude' } })).toBeNull();
  });
});

describe('when the Architect cannot write a brief', () => {
  it('runs normally when the first reply is a readable brief', async () => {
    const s = scripted({ planOutputs: [brief()] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => entry.text.includes('could not be read as a brief'))).toBe(false);
    expect(s.buildPrompts[0]).toContain(BRIEF.goal);
  });

  it('logs the failed reply and tells the model what was wrong, then carries on when the retry is readable', async () => {
    const s = scripted({ planOutputs: ['I am not able to plan this task.', brief()] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    // The retry names what was wrong and shows the exact shape expected.
    const retry = s.architectPrompts[1]!;
    expect(retry).toContain('could not be read as a brief');
    expect(retry).toContain(ARCHITECT_BRIEF_SENTINEL);
    expect(retry).toContain('"goal"');
    expect(retry).toContain('"files"');
    expect(retry).toContain('"doneChecks"');
    // The failed parse is in the log with the model's name and the raw reply, on the first try too.
    const logged = final.log.find((entry) => entry.text.includes('I am not able to plan this task.'));
    expect(logged?.text).toContain('Claude · opus');
    expect(logged?.text).toContain('reply 1');
    // The run works from the brief the retry gave.
    expect(s.buildPrompts[0]).toContain(BRIEF.goal);
  });

  it('stops the run without starting the Implementer when both replies fail', async () => {
    const s = scripted({ planOutputs: ['First bad reply.', 'Second bad reply.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    expect(final.message).toMatch(/could not produce a readable brief/);
    expect(final.message).toMatch(/stronger Architect model/);
    // The Implementer never starts: no build prompt was ever sent.
    expect(s.buildPrompts).toHaveLength(0);
    for (const request of s.requests) expect(request.freshSession).toBe(true);
    // Both failed parses are logged with their replies; there is no third ask.
    expect(s.architectPrompts).toHaveLength(2);
    expect(final.log.some((entry) => entry.text.includes('First bad reply.'))).toBe(true);
    expect(final.log.some((entry) => entry.text.includes('Second bad reply.'))).toBe(true);
  });

  it('stops an Auto run the same way when both planning replies fail', async () => {
    const h = autoHarness({ planOutputs: ['Nope.', 'Still nope.'] });
    await h.session.start(autoInput({ architect: split() }), 1);
    const final = await autoSettled(h.session);
    expect(final.phase).toBe('failed');
    expect(final.message).toMatch(/could not produce a readable brief/);
    expect(final.message).toMatch(/stronger Architect model/);
    expect(h.s.buildPrompts).toHaveLength(0);
  });

  it('prepares failed replies for the log: capped, with keys and tokens removed', () => {
    expect(logExcerpt('x'.repeat(5_000))).toHaveLength(BRIEF_LOG_REPLY_CHARS);
    expect(logExcerpt('token sk-aaaaaaaaaaaaaaaaaaaaaaaa here')).toContain('[redacted]');
    expect(logExcerpt('token sk-aaaaaaaaaaaaaaaaaaaaaaaa here')).not.toContain('sk-aaaaaaaaaaaaaaaaaaaaaaaa');
  });

  it('names why a reply could not be read as a brief', () => {
    expect(briefParseFailure(brief())).toBeNull();
    expect(briefParseFailure('Just prose about my role.')).toBe(`the reply contained no ${ARCHITECT_BRIEF_SENTINEL} line`);
    expect(briefParseFailure(`prose\n${ARCHITECT_BRIEF_SENTINEL}`)).toBe(`the ${ARCHITECT_BRIEF_SENTINEL} line was not followed by JSON`);
    expect(briefParseFailure(`prose\n${ARCHITECT_BRIEF_SENTINEL} {"goal": "g", "files": [], "doneChecks": []}`)).toMatch(/did not fit the required shape/);
  });
});

describe('the brief the rest of the app reads', () => {
  afterEach(() => setBriefFailureLog(undefined));

  it('files the planned brief under the conversation and drops it when the run settles', async () => {
    const s = scripted();
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    // The run is over, so whatever reads the brief by conversation must not find this one any more.
    expect(runBriefFor('conv-1')).toBeUndefined();
  });

  it('files the brief as soon as it is planned, before any builder turn runs', async () => {
    const s = scripted();
    const coach = new ArchitectCoach(s.ports);
    const context = {
      split: split(),
      projectId: 'p1',
      base: { conversationId: 'conv-registry', route: 'direct' as const, autonomy: 'full' as const, placeholderAgent: 'claude' as const },
      ownerWindowId: 1,
    };
    const planned = await coach.plan(context, 'Add a parser for the config file.');
    expect(runBriefFor('conv-registry')).toEqual(planned.brief);
    forgetRunBrief('conv-registry');
    expect(runBriefFor('conv-registry')).toBeUndefined();
  });

  it('says a failed parse in the app log when the run has no log hook of its own', async () => {
    const said: string[] = [];
    setBriefFailureLog((message) => said.push(message));
    const s = scripted({ planOutputs: ['First bad reply.', 'Second bad reply.'] });
    const coach = new ArchitectCoach(s.ports);
    const context = {
      split: split(),
      projectId: 'p1',
      base: { conversationId: 'conv-logged', route: 'direct' as const, autonomy: 'full' as const, placeholderAgent: 'claude' as const },
      ownerWindowId: 1,
    };
    await expect(coach.plan(context, 'Add a parser for the config file.')).rejects.toThrow(/could not produce a readable brief/);
    // Both attempts are said, with the model's name and the raw replies.
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('Claude · opus');
    expect(said[0]).toContain('First bad reply.');
    expect(said[1]).toContain('Second bad reply.');
    forgetRunBrief('conv-logged');
  });
});

describe('the brief stays inside the task', () => {
  const STEPPED_TASK_BRIEF = { ...BRIEF, steps: ['Commit the changes', 'Check uncommitted files', 'List committed files', 'In src/parser.ts, add parse()'] };

  it('tells the Architect, in every brief it asks for, that the brief covers only what the task asks', async () => {
    const { planPrompt: plan, stepInPrompt: stepIn, reviewPrompt: review, TASK_SCOPE_NOTE: note } = await import('../apps/desktop/src/main/architect-loop');
    expect(note).toMatch(/do not commit/);
    expect(note).toMatch(/do not push/);
    expect(plan('task', 'Claude')).toContain(note);
    expect(stepIn(BRIEF, 'task', 'why', '', 'Claude')).toContain(note);
    expect(review(BRIEF, 'task', '', '', 'Claude')).toContain(note);
  });

  it('drops a step that contradicts the task, and only steps about the forbidden action', () => {
    const scoped = briefWithinTask(STEPPED_TASK_BRIEF, 'Fix the parser. Do not commit.');
    expect(scoped.dropped).toEqual(['Commit the changes']);
    expect(scoped.brief.steps).toEqual(['Check uncommitted files', 'List committed files', 'In src/parser.ts, add parse()']);
    // The task's other words are untouched, and the Worker's routine steps are judged the same way.
    expect(scoped.brief.goal).toBe(BRIEF.goal);
    expect(scoped.brief.doneChecks).toEqual(BRIEF.doneChecks);
    const routine = briefWithinTask({ ...BRIEF, routine: ['Push the branch', 'Add a doc comment'] }, "Do not push anything.");
    expect(routine.dropped).toEqual(['Push the branch']);
    expect(routine.brief.routine).toEqual(['Add a doc comment']);
    // A task that forbids neither changes nothing, and hands back the very same brief.
    const free = briefWithinTask(STEPPED_TASK_BRIEF, 'Fix the parser.');
    expect(free.dropped).toEqual([]);
    expect(free.brief).toBe(STEPPED_TASK_BRIEF);
    // "Do not push" does not drop commit steps, and vice versa.
    expect(briefWithinTask(STEPPED_TASK_BRIEF, 'Do not push.').dropped).toEqual([]);
  });

  it('keeps a step that only repeats the limit, and drops the step that asks for the action', () => {
    // Naming the limit in a step is obeying the task, not going against it.
    const obeying = { ...BRIEF, steps: ['Report the results; do not commit', 'Run the checks without committing', 'Leave the changes uncommitted'] };
    const scoped = briefWithinTask(obeying, 'Fix the parser. Do not commit.');
    expect(scoped.dropped).toEqual([]);
    expect(scoped.brief.steps).toEqual(obeying.steps);
    // The same words are the action when nothing before them turns them down.
    const asked = { ...BRIEF, steps: ['Commit the changes', 'Then push to origin'] };
    expect(briefWithinTask(asked, 'Fix the parser. Do not commit.').dropped).toEqual(['Commit the changes']);
    expect(briefWithinTask(asked, 'Fix the parser. Do not push.').dropped).toEqual(['Then push to origin']);
    // A negation far from the mention does not make the step obey.
    expect(briefWithinTask({ ...BRIEF, steps: ['Not the parser yet, but commit what is here'] }, 'Do not commit.').dropped)
      .toEqual(['Not the parser yet, but commit what is here']);
  });

  it('logs the dropped step when a planned brief contains one the task forbids', async () => {
    const commitStep = `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, steps: ['Commit the changes', 'In src/parser.ts, add parse()'] })}`;
    const s = scripted({ planOutput: commitStep });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'Fix the parser bug. Do not commit.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    const dropped = final.log.find((entry) => /KAI dropped a brief step/.test(entry.text));
    expect(dropped?.text).toContain('"Commit the changes"');
    expect(dropped?.text).toMatch(/the task says do not commit/);
  });

  it('drops a commit step from a replan brief before the run uses it', async () => {
    const replanBrief = { goal: 'Start over with a streaming parser', files: [], avoid: [], doneChecks: ['streams'], steps: ['Commit the changes', 'Add a test for the parser', 'Rewrite parse() as a stream'] };
    const s = scripted({ verdicts: [verdict('replan', { brief: replanBrief }), verdict('approve')] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL }), { prompt: 'Fix the parser bug. Do not commit.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /KAI dropped a brief step/.test(entry.text) && entry.text.includes('Commit the changes'))).toBe(true);
    // The run works from the brief without the commit step: two steps left, run in order.
    expect(s.buildPrompts.some((prompt) => prompt.includes('Do step 1 now: Add a test for the parser'))).toBe(true);
    expect(s.buildPrompts.every((prompt) => !prompt.includes('Commit the changes'))).toBe(true);
  });

  it('leaves a brief\'s commit step for the person when the run cannot publish', async () => {
    const note = 'This run is on its own, where KAI refuses git commit and push, and the work is left for the person to commit.';
    const planned = { ...BRIEF, steps: ['Check the uncommitted files', 'In src/parser.ts, add parse()', 'Commit the changes'] };
    const s = scripted({ planOutput: `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify(planned)}`, publishNote: note });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL }), { prompt: 'Fix the parser bug.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    // The Architect is told why before it plans, and the step KAI leaves behind is said once, with the reason.
    expect(s.architectPrompts[0]).toContain(note);
    const left = final.log.find((entry) => /KAI left a brief step/.test(entry.text));
    expect(left?.text).toContain('"Commit the changes"');
    expect(left?.text).toContain(note);
    // The Implementer works from the brief without the commit step, and the run still does the rest.
    expect(s.buildPrompts.some((prompt) => prompt.includes('Do step 1 now: Check the uncommitted files'))).toBe(true);
    expect(s.buildPrompts.every((prompt) => !prompt.includes('Commit the changes'))).toBe(true);
  });

  it('finishes when the brief\'s only step was the commit this run cannot make', async () => {
    const note = 'This run is on its own, where KAI refuses git commit and push, and the work is left for the person to commit.';
    const planned = { ...BRIEF, steps: ['Commit the changes'] };
    const s = scripted({ planOutput: `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify(planned)}`, publishNote: note });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL }), { prompt: 'Fix the parser bug.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.message).toMatch(/^Nothing left to build: .*Ready for you to commit: this run is on its own/);
    expect(s.buildPrompts).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// One place showing how the split handles the situations that broke real runs with weaker models. Cases KAI does not
// handle yet are `it.fails`: the suite stays green today, and the day a fix lands vitest reports the case as
// unexpectedly passing, and it is switched to a plain `it`.

describe('weak-model bench: Workspace split', () => {
  // A check-only task changes nothing by design; a weak run once read that as a stuck Implementer and stopped.
  it('finishes a check-only task whose brief expects no file changes, without calling the no-change turn stuck', async () => {
    const checkOnly = `Here is the plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Verify the tests', files: [], doneChecks: ['the four test files pass'] })}`;
    const s = scripted({ unchanged: true, planOutput: checkOnly, built: ['All four test files pass.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.log.some((entry) => entry.text.includes('changed nothing in the project'))).toBe(false);
    expect(final.phase).toBe('finished');
  });

  // The goal mentions "fix", but the brief lists no files, so the task runs checks only; a passing turn is not stuck.
  it('finishes a check-only task whose goal says "fix", without calling the no-change turn stuck', async () => {
    const fixWorded = `Here is the plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Run the four test files; fix only the files in that commit, and only if they fail', files: [], doneChecks: ['the four test files pass'] })}`;
    const s = scripted({ unchanged: true, planOutput: fixWorded, built: ['All four test files pass.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.log.some((entry) => entry.text.includes('changed nothing in the project'))).toBe(false);
  });

  // Two unreadable planning replies in a row end the run instead of building from a brief that does not exist.
  it('fails with the reason when both planning replies are unreadable, and never starts the Implementer', async () => {
    const s = scripted({ planOutputs: ['First bad reply.', 'Second bad reply.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    expect(final.message).toMatch(/could not produce a readable brief/);
    expect(s.buildPrompts).toHaveLength(0);
    for (const request of s.requests) expect(request.freshSession).toBe(true);
  });

  // An unreadable first reply is not the end: the retry is told exactly what was wrong, and the run carries on.
  it('carries on after an unreadable first reply, and tells the Architect why in the second prompt', async () => {
    const s = scripted({ planOutputs: ['I am not able to plan this task.', brief()] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    const retry = s.architectPrompts[1]!;
    expect(retry).toContain('could not be read as a brief');
    expect(retry).toContain(briefParseFailure('I am not able to plan this task.')!);
    expect(s.buildPrompts[0]).toContain(BRIEF.goal);
  });

  // A supervision stop is the reviewer's decision, not a glitch: the run ends with the reason and is never retried.
  it('ends the run with the supervisor\'s reason when supervision stops the first build, without retrying', async () => {
    const s = scripted({ supervisionStopFirstBuild: 'no scope' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('failed');
    expect(final.message).toContain('no scope');
    expect(s.builds()).toBe(1);
    expect(final.log.some((entry) => entry.text.includes('Trying that turn once more'))).toBe(false);
  });

  // A weak model writes "Commit the changes" even when the task says "Do not commit."; KAI drops the step and says so.
  it('drops a commit step when the task forbids committing, and never sends it to the Implementer', async () => {
    const commitStep = `Plan.\n${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...BRIEF, steps: ['Commit the changes', 'In src/parser.ts, add parse()'] })}`;
    const s = scripted({ planOutput: commitStep });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split({ implementer: LOCAL }), { prompt: 'Fix the parser bug. Do not commit.' }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /KAI dropped a brief step/.test(entry.text))).toBe(true);
    expect(s.buildPrompts.length).toBeGreaterThan(0);
    expect(s.buildPrompts.every((prompt) => !prompt.includes('Commit the changes'))).toBe(true);
  });

  // A weak model names a folder outside the open project; KAI warns before planning so the run is not blind to it.
  it('warns when the task names a folder outside the open project', async () => {
    const s = scripted({ projectRoot: 'C:\\Work\\App' });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: 'Fix the parser in "C:\\Work\\App U0".' }), 1);
    const final = await finish(loop);
    const warning = final.log.find((entry) => entry.text.includes('outside the open project'));
    expect(warning).toBeDefined();
    expect(warning?.text).toContain('C:\\Work\\App');
  });

  // Weak models wrap the brief JSON in a ```json code fence after the sentinel line; KAI reads it anyway.
  it('reads a brief whose JSON is wrapped in a code fence after the sentinel', async () => {
    const fenced = `Here is the plan.\n${ARCHITECT_BRIEF_SENTINEL}\n\`\`\`json\n${JSON.stringify(BRIEF)}\n\`\`\``;
    const s = scripted({ planOutput: fenced });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.buildPrompts[0]).toContain(BRIEF.goal);
  });

  // Weak models add a closing sentence after the brief JSON; KAI reads the brief and ignores the words after it.
  it('reads a brief followed by a closing sentence after the JSON', async () => {
    const s = scripted({ planOutput: `${brief()}\nLet me know if you need more.` });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split()), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.buildPrompts[0]).toContain(BRIEF.goal);
  });
});

describe('a UI turn is reviewed on what it saw', () => {
  const UI_TASK = 'In the composer, move the plus-sign popup so it appears at the top right';

  const reviewOf = (s: { architectPrompts: string[] }): string =>
    s.architectPrompts.find((prompt) => prompt.includes('reviewing the Implementer'))!;

  it('tells the builder to see the change, and the review when the report has no SEEN line', async () => {
    const s = scripted({ built: ['Built it.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: UI_TASK }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(s.buildPrompts[0]).toContain('browser_navigate');
    expect(s.buildPrompts[0]).toContain('"SEEN:"');
    const review = reviewOf(s);
    expect(review).toContain('no "SEEN:" line and no "NOT SEEN:" line');
    expect(review).toContain('Open the change in the browser and look at it');
  });

  it('states the SEEN line the builder reported, so the review judges it', async () => {
    const s = scripted({ built: ['Built it.\nSEEN: http://localhost:5173 shows the popup at the top right.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: UI_TASK }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    const review = reviewOf(s);
    expect(review).toContain('carries its "SEEN:" line: http://localhost:5173 shows the popup at the top right');
  });

  it('states an honest NOT SEEN reason as the line the review must weigh', async () => {
    const s = scripted({ built: ['Built it.\nNOT SEEN: the change only shows in the native window.'] });
    const loop = new ArchitectLoop(s.ports);
    await loop.start(input(split(), { prompt: UI_TASK }), 1);
    const final = await finish(loop);
    expect(final.phase).toBe('finished');
    expect(reviewOf(s)).toContain('carries its "NOT SEEN:" line: the change only shows in the native window');
  });
});
