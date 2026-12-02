import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSettings, type AgentRunRequest, type BuildBrief, type RoleRun } from '@kai/contracts';
import { parsePlannerReply } from '../apps/desktop/src/main/build-planner';
import { sizedReviewer } from '../apps/desktop/src/main/build-review';
import { DesktopBuildWithMe } from '../apps/desktop/src/main/build-with-me-service';
import { featurePrompt, parseFeatureReply } from '../apps/desktop/src/main/feature-planner';
import { DesktopTaskQueue } from '../apps/desktop/src/main/task-queue';

vi.setConfig({ testTimeout: 60_000 });

const strong: RoleRun = { agent: 'claude', execution: 'api', route: 'direct', model: 'deepseek-v4-pro', apiConnection: { provider: 'deepseek', credentialId: 'provider.deepseek', model: 'deepseek-v4-pro' } };
const change = (file: string, lines: number) => ({ path: file, diff: ['--- a', '+++ b', ...Array.from({ length: lines }, (_, index) => `+line ${index}`)].join('\n') });

describe('a review sized to the change', () => {
  it('uses the cheaper model only for a small, ordinary change nobody has a remark about', () => {
    expect(sizedReviewer(strong, { diff: [change('src/format.js', 20)] }).apiConnection!.model).toBe('deepseek-flash');
    expect(sizedReviewer(strong, { diff: [change('src/format.js', 20), change('test/format.test.js', 20)] }).model).toBe('deepseek-flash');
    for (const evidence of [
      { diff: [change('src/format.js', 200)] },
      { diff: [change('a.js', 1), change('b.js', 1), change('c.js', 1)] },
      { diff: [change('src/auth/login.js', 3)] },
      { diff: [{ path: 'src/big.js', diff: '' }] },
      { diff: [] },
      { diff: [change('src/format.js', 2)], notes: ['The check already passed before the work was done.'] },
    ]) expect(sizedReviewer(strong, evidence)).toBe(strong);
  });

  it('leaves a command-line reviewer and a provider with no smaller model as they were', () => {
    const cli: RoleRun = { agent: 'codex', execution: 'cli', route: 'direct', model: 'big' };
    expect(sizedReviewer(cli, { diff: [change('a.js', 1)] })).toBe(cli);
  });
});

describe('drafting a feature list', () => {
  it('turns needs into the ids of earlier features, and never a circle', () => {
    const list = parseFeatureReply(`FEATURES_REPLY\n${JSON.stringify({ features: [
      { title: 'Structure', summary: 'The app starts.', needs: ['Boards'] },
      { title: 'Sign in', summary: 'People sign in.', needs: ['structure'] },
      { title: 'Boards', needs: ['Sign in', 'Nothing like this'] },
    ] })}\nEND_FEATURES_REPLY`);
    expect(list.map((feature) => feature.title)).toEqual(['Structure', 'Sign in', 'Boards']);
    expect(list[0]!.dependsOn).toEqual([]);
    expect(list[1]!.dependsOn).toEqual([list[0]!.id]);
    expect(list[2]!.dependsOn).toEqual([list[1]!.id]);
    expect(list[2]!.summary).toBe('');
    expect(() => parseFeatureReply('no idea')).toThrow('usable');
    expect(featurePrompt('A task board', ['Tests run with npm test'])).toContain('Tests run with npm test');
  });
});

