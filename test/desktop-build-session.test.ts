import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDefaultSettings, parseIpcInput, type AgentRunRequest, type BuildBrief, type RoleTarget } from '@kai/contracts';
import { parsePlannerReply, plannerPrompt } from '../apps/desktop/src/main/build-planner';
import { DesktopBuildWithMe } from '../apps/desktop/src/main/build-with-me-service';
import { DesktopTaskQueue } from '../apps/desktop/src/main/task-queue';

// Many small files are written here; a loaded machine needs longer than the default.
vi.setConfig({ testTimeout: 60_000 });

const cloud: RoleTarget = { execution: 'api', api: { provider: 'deepseek', credentialId: 'provider.deepseek', model: 'cloud-model' } };
const settings = () => ({ ...createDefaultSettings(), gatewayOwnHardware: true, gatewayAwayUrl: 'https://gateway.example/v1', gatewayCredentialId: 'gateway-key' });
const brief: BuildBrief = { title: 'Owner page', building: 'One page for owners.', included: ['Workload'], excluded: ['Email'], works: ['Owners see it'] };
const wrap = (value: unknown) => `Here you go.\nBUILD_REPLY\n${JSON.stringify(value)}\nEND_BUILD_REPLY`;
const questions = wrap({ say: 'Two things first.', questions: [{ text: 'Who can open it?', options: ['Owners', 'Managers'] }], brief });
const agreed = wrap({ say: 'Here is the brief.', questions: [], brief });
const tasks = wrap({ say: 'Two tasks.', tasks: [
  { title: 'Add the field', instructions: 'Add it.', files: ['src/a.ts'], check: 'npm test' },
  { title: 'Show it', instructions: 'Show it.', files: ['src/b.ts'], check: 'npm test' },
] });

describe('the Planner’s replies', () => {
  it('puts an open question before any brief', () => {
    const reply = parsePlannerReply(questions, 'brief');
    expect(reply.questions).toHaveLength(1);
    expect(reply.brief).toBeNull();
  });

  it('forgives loose wrapping, and refuses a reply with nothing usable', () => {
    expect(parsePlannerReply('```json\n{"questions": [], "brief": {"title": "T", "building": "B",}}\n```', 'brief').brief).toMatchObject({ title: 'T', included: [] });
    expect(() => parsePlannerReply('I will think about it.', 'brief')).toThrow();
    expect(() => parsePlannerReply(wrap({ say: 'ok', questions: [], brief: null }), 'brief')).toThrow();
    expect(() => parsePlannerReply(wrap({ tasks: [{ title: 't', instructions: 'i', files: ['../outside'], check: 'c' }] }), 'tasks')).toThrow();
  });

  it('keeps the newest words and stays within what a run accepts', () => {
    const messages = Array.from({ length: 40 }, (_, index) => ({ id: `${index}`, role: 'you' as const, text: `message ${index} ${'x'.repeat(900)}`, createdAt: 'now' }));
    const prompt = plannerPrompt({ messages, brief }, 'tasks');
    expect(prompt.length).toBeLessThanOrEqual(20_000);
    expect(prompt).toContain('message 39 ');
    expect(prompt).not.toContain('message 0 ');
    expect(prompt).toContain('END_BUILD_REPLY');
  });
});

