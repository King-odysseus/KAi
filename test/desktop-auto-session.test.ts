import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHITECT_BRIEF_SENTINEL,
  AUTO_SPLIT_SENTINEL,
  autoStartInputSchema,
  type AgentRunRequest,
  type AgentRunResult,
  type ArchitectSplit,
  type AutoStatus,
  type ConversationRecord,
  type Plan,
  type PlanItem,
  type RoleTarget,
} from '@kai/contracts';
import { checkFailureSignature, DesktopAutoSession, MAX_SPLIT_DEPTH, parseAutoSplitDirective, type AutoSessionPorts, type AutoWindowPort } from '../apps/desktop/src/main/auto-session';
import { ArchitectCoach, type ArchitectCoachPorts } from '../apps/desktop/src/main/architect-loop';
import { forgetSupervisionStop, rememberSupervisionStop } from '../apps/desktop/src/main/cloud-supervision';

const CONVERSATION = 'conv-1';

/** In memory, because the real store reads the disk and a fake-timer test never lets that I/O come back. */
function memoryWindows(): AutoWindowPort & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    resumeAt: async (agentId, now = Date.now()) => {
      const at = entries.get(agentId);
      if (!at || Date.parse(at) <= now) { entries.delete(agentId); return null; }
      return at;
    },
    set: async (agentId, iso) => { entries.set(agentId, iso); },
    clear: async (agentId) => { entries.delete(agentId); },
  };
}

function conversation(id: string, title = 'A task'): ConversationRecord {
  return { id, projectId: 'p1', title, turns: [] } as unknown as ConversationRecord;
}

interface Harness {
  session: DesktopAutoSession;
  prompts: string[];
  requests: AgentRunRequest[];
  executions: Array<'cli' | 'api' | undefined>;
  announced: AutoStatus[];
  opened: string[];
  openedTabs: string[];
  saved: ConversationRecord[];
  windows: AutoWindowPort & { entries: Map<string, string> };
  ports: AutoSessionPorts;
  /** How many times the plan was read against the task by the second model. */
  reviewCalls: () => number;
}

function harness(options: {
  agent?: (call: number, request: AgentRunRequest) => Partial<AgentRunResult> | Error;
  check?: (call: number) => boolean;
  /** What a failing check prints, for tests where the failure text itself is what matters. */
  checkOutput?: (call: number) => string;
  capabilityAvailable?: boolean;
  changedFiles?: () => string[];
  suggestCheck?: string | null;
  /** The agent's plan as it stands after each turn, which is what Auto reads to decide the task is finished. */
  plan?: (call: number) => Plan | null;
  /** The steps a second model added when it read the plan against the task. */
  planAdditions?: () => PlanItem[] | null;
  /** What the passing check does not confirm, as the coverage reader would put it. */
  coverage?: string | null;
  /** The mark for the project's files as it stands now. Absent means Auto cannot tell. */
  files?: () => string;
} = {}): Harness {
  const prompts: string[] = [];
  const requests: AgentRunRequest[] = [];
  const executions: Array<'cli' | 'api' | undefined> = [];
  const announced: AutoStatus[] = [];
  const opened: string[] = [];
  const openedTabs: string[] = [];
  const saved: ConversationRecord[] = [];
  const conversations = new Map<string, ConversationRecord>([[CONVERSATION, conversation(CONVERSATION)]]);
  let agentCalls = 0;
  let checkCalls = 0;
  let planCalls = 0;
  let reviewCalls = 0;

  const ports: AutoSessionPorts = {
    getConversation: async (id) => conversations.get(id) ?? null,
    saveConversation: async (record) => { conversations.set(record.id, record); saved.push(record); return record; },
    createConversation: async (_projectId, title) => {
      const record = conversation(`conv-${conversations.size + 1}`, title);
      conversations.set(record.id, record);
      return record;
    },
    runAgent: async (request) => {
      agentCalls += 1;
      requests.push(request);
      prompts.push(request.prompt);
      executions.push(request.execution);
      const outcome = options.agent?.(agentCalls, request) ?? {};
      if (outcome instanceof Error) throw outcome;
      return { conversation: {} as never, status: 'completed', output: 'ok', ...outcome };
    },
    cancelAgent: () => true,
    runCheck: async () => {
      checkCalls += 1;
      const passed = options.check?.(checkCalls) ?? true;
      return { passed, exitCode: passed ? 0 : 1, output: passed ? '' : options.checkOutput?.(checkCalls) ?? 'FAIL: expected 1 to be 2' };
    },
    readPlan: async (_projectId, _conversationId) => {
      planCalls += 1;
      return options.plan?.(planCalls) ?? null;
    },
    reviewPlan: async () => {
      reviewCalls += 1;
      return options.planAdditions?.() ?? null;
    },
    checkCoverage: async () => options.coverage ?? null,
    changedFilesFor: async () => options.changedFiles?.() ?? [],
    ...(options.files ? { workState: async () => ({ base: 'start', files: options.files!() }) } : {}),
    // `??` would swallow an explicit null, which is exactly the "nothing was detected" case under test.
    suggestCheck: async () => (options.suggestCheck === undefined ? 'npm test' : options.suggestCheck),
    capability: async () => ({ available: options.capabilityAvailable ?? true, name: 'DeepSeek', model: 'deepseek-chat' }),
    setPacer: () => undefined,
    openConversation: (_owner, record) => { opened.push(record.id); },
    openNewTab: (_owner, record) => { openedTabs.push(record.id); },
    announce: (_owner, status) => { announced.push(structuredClone(status)); },
    now: () => Date.now(),
  };
  const windows = memoryWindows();
  return {
    session: new DesktopAutoSession(ports, windows),
    prompts, requests, executions, announced, opened, openedTabs, saved, windows, ports,
    reviewCalls: () => reviewCalls,
  };
}