describe('a Planner that remembers the project', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }))); });
  const temporary = async () => { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-memory-')); directories.push(directory); return directory; };
  const brief: BuildBrief = { title: 'Owner page', building: 'One page.', included: [], excluded: [], works: [] };
  const wrap = (value: unknown) => `BUILD_REPLY\n${JSON.stringify(value)}\nEND_BUILD_REPLY`;

  async function setup(replies: string[]) {
    const project = await temporary();
    const asked: AgentRunRequest[] = [];
    const queue = new DesktopTaskQueue(await temporary(), { auto: {} as never, createConversation: async () => ({ id: 'w' }) });
    let planners = 0;
    const service = new DesktopBuildWithMe(await temporary(), {
      settings: async () => ({ ...createDefaultSettings(), gatewayOwnHardware: true, gatewayAwayUrl: 'https://gateway.example/v1', gatewayCredentialId: 'g' }),
      projectRoot: async () => project,
      createConversation: async () => `plan${++planners}`,
      ask: async (request: AgentRunRequest) => { asked.push(request); return { status: 'completed' as const, output: replies.shift() ?? 'nothing' }; },
      cancel: () => undefined,
      queue,
    });
    const until = async (step: string) => {
      await vi.waitFor(async () => { const view = await service.read('p1'); expect([view.session?.step, view.session?.planning]).toEqual([step, null]); }, { timeout: 20_000 });
      return service.read('p1');
    };
    return { service, project, asked, until };
  }

  it('keeps what it noted, even after the work is put away, and tells it next time', async () => {
    const { service, asked, until } = await setup([wrap({ say: 'ok', questions: [], brief, notes: ['Tests run with npm test.', 42] }), wrap({ say: 'ok', questions: [], brief, notes: ['Tests run with npm test.'] }), wrap({ say: 'ok', questions: [], brief })]);
    await service.send({ projectId: 'p1', text: 'A page', mode: 'own', cloud: null }, 1);
    await until('brief');
    // A list with something that is not text in it is ignored, not a failed reply.
    await service.reset('p1');
    await service.send({ projectId: 'p1', text: 'Another', mode: 'own', cloud: null }, 1);
    await until('brief');
    await service.reset('p1');
    await service.send({ projectId: 'p1', text: 'A third', mode: 'own', cloud: null }, 1);
    await until('brief');
    expect(asked[1]!.prompt).not.toContain('What you noted');
    expect(asked[2]!.prompt).toContain('What you noted about this project earlier');
    expect(asked[2]!.prompt.match(/Tests run with npm test\./g)).toHaveLength(1);
  });

  it('asks once more when a check could pass with no work done, and keeps the better list', async () => {
    const weak = wrap({ say: 'One.', tasks: [{ title: 'Add it', instructions: 'Add the new page and its test as described in the brief.', files: ['src/a.js'], check: 'node --test test/old.test.js' }] });
    const better = wrap({ say: 'One.', tasks: [{ title: 'Add it', instructions: 'Add the new page and its test as described in the brief.', files: ['src/a.js', 'test/new.test.js'], check: 'node --test test/new.test.js' }] });
    const { service, project, asked, until } = await setup([wrap({ say: 'ok', questions: [], brief }), weak, better]);
    await fs.mkdir(path.join(project, 'test'), { recursive: true });
    await fs.writeFile(path.join(project, 'test', 'old.test.js'), '');
    await service.send({ projectId: 'p1', text: 'A page', mode: 'own', cloud: null }, 1);
    await until('brief');
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    const view = await until('tasks');
    expect(view.session!.tasks[0]).toMatchObject({ check: 'node --test test/new.test.js' });
    expect(view.session!.tasks[0]!.weakCheck).toBeUndefined();
    expect(asked[2]!.prompt).toContain('can pass before any work is done');
  });

  it('keeps the first list when the second cannot be used', async () => {
    const weak = wrap({ say: 'One.', tasks: [{ title: 'Add it', instructions: 'Add the new page and its test as described in the brief.', files: [], check: 'node --test test/old.test.js' }] });
    const { service, project, until } = await setup([wrap({ say: 'ok', questions: [], brief }), weak, 'sorry']);
    await fs.mkdir(path.join(project, 'test'), { recursive: true });
    await fs.writeFile(path.join(project, 'test', 'old.test.js'), '');
    await service.send({ projectId: 'p1', text: 'A page', mode: 'own', cloud: null }, 1);
    await until('brief');
    await service.approveBrief({ projectId: 'p1', brief }, 1);
    expect((await until('tasks')).session!.tasks[0]!.weakCheck).toBe(true);
  });

  it('reads notes in a reply as optional', () => {
    expect(parsePlannerReply(wrap({ say: 'ok', questions: [], brief, notes: 'not a list' }), 'brief').notes).toEqual([]);
  });
});