describe('Build with me', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });
  const temporary = async () => { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-build-')); directories.push(directory); return directory; };

  async function setup(replies: string[], gate?: (started: number) => Promise<void>) {
    const project = await temporary();
    const asked: AgentRunRequest[] = [];
    const worked: Array<Record<string, unknown>> = [];
    const auto = {
      start: vi.fn(async (input: unknown) => { worked.push(input as Record<string, unknown>); await gate?.(worked.length); }),
      isRunning: () => false,
      status: () => ({ phase: 'finished', checkStatus: 'passing', message: 'Done', waitDetail: null }),
      stop: vi.fn(async () => null),
    };
    let conversations = 0;
    const queue = new DesktopTaskQueue(await temporary(), { auto: auto as never, createConversation: async () => ({ id: `work${++conversations}` }), pollMs: 5 });
    let planners = 0;
    const cancel = vi.fn();
    const ask = vi.fn(async (request: AgentRunRequest) => { asked.push(request); return { status: 'completed' as const, output: replies.shift() ?? 'nothing' }; });
    // The delivery run uses its own approval-capable port in the app; here it shares the mock so the same requests are recorded.
    const run = vi.fn((request: AgentRunRequest) => ask(request));
    const ports = {
      settings: async () => settings(),
      projectRoot: async () => project,
      createConversation: async () => `plan${++planners}`,
      ask,
      run,
      // The delivery check reads the project's git facts; here there is no repo, so each test chooses what to say.
      deliveryFacts: vi.fn(async () => null),
      cancel,
      queue,
    };
    const store = await temporary();
    const service = new DesktopBuildWithMe(store, ports);
    const until = async (test: (view: Awaited<ReturnType<typeof service.read>>) => boolean) => {
      await vi.waitFor(async () => expect(test(await service.read('p1'))).toBe(true), { timeout: 20_000 });
      return service.read('p1');
    };
    return { service, ports, project, asked, worked, until, cancel, store };
  }

  it('goes from a request to a checked build, planning in the cloud and building on the gateway', async () => {
    const { service, asked, worked, project, until } = await setup([questions, agreed, tasks]);
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own-with-cloud', cloud }, 1);
    let view = await until((item) => item.session!.planning === null);
    expect(view.session).toMatchObject({ step: 'describe', questions: [{ text: 'Who can open it?' }], brief: null });
    expect(asked[0]).toMatchObject({ autonomy: 'plan', execution: 'api', apiConnection: { provider: 'deepseek' }, toolRoundLimit: 8 });
    expect(asked[0]!.prompt).toContain('no more than about six files');

    await service.send({ projectId: 'p1', text: 'Owners only', mode: 'own-with-cloud', cloud }, 1);
    view = await until((item) => item.session!.step === 'brief' && item.session!.planning === null);
    expect(asked[1]!.prompt).toContain('Owners only');

    await service.approveBrief({ projectId: 'p1', brief }, 1);
    view = await until((item) => item.session!.step === 'tasks' && item.session!.planning === null);
    expect(await fs.readFile(path.join(project, '.kai', 'brief.md'), 'utf8')).toContain('# Owner page');
    expect(view.session!.tasks).toHaveLength(2);

    await service.approveTasks({ projectId: 'p1', tasks: view.session!.tasks, mode: 'own-with-cloud', cloud, pace: 'between' }, 1);
    view = await until((item) => item.queue?.state === 'paused');
    expect(view.session!.step).toBe('build');
    expect(worked).toHaveLength(1);
    expect(worked[0]).toMatchObject({ apiConnection: { model: 'gateway/coding' }, autonomy: 'autoEdit', apiFallback: false, taskScope: { allowedFiles: ['src/a.ts'], checkCommand: 'npm test' } });
    expect(String(worked[0]!.prompt)).toContain('One page for owners.');
    expect(worked[0]).not.toHaveProperty('pauseBetween');
    expect(worked[0]).not.toHaveProperty('autoCommit');

    // Changed while paused: it goes down the rest of the list without stopping.
    await service.continue('p1', 1, 'through');
    view = await until((item) => item.queue?.state === 'finished');
    expect(view.session!.pace).toBe('through');
    // Full access chosen on the screen is what later tasks run with.
    await service.setPace('p1', 'through', 'full');
    expect((await service.read('p1')).queue!.settings.autonomy).toBe('full');
    expect(view.queue!.settings.pauseBetween).toBe(false);
    expect(view.session!.step).toBe('report');
    expect(worked).toHaveLength(2);
  });

  it('marks a check that runs only test files already there, and keeps the commit choice with the build', async () => {
    const planned = wrap({ say: 'Two.', tasks: [
      { title: 'Old file', instructions: 'i', files: [], check: 'node --test test/old.test.js' },
      { title: 'New file', instructions: 'i', files: [], check: 'node --test test/new.test.js' },
    ] });
    const { service, project, until } = await setup([agreed, planned]);
    await fs.mkdir(path.join(project, 'test'), { recursive: true });
    await fs.writeFile(path.join(project, 'test', 'old.test.js'), '');
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await until((item) => item.session!.planning === null);
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    const view = await until((item) => item.session!.step === 'tasks' && item.session!.planning === null);
    expect(view.session!.tasks.map((item) => item.weakCheck ?? false)).toEqual([true, false]);
    await service.approveTasks({ projectId: 'p1', tasks: view.session!.tasks, mode: 'own', cloud: null, pace: 'between', commit: 'auto' }, 1);
    const built = await until((item) => item.queue?.state === 'paused');
    expect(built.session!.commit).toBe('auto');
    expect(built.queue!.settings.autoCommit).toBe(true);
    await service.setPace('p1', 'between', undefined, 'ask');
    expect((await service.read('p1')).queue!.settings.autoCommit).toBe(false);
  });

  it('goes on with the helpers chosen on the screen, not the ones it was approved with', async () => {
    const { service, worked, until } = await setup([agreed, tasks]);
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await until((item) => item.session!.planning === null);
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    let view = await until((item) => item.session!.step === 'tasks' && item.session!.planning === null);
    await service.approveTasks({ projectId: 'p1', tasks: view.session!.tasks, mode: 'own', cloud: null, pace: 'between' }, 1);
    view = await until((item) => item.queue?.state === 'paused');
    expect(view.queue!.settings.rescue).toBeNull();
    // The gateway's other model reads the coder's work, and the coder stands in when it cannot.
    expect(view.queue!.settings).toMatchObject({ reviewer: { apiConnection: { model: 'gateway/general' } }, backupReviewer: { apiConnection: { model: 'gateway/coding' } }, takeoverReviewer: null });

    await service.continue('p1', 1, 'through', { mode: 'own-with-cloud', cloud, maxHelpUsd: 3 });
    view = await until((item) => item.queue?.state === 'finished');
    expect(view.session).toMatchObject({ mode: 'own-with-cloud', maxHelpUsd: 3 });
    expect(view.queue!.settings).toMatchObject({ rescue: { apiConnection: { model: 'cloud-model' } }, reviewer: { apiConnection: { model: 'cloud-model' } }, maxHelpUsd: 3 });
    expect(view.queue!.settings).toMatchObject({ backupReviewer: null, takeoverReviewer: { apiConnection: { model: 'gateway/general' } } });
    // The Worker stays on your own hardware.
    expect(worked.at(-1)).toMatchObject({ apiConnection: { model: 'gateway/coding' } });
  });

  it('sends nothing to the cloud on the gateway-only setting', async () => {
    const { service, asked, worked, until } = await setup([agreed, tasks]);
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud }, 1);
    await until((item) => item.session!.planning === null);
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    const view = await until((item) => item.session!.step === 'tasks' && item.session!.planning === null);
    await service.approveTasks({ projectId: 'p1', tasks: view.session!.tasks, mode: 'own', cloud, pace: 'through' }, 1);
    await until((item) => item.queue?.state === 'finished');
    for (const request of [...asked, ...worked as unknown as AgentRunRequest[]]) {
      expect(request.apiConnection).toMatchObject({ provider: 'openai-compatible', credentialId: 'gateway-key' });
    }
  });

  it('asks once more for a reply it cannot read, then says what went wrong', async () => {
    const { service, asked, until } = await setup(['not json', agreed]);
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await until((item) => item.session!.step === 'brief');
    expect(asked).toHaveLength(2);
    expect(asked[1]!.prompt).toContain('could not be used');
    await service.send({ projectId: 'p1', text: 'Change it', mode: 'own', cloud: null }, 1);
    const view = await until((item) => item.session!.planning === null);
    expect(view.session).toMatchObject({ step: 'brief', brief: { title: 'Owner page' } });
    expect(view.session!.error).toBeTruthy();
  });

  const reading = (intent: Record<string, unknown>) => ({ status: 'completed' as const, output: `<<KAI_MESSAGE>> ${JSON.stringify(intent)}` });
  /** Answers message readings from `intents`, in order, and lets every other ask through to the original mock. */
  function readWith(ports: { ask: ReturnType<typeof vi.fn> }, intents: Array<Record<string, unknown>>) {
    const original = ports.ask.getMockImplementation()!;
    const queued = [...intents];
    ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return reading(queued.shift() ?? { intent: 'question', reply: 'It is working.' });
      return original(request);
    });
  }

  it('answers a question typed while the Planner works, without restarting the plan', async () => {
    const { service, ports, asked, until } = await setup([questions, agreed]);
    let release = () => {};
    const original = ports.ask.getMockImplementation()!;
    ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return reading({ intent: 'question', reply: 'The Planner is reading the project now.' });
      const pending = original(request);
      await new Promise<void>((resolve) => { release = resolve; });
      return pending;
    });
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(1));
    const view = await service.send({ projectId: 'p1', text: 'what are you doing?', mode: 'own', cloud: null }, 1);
    release();
    const done = await until((item) => item.session!.planning === null && item.session!.step === 'describe');
    // The question was answered in the conversation; the plan was not restarted over it.
    expect(view.session!.messages.some((message) => message.role === 'kai' && message.text === 'The Planner is reading the project now.')).toBe(true);
    expect(done.session!.messages.some((message) => message.role === 'you' && message.text === 'what are you doing?')).toBe(true);
    expect(done.session!.questions).toEqual([{ text: 'Who can open it?', options: ['Owners', 'Managers'] }]);
    expect(done.session!.error).toBeNull();
    expect(asked.filter((request) => !request.prompt.includes('<<KAI_MESSAGE>>'))).toHaveLength(1);
  });

  it('keeps an answer or correction typed while the Planner works for the next planning round', async () => {
    const { service, ports, asked, until } = await setup([agreed, agreed]);
    let release = () => {};
    const original = ports.ask.getMockImplementation()!;
    let gated = true;
    ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return reading({ intent: 'correction', guidance: 'Keep the login simple.', reply: 'Noted as a correction.' });
      const pending = original(request);
      if (gated) { gated = false; await new Promise<void>((resolve) => { release = resolve; }); }
      return pending;
    });
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(1));
    await service.send({ projectId: 'p1', text: 'keep the login simple', mode: 'own', cloud: null }, 1);
    release();
    await until((item) => item.session!.planning === null && item.session!.step === 'brief');
    // The correction is kept with the work, and reaches the Planner's next round without a run of its own.
    await service.send({ projectId: 'p1', text: 'Owners only', mode: 'own', cloud: null }, 1);
    const done = await until((item) => item.session!.planning === null && item.session!.step === 'brief' && item.session!.brief !== null);
    expect(done.session!.brief).toMatchObject({ title: 'Owner page' });
    expect(done.session!.messages.some((message) => message.text.includes('Kept with the work: Keep the login simple.'))).toBe(true);
    expect(asked.filter((request) => !request.prompt.includes('<<KAI_MESSAGE>>'))).toHaveLength(2);
    // The round that followed the correction carries it to the Planner.
    const afterCorrection = asked.filter((request) => !request.prompt.includes('<<KAI_MESSAGE>>')).at(-1)!;
    expect(afterCorrection.prompt).toContain('Keep the login simple.');
  });

  it('stops the Planner when a typed message says stop', async () => {
    const { service, ports, cancel } = await setup([]);
    let release = () => {};
    const original = ports.ask.getMockImplementation()!;
    ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return reading({ intent: 'stop' });
      const pending = original(request);
      await new Promise<void>((resolve) => { release = resolve; });
      return pending;
    });
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await vi.waitFor(() => expect(ports.ask).toHaveBeenCalled());
    const view = await service.send({ projectId: 'p1', text: 'stop now', mode: 'own', cloud: null }, 1);
    expect(view.session).toMatchObject({ planning: null, error: 'Stopped by you.' });
    expect(cancel).toHaveBeenCalledWith('plan1');
    release();
  });

  it('reads a message typed during the build without restarting it, and closes honestly when it ends', async () => {
    let releaseBuild = () => {};
    const { service, ports, worked, until } = await setup([agreed, tasks], async (started) => {
      if (started !== 1) return;
      await new Promise<void>((resolve) => { releaseBuild = resolve; });
    });
    readWith(ports, [
      { intent: 'correction', guidance: 'Keep the login simple.', reply: 'Kept for the tasks after this one.' },
      { intent: 'question', reply: 'The build is working through the task list.' },
    ]);
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await until((item) => item.session!.step === 'brief');
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    await until((item) => item.session!.step === 'tasks');
    await service.approveTasks({ projectId: 'p1', tasks: (await service.read('p1')).session!.tasks, mode: 'own', cloud: null, pace: 'between' }, 1);
    await until((item) => item.queue?.state === 'running');
    expect(worked).toHaveLength(1);
    // A correction typed while the build runs is kept for the next tasks; the running build is not restarted.
    const during = await service.send({ projectId: 'p1', text: 'keep the login simple', mode: 'own', cloud: null }, 1);
    expect(worked).toHaveLength(1);
    expect(during.session!.queuedMessages).toHaveLength(1);
    expect(during.session!.messages.some((message) => message.role === 'kai' && message.text === 'Kept for the tasks after this one.')).toBe(true);
    releaseBuild();
    await until((item) => item.queue?.state === 'paused');
    await service.continue('p1', 1, 'through');
    await until((item) => item.queue?.state === 'finished');
    const done = await service.read('p1');
    const closing = done.session!.messages.filter((message) => message.id.startsWith('build_closing_'));
    expect(closing).toHaveLength(1);
    expect(closing[0]!.text).toContain('2 of 2 tasks passed');
    // The closing is said once, however many times the screen looks.
    await service.read('p1');
    expect((await service.read('p1')).session!.messages.filter((message) => message.id.startsWith('build_closing_'))).toHaveLength(1);
  });

  it('acts on words kept during the build once it has finished, without repeating them', async () => {
    let releaseBuild = () => {};
    // The task list fixture trips the size checks, so the Planner asks once to revise it; that round gets the junk reply.
    const h = await setup([agreed, tasks, 'not a task list', agreed], async (started) => {
      if (started !== 1) return;
      await new Promise<void>((resolve) => { releaseBuild = resolve; });
    });
    readWith(h.ports, [
      { intent: 'correction', guidance: 'Keep the login simple.', reply: 'Kept for the work.' },
      { intent: 'new-work', guidance: 'Keep the login simple.', reply: 'Noted as new work.' },
    ]);
    await h.service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await h.until((item) => item.session!.step === 'brief');
    await h.service.approveBrief({ projectId: 'p1', brief }, 1);
    await h.until((item) => item.session!.step === 'tasks');
    await h.service.approveTasks({ projectId: 'p1', tasks: (await h.service.read('p1')).session!.tasks, mode: 'own', cloud: null, pace: 'between' }, 1);
    await h.until((item) => item.queue?.state === 'running');
    await h.service.send({ projectId: 'p1', text: 'keep the login simple', mode: 'own', cloud: null }, 1);
    expect((await h.service.read('p1')).session!.queuedMessages).toHaveLength(1);
    releaseBuild();
    await h.until((item) => item.queue?.state === 'paused');
    // A paused build keeps the words: the person can still carry on with it.
    expect((await h.service.read('p1')).session!.queuedMessages).toHaveLength(1);
    await h.service.continue('p1', 1, 'through');
    await h.until((item) => item.queue?.state === 'finished');
    // Once it has finished the kept words are read and the new work is planned, in their own words.
    const done = await h.until((item) => item.session!.queuedMessages.length === 0 && item.session!.planning === null && item.session!.step === 'brief');
    expect(done.session!.messages.filter((message) => message.role === 'you' && message.text === 'keep the login simple')).toHaveLength(1);
    // The acknowledgement given when it was typed is still there, once.
    expect(done.session!.messages.filter((message) => message.role === 'kai' && message.text === 'Kept for the work.')).toHaveLength(1);
    const planner = h.ports.ask.mock.calls.map(([request]) => request as AgentRunRequest).filter((request) => !request.prompt.includes('<<KAI_MESSAGE>>')).at(-1)!;
    expect(planner.prompt).toContain('keep the login simple');
  });

  /** Drives a build to a finished report without any intervention, for the settled-conversation tests below. */
  async function finishedBuild(setupResult: Awaited<ReturnType<typeof setup>>) {
    const { service, ports, until } = setupResult;
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await until((item) => item.session!.step === 'brief' && item.session!.planning === null);
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    await until((item) => item.session!.step === 'tasks' && item.session!.planning === null);
    await service.approveTasks({ projectId: 'p1', tasks: (await service.read('p1')).session!.tasks, mode: 'own', cloud: null, pace: 'through' }, 1);
    const view = await until((item) => item.queue?.state === 'finished');
    expect(view.session!.step).toBe('report');
    return ports.ask.mock.calls.length;
  }

  it('answers a question after a build settled and starts nothing', async () => {
    const h = await setup([agreed, tasks]);
    const before = await finishedBuild(h);
    readWith(h.ports, [{ intent: 'question', reply: 'It built the owner page; 2 of 2 tasks passed.' }]);
    const view = await h.service.send({ projectId: 'p1', text: 'what did the build do?', mode: 'own', cloud: null }, 1);
    expect(view.session!.messages.some((message) => message.role === 'you' && message.text === 'what did the build do?')).toBe(true);
    expect(view.session!.messages.some((message) => message.role === 'kai' && message.text === 'It built the owner page; 2 of 2 tasks passed.')).toBe(true);
    expect(view.session!.step).toBe('report');
    expect(view.session!.planning).toBeNull();
    // No Planner round and no other run: only the one reading happened.
    expect(h.ports.ask.mock.calls.length).toBe(before + 1);
    expect(h.ports.ask.mock.calls.filter(([request]) => !(request as AgentRunRequest).prompt.includes('<<KAI_MESSAGE>>'))).toHaveLength(before);
  });

  it('starts a delivery run for "commit push and rebuild" after a settled build, not a plan', async () => {
    // The task list fixture trips the size checks, so the Planner asks once to revise it; that round gets the junk reply.
    const h = await setup([agreed, tasks, 'not a task list', 'Committed 3 files, pushed to origin, the build passed.']);
    const before = await finishedBuild(h);
    const titles: string[] = [];
    const create = h.ports.createConversation;
    h.ports.createConversation = async (projectId: string, title: string) => { titles.push(title); return create(projectId, title); };
    readWith(h.ports, [{ intent: 'delivery', guidance: 'commit all changes, push, then run the build', reply: 'On it.' }]);
    // The delivery reply lands just after the send returns, so the view is seen while the run is claimed.
    const wrapped = h.ports.ask.getMockImplementation()!;
    h.ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      const result = await wrapped(request);
      if (!request.prompt.includes('<<KAI_MESSAGE>>')) await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    });
    const view = await h.service.send({ projectId: 'p1', text: 'commit push and rebuild', mode: 'own', cloud: null }, 1);
    expect(view.session!.planning).toBeTruthy();
    const done = await h.until((item) => item.session!.planning === null);
    // The delivery run is its own ask, in its own "Delivery:" conversation, on the worker with ask access.
    expect(titles.some((title) => title.startsWith('Delivery:'))).toBe(true);
    // It uses the approval-capable port, not the read-only Planner call.
    expect(h.ports.run).toHaveBeenCalledTimes(1);
    const delivery = h.ports.ask.mock.calls.slice(before + 1).map(([request]) => request as AgentRunRequest);
    expect(delivery).toHaveLength(1);
    expect(delivery[0]!.autonomy).toBe('ask');
    expect(delivery[0]!.prompt).toContain('commit push and rebuild');
    expect(delivery[0]!.prompt).toContain('do not change source code');
    // The run closes with its own words, and no planning round was started over the build.
    expect(done.session!.messages.some((message) => message.role === 'kai' && message.text === 'Committed 3 files, pushed to origin, the build passed.')).toBe(true);
    expect(done.session!.step).toBe('report');
    expect(done.session!.brief).toMatchObject({ title: 'Owner page' });
  });

  it('remembers a delivery that worked and gives the next one what worked before', async () => {
    const h = await setup([agreed, tasks, 'not a task list', 'I ran `npm run dist` and it passed.', 'Committed and pushed again.']);
    await finishedBuild(h);
    readWith(h.ports, [{ intent: 'delivery', guidance: 'commit and push', reply: 'On it.' }, { intent: 'delivery', guidance: 'rebuild the app', reply: 'On it.' }]);
    // The facts say the claim stands, so the first run counts as a delivery that worked.
    h.ports.deliveryFacts.mockImplementation(async () => ({ head: 'def456', dirty: 0, ahead: 0, upstream: true }));
    await h.service.send({ projectId: 'p1', text: 'commit push and rebuild', mode: 'own', cloud: null }, 1);
    const first = await h.until((item) => item.session!.planning === null);
    expect(first.session!.messages.some((message) => message.role === 'kai' && message.text === 'I ran `npm run dist` and it passed.')).toBe(true);
    await h.service.send({ projectId: 'p1', text: 'rebuild the app', mode: 'own', cloud: null }, 1);
    const second = await h.until((item) => item.session!.planning === null);
    expect(second.session!.messages.some((message) => message.role === 'kai' && message.text === 'Committed and pushed again.')).toBe(true);
    // The second delivery prompt carries the note the first run saved.
    const delivery = h.ports.run.mock.calls.map(([request]) => (request as AgentRunRequest).prompt).filter((prompt) => prompt.includes('rebuild the app'))[0]!;
    expect(delivery).toContain("What worked for this project's deliveries before (reuse these commands when they fit the request):");
    expect(delivery).toContain('- Delivery that worked: "commit push and rebuild" -> npm run dist');
  });

  it('says plainly when a delivery run claimed a commit the git facts do not show', async () => {
    const h = await setup([agreed, tasks, 'not a task list', 'Committed and pushed.']);
    await finishedBuild(h);
    readWith(h.ports, [{ intent: 'delivery', guidance: 'commit and push', reply: 'On it.' }]);
    // The same head before and after, with files still changed: the run said it committed, but the repo shows no new commit.
    const facts = { head: 'abc123', dirty: 2, ahead: 0, upstream: true };
    h.ports.deliveryFacts.mockImplementation(async () => facts);
    await h.service.send({ projectId: 'p1', text: 'commit push and rebuild', mode: 'own', cloud: null }, 1);
    const done = await h.until((item) => item.session!.planning === null);
    expect(h.ports.run).toHaveBeenCalledTimes(1);
    const closing = done.session!.messages.filter((message) => message.role === 'kai' && message.text.includes('no new commit'));
    expect(closing).toHaveLength(1);
    // The closing says what KAI's own check found, and quotes the run's claim instead of repeating it as done.
    expect(closing[0]!.text).not.toBe('Committed and pushed.');
    expect(closing[0]!.text).toContain('The run reported it was done');
    expect(closing[0]!.text).toContain("KAI's own check found no new commit");
    expect(closing[0]!.text).toContain('2 changed file(s) are still uncommitted');
    expect(closing[0]!.text).toContain('What the run said: Committed and pushed.');
    expect(done.session!.step).toBe('report');
  });

  it('still starts a planning round for new work after a settled build', async () => {
    const h = await setup([agreed, tasks, 'not a task list', agreed]);
    await finishedBuild(h);
    readWith(h.ports, [{ intent: 'new-work', guidance: 'add a printable view' }]);
    await h.service.send({ projectId: 'p1', text: 'add a printable view', mode: 'own', cloud: null }, 1);
    const done = await h.until((item) => item.session!.planning === null && item.session!.step === 'brief');
    expect(done.session!.brief).toMatchObject({ title: 'Owner page' });
    const planner = h.ports.ask.mock.calls.map(([request]) => request as AgentRunRequest).filter((request) => !request.prompt.includes('<<KAI_MESSAGE>>')).at(-1)!;
    expect(planner.prompt).toContain('add a printable view');
  });

  it('keeps an unreadable settled message and starts nothing', async () => {
    const h = await setup([agreed, tasks]);
    const before = await finishedBuild(h);
    h.ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return { status: 'completed' as const, output: 'I am not sure what to say.' };
      return { status: 'completed' as const, output: 'nothing' };
    });
    const view = await h.service.send({ projectId: 'p1', text: 'do the thing', mode: 'own', cloud: null }, 1);
    expect(view.session!.messages.some((message) => message.role === 'you' && message.text === 'do the thing')).toBe(true);
    expect(view.session!.messages.some((message) => message.role === 'kai' && message.text.includes('could not work out'))).toBe(true);
    expect(view.session!.planning).toBeNull();
    expect(view.session!.step).toBe('report');
    // Two reading attempts, and nothing else: no Planner round, no delivery run.
    expect(h.ports.ask.mock.calls.length).toBe(before + 2);
  });

  it('reads a settled message on the Worker model when the Planner’s replies could not be used', async () => {
    const h = await setup([agreed, tasks]);
    const before = await finishedBuild(h);
    const titles: string[] = [];
    const create = h.ports.createConversation;
    h.ports.createConversation = async (projectId: string, title: string) => { titles.push(title); return create(projectId, title); };
    // The Planner’s two replies are junk; the Worker’s one reading is a question, answered without starting anything.
    readWith(h.ports, [{ intent: 'question', reply: 'The Worker read the question.' }]);
    const original = h.ports.ask.getMockImplementation()!;
    h.ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>') && (request.apiConnection as { provider?: string } | undefined)?.provider === 'deepseek') return { status: 'completed' as const, output: 'I am not sure what to say.' };
      return original(request);
    });
    const view = await h.service.send({ projectId: 'p1', text: 'what did the build do?', mode: 'own-with-cloud', cloud }, 1);
    expect(view.session!.messages.some((message) => message.role === 'you' && message.text === 'what did the build do?')).toBe(true);
    expect(view.session!.messages.some((message) => message.role === 'kai' && message.text === 'The Worker read the question.')).toBe(true);
    expect(view.session!.messages.some((message) => message.text.includes('could not work out'))).toBe(false);
    expect(view.session!.planning).toBeNull();
    expect(view.session!.step).toBe('report');
    // Three reading attempts: two on the Planner (cloud), one on the Worker (own hardware), in its own "Read:" conversation.
    expect(h.ports.ask.mock.calls.length).toBe(before + 3);
    const readings = h.ports.ask.mock.calls.slice(before).map(([request]) => request as AgentRunRequest);
    expect(readings).toHaveLength(3);
    expect(readings.every((request) => request.autonomy === 'plan' && request.freshSession === true && request.toolRoundLimit === 1)).toBe(true);
    expect(readings[0]!.apiConnection).toMatchObject({ provider: 'deepseek' });
    expect(readings[2]!.apiConnection).not.toMatchObject({ provider: 'deepseek' });
    expect(titles.some((title) => title.startsWith('Read:'))).toBe(true);
  });

  it('cancels a delivery run when stopped, and leaves no closing', async () => {
    const h = await setup([agreed, tasks]);
    const before = await finishedBuild(h);
    readWith(h.ports, [{ intent: 'delivery', guidance: 'commit and push', reply: 'On it.' }]);
    const original = h.ports.ask.getMockImplementation()!;
    h.ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return original(request);
      // The delivery run hangs until the person stops it.
      return new Promise(() => undefined);
    });
    const view = await h.service.send({ projectId: 'p1', text: 'commit and push', mode: 'own', cloud: null }, 1);
    expect(view.session!.planning).toBeTruthy();
    expect(h.ports.run).toHaveBeenCalledTimes(1);
    await h.service.stop('p1');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.cancel).toHaveBeenCalledWith(view.session!.planning);
    const after = await h.service.read('p1');
    expect(after.session!.planning).toBeNull();
    expect(after.session!.messages.some((message) => message.role === 'kai' && message.text.includes('Committed'))).toBe(false);
    expect(h.ports.ask.mock.calls.length).toBe(before + 2);
  });

  it('can be stopped while planning, ignoring the reply that arrives afterwards', async () => {
    const { service, ports, cancel } = await setup([]);
    // The Planner's own call hangs until it is told to finish; a message read beside it gets a reading at once.
    let finish: (value: { status: 'completed'; output: string }) => void = () => undefined;
    ports.ask.mockImplementation(async (request: AgentRunRequest) => {
      if (request.prompt.includes('<<KAI_MESSAGE>>')) return { status: 'completed' as const, output: `<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'answer', carryOn: true })}` };
      return new Promise<{ status: 'completed'; output: string }>((resolve) => { finish = resolve; });
    });
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    // A message typed while the Planner works is read beside it, not refused: it waits for the reading to land.
    const reading = service.send({ projectId: 'p1', text: 'again', mode: 'own', cloud: null }, 1);
    await vi.waitFor(() => expect(ports.ask).toHaveBeenCalledTimes(2));
    await service.stop('p1');
    finish({ status: 'completed', output: agreed });
    await reading;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(cancel).toHaveBeenCalledWith('plan1');
    expect((await service.read('p1')).session).toMatchObject({ brief: null, planning: null, error: 'Stopped by you.' });
  });

  it('says so when KAI closed while planning, and refuses a mode it cannot honour', async () => {
    const { service, ports, store } = await setup([]);
    ports.ask.mockImplementation(() => new Promise(() => undefined));
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    const reopened = new DesktopBuildWithMe(store, ports);
    expect((await reopened.read('p1')).session?.error).toContain('KAI closed');
    await reopened.reset('p1');
    expect(await reopened.read('p1')).toEqual({ session: null, queue: null });
    await expect(reopened.send({ projectId: 'p1', text: 'x', mode: 'cloud', cloud: null }, 1)).rejects.toThrow('cloud');
  });

  it('accepts only what the screen is meant to send', () => {
    expect(() => parseIpcInput('build:send', { projectId: 'p', text: 'x', mode: 'own', cloud: null, folder: 'x' })).toThrow();
    expect(() => parseIpcInput('build:approve-tasks', { projectId: 'p', tasks: [], mode: 'own', cloud: null, pace: 'between' })).toThrow();
  });
});