const start = (h: Harness, overrides: Record<string, unknown> = {}) =>
  h.session.start(autoStartInputSchema.parse({
    projectId: 'p1',
    conversationId: CONVERSATION,
    prompt: 'Make the failing test pass.',
    agent: 'claude',
    route: 'direct',
    autonomy: 'full',
    ...overrides,
  }), 1);

/**
 * Waits for a run to come to rest. Unlike the board Autopilot, a parked run is at rest while still being "running":
 * `waiting-for-you` is where Auto stops and waits, so it counts as settled here.
 */
async function settled(h: Harness, conversationId = CONVERSATION): Promise<AutoStatus> {
  for (let guard = 0; guard <= 500; guard += 1) {
    // Let pending work run before reading: a run just resumed has not yet left `waiting-for-you`.
    await vi.advanceTimersByTimeAsync(guard === 0 ? 0 : 60_000);
    const status = h.session.status(conversationId);
    if (!h.session.isRunning(conversationId) || status?.phase === 'waiting-for-you') return status!;
  }
  throw new Error('Auto never settled; it is still running.');
}

describe('auto mode split directive', () => {
  it('reads the exact marker and its JSON, and ignores prose that only sounds like a split', () => {
    const withMarker = `I did the first half.\n${AUTO_SPLIT_SENTINEL} {"title":"The rest","briefing":"Finish the parser and its tests."}`;
    expect(parseAutoSplitDirective(withMarker)).toEqual({ title: 'The rest', briefing: 'Finish the parser and its tests.' });
    expect(parseAutoSplitDirective('This is too big for one session, so I will stop here.')).toBeNull();
    expect(parseAutoSplitDirective(`${AUTO_SPLIT_SENTINEL} not json`)).toBeNull();
    expect(parseAutoSplitDirective(`${AUTO_SPLIT_SENTINEL} {"title":"x"}`)).toBeNull();
  });
});

describe('check failure signature', () => {
  it('treats the same failure with different durations and colour codes as identical, and real differences as different', () => {
    const plain = 'FAIL: expected 1 to be 2\n  at parser.spec.ts > parses\nDuration 1.23s';
    const coloured = '\u001B[31mFAIL\u001B[39m: expected 1 to be 2\n  at parser.spec.ts > parses\nDuration 1.30s\u001B[0m';
    expect(checkFailureSignature(plain)).toBe(checkFailureSignature(coloured));
    expect(checkFailureSignature(plain)).toBe(checkFailureSignature('FAIL: expected 1 to be 2\n  at parser.spec.ts > parses\nDuration 3 s'));
    expect(checkFailureSignature(plain)).not.toBe(checkFailureSignature('FAIL: expected 2 to be 3\n  at parser.spec.ts > parses'));
  });
});

