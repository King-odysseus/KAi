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

  async function setup(replies: string[]) {
    const project = await temporary();
    const asked: AgentRunRequest[] = [];
    const worked: Array<Record<string, unknown>> = [];
    const auto = {
      start: vi.fn(async (input: unknown) => { worked.push(input as Record<string, unknown>); }),
      isRunning: () => false,
      status: () => ({ phase: 'finished', checkStatus: 'passing', message: 'Done', waitDetail: null }),
      stop: vi.fn(async () => null),
    };
    let conversations = 0;
    const queue = new DesktopTaskQueue(await temporary(), { auto: auto as never, createConversation: async () => ({ id: `work${++conversations}` }), pollMs: 5 });
    let planners = 0;
    const cancel = vi.fn();
    const ports = {
      settings: async () => settings(),
      projectRoot: async () => project,
      createConversation: async () => `plan${++planners}`,
      ask: vi.fn(async (request: AgentRunRequest) => { asked.push(request); return { status: 'completed' as const, output: replies.shift() ?? 'nothing' }; }),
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

  it('can be stopped while planning, ignoring the reply that arrives afterwards', async () => {
    const { service, ports, cancel } = await setup([]);
    let finish: (value: { status: 'completed'; output: string }) => void = () => undefined;
    ports.ask.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await service.send({ projectId: 'p1', text: 'An owner page', mode: 'own', cloud: null }, 1);
    await expect(service.send({ projectId: 'p1', text: 'again', mode: 'own', cloud: null }, 1)).rejects.toThrow('still working');
    await service.stop('p1');
    finish({ status: 'completed', output: agreed });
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