describe('desktop auto session', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('carries the task across turns and finishes when the check passes', async () => {
    const h = harness({ check: (call) => call >= 3 });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(3);
    expect(final.checkStatus).toBe('passing');
    // Every turn after the first carries the failure forward rather than restating the task.
    expect(h.prompts[1]).toContain('The task is not finished');
    expect(h.prompts[1]).toContain('npm test');
  });

  it('finishes on the first turn when the check already passes', async () => {
    const h = harness();
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(1);
    expect(h.prompts).toHaveLength(1);
  });

  it('does not run a check it found itself when the run changed no files', async () => {
    let checks = 0;
    const h = harness({ files: () => 'same', check: () => { checks += 1; return false; } });
    await start(h, { prompt: 'Have we pushed to GitHub?' });
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(checks).toBe(0);
    expect(h.prompts).toHaveLength(1);
    expect(final.message).toContain('No files changed');
  });

  it('still holds a run to the check the person named, whether or not files changed', async () => {
    const h = harness({ files: () => 'same', check: (call) => call >= 2 });
    await start(h, { checkCommand: 'npm test' });
    const final = await settled(h);
    expect(final.turnCount).toBe(2);
    expect(h.prompts[1]).toContain('make the change and run the check again');
  });

  it('stops sending back a failing check it found itself once the agent changes nothing more', async () => {
    let reads = 0;
    // The first turn edits files; the turn after the failure leaves them as they are.
    const h = harness({ files: () => { reads += 1; return reads === 1 ? 'start' : 'edited'; }, check: () => false });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.checkStatus).toBe('failing');
    expect(h.prompts).toHaveLength(2);
    expect(h.prompts[1]).toContain('do not edit unrelated code');
    expect(final.message).toContain('not verified');
  });

  it('carries a task scope to the Auto run request', async () => {
    const h = harness();
    await start(h, { taskScope: { allowedFiles: ['src/parser.ts'], checkCommand: 'npm test -- parser' } });
    await settled(h);
    expect(h.requests[0].taskScope).toEqual({ allowedFiles: ['src/parser.ts'], checkCommand: 'npm test -- parser' });
    expect(h.session.status(CONVERSATION)?.log.some((entry) => entry.text.includes('Task file scope: src/parser.ts'))).toBe(true);
  });

  it('runs without a check command, and finishes when the agent has nothing left on its plan', async () => {
    // Nothing to confirm with is a way to run, not a reason to refuse: the agent's own account is then the finish.
    const h = harness({ suggestCheck: null });
    await start(h, { checkCommand: '' });
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.checkCommand).toBe('');
    expect(final.checkStatus).toBe('unknown');
    expect(final.turnCount).toBe(1);
  });

  it('carries on while the agent\'s own plan still has items, and stops when it is done', async () => {
    const plan = (call: number): Plan => ({
      schemaVersion: 1,
      items: [{ text: 'Wire the parser', state: call <= 2 ? 'pending' : 'done' }],
      updatedAt: new Date(2026, 9, 2, 0, 0, call).toISOString(),
    });
    let checks = 0;
    const h = harness({ plan, check: () => { checks += 1; return true; } });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(3);
    // The continuation hands the model its own outstanding item back rather than restating the task.
    expect(h.prompts[1]).toContain('Wire the parser');
    expect(h.prompts[1]).toContain('outstanding');
    expect(h.requests[1].displaySource).toBe('kai');
    // Auto picks the next step itself, so nothing it runs may publish without asking.
    expect(h.requests.map((request) => request.askBeforePublish)).toEqual([true, true, true]);
    // The check confirms the finish rather than causing it: it ran once, after the plan was done.
    expect(checks).toBe(1);
  });

  it('files how a run went under the model that did it', async () => {
    const files: string[][] = [['old.txt'], ['old.txt', 'src/a.ts', '.kai/plans/p.json']];
    let looked = 0;
    const h = harness({ check: (call) => call > 1, changedFiles: () => files[Math.min(looked++, 1)]! });
    const filed: unknown[] = [];
    h.ports.recordScore = async (score) => { filed.push(score); };
    await start(h, { execution: 'api', apiConnection: { provider: 'openai-compatible', baseUrl: 'http://localhost:1', credentialId: 'k', model: 'gateway/coding' } });
    await settled(h);
    await vi.advanceTimersByTimeAsync(10);
    expect(filed).toEqual([expect.objectContaining({ execution: 'api', model: 'gateway/coding', completed: true, checkPassed: true, fixRounds: 1, filesChanged: 1, files: ['src/a.ts'] })]);
  });

  it('has the plan read against the task once, and follows what it named', async () => {
    // The plan is what closes an unattended run, so a thin one is a way to look finished. The second reader only
    // ever adds: the agent's own items are left exactly as it wrote them.
    // The second read is the one after the merge, and the third is after the agent has done what was added.
    const plan = (call: number): Plan => ({
      schemaVersion: 1,
      items: [
        { text: 'Wire the parser', state: 'done' },
        ...(call >= 2 ? [{ text: 'Go through every page', state: (call >= 3 ? 'done' : 'pending') as PlanItem['state'] }] : []),
      ],
      updatedAt: new Date(2026, 9, 2, 0, 0, call).toISOString(),
    });
    const h = harness({ plan, planAdditions: () => [{ text: 'Go through every page', state: 'pending' }] });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    // Turn two exists only because the review added an item the plan never mentioned.
    expect(final.turnCount).toBe(2);
    expect(h.prompts[1]).toContain('Go through every page');
    expect(h.reviewCalls()).toBe(1);
    expect(final.log.some((entry) => entry.text.includes('did not mention'))).toBe(true);
  });

  it('leaves the plan alone when the review has nothing to add', async () => {
    const h = harness({
      plan: () => ({ schemaVersion: 1, items: [{ text: 'Wire the parser', state: 'done' }], updatedAt: '2026-10-02T00:00:00.000Z' }),
    });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(1);
    expect(h.reviewCalls()).toBe(1);
    expect(final.log.some((entry) => entry.text.includes('did not mention'))).toBe(false);
  });

  it('says under a passing check what that check did not confirm', async () => {
    // The complaint this comes from: a task about going through every page closed on `npm run lint` passing.
    const h = harness({ coverage: '`npm test` is the project\'s test command, but no test is named for what this run changed (src/pages/a.tsx), so passing does not confirm it.' });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    const lines = final.log.map((entry) => entry.text);
    const checkLine = lines.findIndex((line) => line.startsWith('The check passed'));
    expect(checkLine).toBeGreaterThanOrEqual(0);
    expect(lines[checkLine + 1]).toContain('does not confirm');
  });

  it('parks on the person when the plan stops moving and no files change', async () => {
    const h = harness({
      plan: () => ({
        schemaVersion: 1,
        items: [{ text: 'Wire the parser', state: 'pending' }],
        updatedAt: '2026-10-02T00:00:00.000Z',
      }),
      changedFiles: () => [],
    });
    await start(h);
    const parked = await settled(h);
    expect(parked.phase).toBe('waiting-for-you');
    expect(parked.waitReason).toBe('repeated-failure');
    expect(parked.waitDetail).toContain('Wire the parser');
  });

  it('hands off to the API provider when the CLI window is spent, and returns to the CLI when it reopens', async () => {
    const h = harness({
      agent: (call) => {
        if (call === 1) return { status: 'failed', output: '', error: '5-hour limit reached' };
        // Time passes while the API does the work; by the next turn the CLI window has reopened.
        if (call === 2) vi.setSystemTime(new Date(Date.now() + 31 * 60_000));
        return {};
      },
      check: (call) => call >= 3,
    });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(h.executions).toEqual(['cli', 'api', 'cli', 'cli']);
    // The fallback is named while it is carrying the work, and cleared once the CLI has it back.
    expect(h.announced.some((status) => status.activeProvider === 'api' && status.fallbackProvider?.name === 'DeepSeek')).toBe(true);
    expect(final.activeProvider).toBe('cli');
    expect(final.fallbackProvider).toBeNull();
    expect(h.announced.some((status) => status.log.some((entry) => entry.kind === 'provider'))).toBe(true);
  });

  it('parks the run when the CLI window is spent and there is no API provider to hand off to', async () => {
    const h = harness({
      agent: () => ({ status: 'failed', output: '', error: '5-hour limit reached' }),
      capabilityAvailable: false,
    });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('waiting-for-you');
    expect(final.waitReason).toBe('no-fallback');
    expect(h.executions).toEqual(['cli']);
  });

  it('rests a burst limit and retries the same provider instead of switching', async () => {
    const h = harness({
      agent: (call) => (call === 1 ? { status: 'failed', output: '', error: 'Provider request failed (429): Too Many Requests' } : {}),
    });
    await start(h);
    await vi.advanceTimersByTimeAsync(1_000);
    const resting = h.session.status(CONVERSATION)!;
    expect(resting.phase).toBe('cooling');
    expect(resting.resumeAt).not.toBeNull();
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(h.executions.every((execution) => execution === 'cli')).toBe(true);
  });

  it('stops and asks when the same check failure comes back with no files changed', async () => {
    const h = harness({ check: () => false, changedFiles: () => [] });
    await start(h, { maxRepeatedFailures: 3 });
    const final = await settled(h);
    expect(final.phase).toBe('waiting-for-you');
    expect(final.waitReason).toBe('repeated-failure');
    expect(final.turnCount).toBe(3);
  });

  it('counts a failing check whose output differs only in its duration as the same failure', async () => {
    // The runner's timing line changes on every run; the repeat detector must still see one persistent failure.
    const h = harness({
      check: () => false,
      checkOutput: (call) => `FAIL: expected 1 to be 2\nDuration ${call === 1 ? '1.23s' : '1.30s'}`,
      changedFiles: () => [],
    });
    await start(h, { maxRepeatedFailures: 3 });
    const final = await settled(h);
    expect(final.phase).toBe('waiting-for-you');
    expect(final.waitReason).toBe('repeated-failure');
    expect(final.turnCount).toBe(3);
  });

  it('keeps going when the check fails but the working tree is still changing', async () => {
    let files = 0;
    const h = harness({ check: (call) => call >= 3, changedFiles: () => { files += 1; return [`src/f${files}.ts`]; } });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.turnCount).toBe(3);
  });

  it('stops when the person stops the run, instead of counting it as a failure and parking', async () => {
    // The reply carries the flag the runtime now sets on a run the person stopped. Before, this was read as a plain
    // failure, so it fed the repeat detector and parked the session on a human — which is why Auto had to be reset by
    // hand every time somebody stopped a run.
    const cancelledRun = () => ({
      status: 'failed' as const,
      output: '',
      cancelled: true,
      conversation: { events: [{ type: 'agent.lifecycle', status: 'cancelled', detail: 'DeepSeek API stopped before it finished.' }] } as never,
    });
    const h = harness({ check: () => false, changedFiles: () => [], agent: () => cancelledRun() });
    await start(h);
    const final = await settled(h);

    expect(final.phase).toBe('stopped');
    expect(final.message).toContain('The run was stopped');
    // And it did not sit waiting to be resumed.
    expect(final.waitReason).toBeNull();
  });

  it('treats a real failure as a failure even when the conversation holds an old cancelled run', async () => {
    // Reading the flag off the run's own result rather than scanning the transcript: an old cancelled event used to
    // make every later genuine failure read as "the run was stopped", which returned early and skipped the
    // rate-limit rest and the provider switch that should have followed it.
    const failingRun = () => ({
      status: 'failed' as const,
      output: '',
      error: 'The provider refused the request.',
      conversation: {
        events: [
          { type: 'agent.lifecycle', status: 'cancelled', detail: 'an older run the person stopped' },
          { type: 'error', message: 'The provider refused the request.' },
        ],
      } as never,
    });
    const h = harness({ check: () => false, changedFiles: () => [], agent: () => failingRun() });
    await start(h);
    const final = await settled(h);

    expect(final.phase).not.toBe('stopped');
    expect(final.message).toContain('The provider refused the request');
  });

  it('stops with the cloud supervisor when it stopped the run on purpose, instead of retrying the turn', async () => {
    // The supervisor's stop is a decision, not a broken turn: Auto used to read it as any failed turn and count it
    // towards retries, step-ins and a fresh attempt — working against the decision it was told to carry out.
    rememberSupervisionStop(CONVERSATION, 'no scope');
    const h = harness({ check: () => false, changedFiles: () => [], agent: () => ({ status: 'failed' as const, output: '', error: 'The turn ended before any work was done.' }) });
    await start(h);
    const final = await settled(h);

    expect(final.phase).toBe('failed');
    expect(final.message).toContain('no scope');
    // The failed turn ended the run: no second turn, no step-in, no fresh attempt.
    expect(h.prompts).toHaveLength(1);
  });

  it('still works a failed turn through the old path when no stop was recorded', async () => {
    forgetSupervisionStop(CONVERSATION);
    const h = harness({ check: () => false, changedFiles: () => [], agent: () => ({ status: 'failed' as const, output: '', error: 'The provider refused the request.' }) });
    await start(h);
    const final = await settled(h);

    expect(final.phase).not.toBe('failed');
    // It went through noteFailure, the step-in and the fresh attempt, and parked on the person at the end.
    expect(final.phase).toBe('waiting-for-you');
    expect(h.prompts.length).toBeGreaterThan(1);
  });

  it('parks on a turn cap rather than ending the run, and carries on when resumed', async () => {
    const h = harness({ check: () => false, changedFiles: () => [] });
    await start(h, { maxTurns: 1, maxRepeatedFailures: 5 });
    const parked = await settled(h);
    expect(parked.phase).toBe('waiting-for-you');
    expect(parked.waitReason).toBe('turn-cap');
    expect(parked.turnCount).toBe(1);

    h.session.resume(CONVERSATION);
    const final = await settled(h);
    expect(final.turnCount).toBeGreaterThan(1);
  });

  it('says it is waiting for the person when a turn reaches an approval prompt', async () => {
    const h = harness();
    h.ports.runAgent = async (request) => {
      h.session.onApprovalRequest(request.conversationId, 'Write src/app.ts');
      return { conversation: {} as never, status: 'completed', output: 'ok' };
    };
    await start(h);
    await settled(h);
    expect(h.announced.some((status) => status.phase === 'waiting-for-you' && status.waitReason === 'approval')).toBe(true);
  });

  it('opens the task in a conversation that states the settings it was started with', async () => {
    // The composer reads a conversation's settings back when the window is taken to it, and fills the gaps from the
    // app's defaults — so a conversation opened blank sent the person's API choice back to CLI as their run began.
    const h = harness();
    await start(h, { conversationId: undefined, execution: 'api', autonomy: 'autoEdit' });
    await settled(h, h.opened[0]!);
    const opened = h.saved.find((record) => record.id === h.opened[0]);
    expect(opened).toMatchObject({
      activeAgent: 'claude',
      execution: 'api',
      route: 'direct',
      autonomy: 'autoEdit',
    });
    await h.session.dispose();
  });

  it('opens a tab for the remainder when the model says the task is too big', async () => {
    const h = harness({
      // Only the original conversation asks for a split; the tab it opens is a normal run.
      agent: (_call, request) => request.conversationId === CONVERSATION
        ? { output: `I have done the first half.\n${AUTO_SPLIT_SENTINEL} {"title":"Finish the parser","briefing":"The lexer is done; write the parser and its tests."}` }
        : {},
      check: () => false,
    });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.splitCount).toBe(1);
    expect(h.openedTabs).toHaveLength(1);
    const seeded = h.saved.find((record) => record.id === h.openedTabs[0]);
    expect(seeded?.title).toBe('Finish the parser');
    expect(seeded?.turns[0]?.text).toContain('The lexer is done; write the parser and its tests.');
    expect(final.log.some((entry) => entry.kind === 'split')).toBe(true);
    await h.session.dispose();
  });

  it('keeps a Build with me task in its own conversation instead of opening a workspace tab', async () => {
    // A tab opened for the rest was an ordinary chat: not on its own, so it asked about every file outside the list.
    const h = harness({
      agent: (call) => call === 1
        ? { output: `Half done.\n${AUTO_SPLIT_SENTINEL} {"title":"Finish the parser","briefing":"Write the parser and its tests."}` }
        : {},
      check: (call) => call >= 2,
    });
    await h.ports.saveConversation({ ...(await h.ports.getConversation(CONVERSATION))!, origin: { kind: 'build', queueId: 'q1' } });
    await start(h);
    const final = await settled(h);
    expect(h.openedTabs).toHaveLength(0);
    expect(final.splitCount).toBe(0);
    expect(h.prompts[1]).toContain('Write the parser and its tests.');
    expect(final.log.some((entry) => entry.kind === 'split')).toBe(false);
    await h.session.dispose();
  });

  it('says it cannot split again, rather than claiming a hand-off it did not make', async () => {
    // Started already at the split limit, so this conversation is the one that cannot hand the work on. Auto used to
    // report "Handed the rest to a new tab" either way — dropping the remaining work while telling the person it was
    // being handled.
    const h = harness({
      agent: () => ({ output: `Still too big.\n${AUTO_SPLIT_SENTINEL} {"title":"Another piece","briefing":"Carry on."}` }),
      check: () => false,
    });
    await start(h, { splitDepth: MAX_SPLIT_DEPTH });
    const final = await settled(h);

    expect(final.phase).toBe('waiting-for-you');
    expect(final.waitReason).toBe('split-limit');
    expect(h.openedTabs).toHaveLength(0);
    expect(final.log.some((entry) => entry.kind === 'split')).toBe(false);
    await h.session.dispose();
  });

  it('does not split on prose alone, however much it sounds like a hand-off', async () => {
    const h = harness({
      agent: () => ({ output: 'This is too big for one session, so I will carry on next time.' }),
      check: (call) => call >= 2,
    });
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.splitCount).toBe(0);
    expect(h.openedTabs).toHaveLength(0);
  });

  it('stops when asked, and cancels the turn in flight', async () => {
    const h = harness();
    const cancelled: string[] = [];
    // A turn that never finishes on its own, the way a real long run behaves: only cancelling ends it.
    let failTurn: ((error: Error) => void) | null = null;
    h.ports.runAgent = () => new Promise((_resolve, reject) => { failTurn = reject; });
    h.ports.cancelAgent = (id) => { cancelled.push(id); failTurn?.(new Error('The run was cancelled.')); return true; };
    await start(h);
    await vi.advanceTimersByTimeAsync(1_000);
    const stopped = await h.session.stop(CONVERSATION);
    expect(stopped?.phase).toBe('stopped');
    expect(cancelled).toContain(CONVERSATION);
  });

  it('reuses a spent window recorded by an earlier run instead of spending a request to find out', async () => {
    const h = harness({ capabilityAvailable: false });
    // A window still shut, left behind by a run that ended before the app was closed and reopened.
    await h.windows.set('claude', new Date(Date.now() + 2 * 3_600_000).toISOString());
    await start(h);
    const final = await settled(h);
    expect(final.phase).toBe('waiting-for-you');
    expect(final.waitReason).toBe('no-fallback');
    // Not one turn was spent rediscovering what the store already knew.
    expect(h.executions).toEqual([]);
  });

  it('records every published status with the fields the panel reads', async () => {
    const h = harness();
    await start(h);
    const final = await settled(h);
    expect(h.announced.length).toBeGreaterThan(0);
    // Uncapped by default: a productive run is not cut off by a round number, so the panel has no fraction to draw.
    expect(final).toMatchObject({ conversationId: CONVERSATION, projectId: 'p1', maxTurns: 0, activeProvider: 'cli' });
    expect(final.startedAt).not.toBeNull();
  });
});

describe('auto mode proof of done and recovery', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('confirms with the task’s own check before the one in the settings', async () => {
    const h = harness();
    await start(h, { checkCommand: 'npm test', taskScope: { allowedFiles: [], checkCommand: 'npm test -- parser' } });
    const final = await settled(h);
    expect(final.checkCommand).toBe('npm test -- parser');
    expect(final.message).toContain('`npm test -- parser` passed');
  });

  it('says a run with nothing to confirm it is not verified', async () => {
    const h = harness({ suggestCheck: null });
    await start(h, { checkCommand: '' });
    expect((await settled(h)).message).toContain('Finished, not verified');
  });

  it('tries once more with a clean context on your own models, then sets the task aside', async () => {
    const h = harness({ check: () => false });
    h.ports.ownHardware = async () => true;
    await start(h, { execution: 'api' });
    const parked = await settled(h);
    expect(parked.phase).toBe('waiting-for-you');
    expect(parked.waitDetail).toContain('Set aside');
    const clean = h.requests.filter((request) => request.cleanContext);
    expect(clean).toHaveLength(1);
    // The turn that cannot see the earlier ones is told the task, the reason and the check again.
    expect(clean[0].prompt).toContain('Make the failing test pass.');
    expect(clean[0].prompt).toContain('the check kept failing');
    expect(clean[0].prompt).toContain('`npm test` passes');
    await h.session.stop(CONVERSATION);
  });

  it('does not spend a second attempt on a paid model', async () => {
    const h = harness({ check: () => false });
    await start(h);
    const parked = await settled(h);
    expect(parked.phase).toBe('waiting-for-you');
    expect(parked.waitDetail).not.toContain('Set aside');
    expect(h.requests.some((request) => request.cleanContext)).toBe(false);
    await h.session.stop(CONVERSATION);
  });

  const weakened = () => ({
    conversation: {
      events: [{ id: 'n1', type: 'notice', timestamp: new Date().toISOString(), message: 'KAI noticed a test change to check: src/a.test.js: fewer assertions.' }],
    } as never,
  });

  it('does not call a run done when a test was weakened until the person has looked', async () => {
    const h = harness({ agent: weakened });
    await start(h);
    const parked = await settled(h);
    expect(parked.phase).toBe('waiting-for-you');
    expect(parked.waitDetail).toContain('src/a.test.js');
    h.session.resume(CONVERSATION);
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(h.prompts).toHaveLength(1);
  });

  it('carries on with what the person says about a weakened test, and does not ask about it twice', async () => {
    const h = harness({ agent: weakened });
    await start(h);
    await settled(h);
    await start(h, { prompt: 'Put the assertion back.' });
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(h.prompts[1]).toBe('Put the assertion back.');
  });

  it('leaves a weakened test to whoever asked to judge it, and finishes', async () => {
    const h = harness({ agent: weakened });
    await start(h, { deferTestReview: true });
    const final = await settled(h);
    expect(final.phase).toBe('finished');
    expect(final.testChanges).toEqual([expect.stringContaining('src/a.test.js')]);
  });

  it('names changes made outside the task’s file list, leaving out what was already changed', async () => {
    let looks = 0;
    const h = harness({ changedFiles: () => (looks++ === 0 ? ['notes.md'] : ['notes.md', 'src/parser.ts', 'src/other.ts']) });
    await start(h, { taskScope: { allowedFiles: ['src/parser.ts'], checkCommand: 'npm test' } });
    const final = await settled(h);
    expect(final.log.find((entry) => entry.text.startsWith('Changed outside'))?.text).toMatch(/: src\/other\.ts$/);
  });
});

describe('auto mode and the conversation’s own provider', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const apiConnection = { provider: 'deepseek', model: 'deepseek-chat' };

  it('runs every API turn on the provider picked for the conversation', async () => {
    const h = harness({ check: (call) => call >= 2 });
    await start(h, { execution: 'api', apiConnection });
    await settled(h);
    expect(h.requests.map((request) => request.apiConnection)).toEqual([apiConnection, apiConnection]);
  });

  it('sends none on a CLI run', async () => {
    const h = harness();
    await start(h, { apiConnection });
    await settled(h);
    expect(h.requests[0].apiConnection).toBeUndefined();
  });
});

describe('auto mode with the Architect planning', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const CLAUDE: RoleTarget = { execution: 'cli', agent: 'claude', model: 'opus' };
  const CODEX: RoleTarget = { execution: 'cli', agent: 'codex' };
  const architectSplit = (): ArchitectSplit => ({ enabled: true, architect: CLAUDE, implementer: CODEX, fallback: null });

  /** A session with a real coach over scripted Architect replies, so the planning hooks are the ones under test. */
  function coachingHarness(options: { planOutputs?: string[]; projectRoot?: () => Promise<string | null> } = {}) {
    const conversations = new Map<string, ConversationRecord>([[CONVERSATION, conversation(CONVERSATION)]]);
    const architectPrompts: string[] = [];
    let plans = 0;
    const coachPorts: ArchitectCoachPorts = {
      runAgent: async (request) => {
        if (request.freshSession) {
          architectPrompts.push(request.prompt);
          plans += 1;
          const output = options.planOutputs ? options.planOutputs[Math.min(plans, options.planOutputs.length) - 1]! : 'Sorry, I cannot do that.';
          return { conversation: {} as never, status: 'completed', output, costUsd: 0.01 };
        }
        return { conversation: {} as never, status: 'completed', output: 'Built it.', costUsd: 0 };
      },
      ready: async () => ({ ready: true }),
      reviewMaterial: async () => '',
      agentNames: () => ({ claude: 'Claude', codex: 'Codex' }),
    };
    const ports: AutoSessionPorts = {
      getConversation: async (id) => conversations.get(id) ?? null,
      saveConversation: async (record) => { conversations.set(record.id, record); return record; },
      createConversation: async (_projectId, title) => {
        const record = conversation(`conv-${conversations.size + 1}`, title);
        conversations.set(record.id, record);
        return record;
      },
      runAgent: async () => ({ conversation: {} as never, status: 'completed', output: 'Built it.', costUsd: 0 }),
      cancelAgent: () => true,
      runCheck: async () => ({ passed: true, exitCode: 0, output: '' }),
      readPlan: async () => null,
      reviewPlan: async () => null,
      checkCoverage: async () => null,
      changedFilesFor: async () => [],
      suggestCheck: async () => null,
      ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}),
      capability: async () => ({ available: true, name: 'DeepSeek', model: 'deepseek-chat' }),
      setPacer: () => undefined,
      openConversation: () => undefined,
      openNewTab: () => undefined,
      announce: () => undefined,
      now: () => Date.now(),
    };
    return { ports, architectPrompts, session: new DesktopAutoSession(ports, memoryWindows(), new ArchitectCoach(coachPorts)) };
  }

  it('says in the run when both Architect replies could not be read as a brief, and fails', async () => {
    const h = coachingHarness();
    await h.session.start(autoStartInputSchema.parse({
      projectId: 'p1', conversationId: CONVERSATION, prompt: 'Add a parser for the config file.',
      agent: 'claude', route: 'direct', autonomy: 'full', architect: architectSplit(),
    }), 1);
    const final = await settled(h);
    expect(final.phase).toBe('failed');
    expect(final.log.some((entry) => entry.text.includes('could not be read as a brief'))).toBe(true);
    expect(final.message).toContain('could not produce a readable brief');
  });

  it('warns before planning when the task names a folder outside the open project, and tells the Architect', async () => {
    const h = coachingHarness({ projectRoot: async () => 'C:\\Work\\App' });
    await h.session.start(autoStartInputSchema.parse({
      projectId: 'p1', conversationId: CONVERSATION, prompt: 'Fix the parser in "C:\\Other\\Project".',
      agent: 'claude', route: 'direct', autonomy: 'full', architect: architectSplit(),
    }), 1);
    const final = await settled(h);
    const warning = final.log.find((entry) => entry.text.includes('outside the open project'));
    expect(warning).toBeDefined();
    // Read back as the task wrote it, and naming the open project it is not in.
    expect(warning!.text).toContain('C:\\Other\\Project');
    expect(warning!.text).toContain('C:\\Work\\App');
    // The Architect's plan prompt carries the same warning, with the cd instruction.
    expect(h.architectPrompts[0]).toContain('outside the open project');
    expect(h.architectPrompts[0]).toContain('must cd into it explicitly');
  });
});

