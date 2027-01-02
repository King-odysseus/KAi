import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedFileStatuses, codeWriterStatusSchema, type CodeWriterChoice, type PersistedEvent, type WriterTaskView } from '../packages/contracts/src';
import { interleaveRun, withoutFollowUps } from '../apps/desktop/src/renderer/src/transcript-order';
import { groupWriterTasks } from '../apps/desktop/src/renderer/src/components/CodeWriterCard';
import { verificationOverview, VerificationStore, recordVerification } from '../apps/desktop/src/main/verification';
import { buildAgentArgs } from '../apps/desktop/src/main/agent-runtime';
import { createProjectCheckpoint, diffFromCheckpoint, restoreCheckpointFile, textDiffFileFromCheckpoint } from '../apps/desktop/src/main/checkpoints';
import { CodeWriterService, filesWritten, judgeCheck, placeMarkers, projectChecks, type CodeWriterPorts } from '../apps/desktop/src/main/code-writer';
import { runCliWriter } from '../apps/desktop/src/main/code-writer-cli';
import { CodeWriterStore } from '../apps/desktop/src/main/code-writer-store';
import { withoutWriterTools } from '../apps/desktop/src/main/direct-provider-runtime';
import { startTerminalMcpHost } from '../apps/desktop/src/main/terminal-mcp-host';
import type { AgentTerminal } from '../apps/desktop/src/main/agent-terminal';
import type { RecordedCheck } from '../apps/desktop/src/main/verification';
import { codeWriterFor, writerModelOptions, writerOptions } from '../apps/desktop/src/renderer/src/code-writer-choice';

const gateway = { connection: { provider: 'custom', credentialId: 'gw', model: 'coding' }, label: 'My gateway' } as CodeWriterChoice['target'];
const deepseek = { connection: { provider: 'deepseek', credentialId: 'ds', model: 'deepseek-chat' }, label: 'DeepSeek' } as CodeWriterChoice['target'];
const recorded = (exitCode: number, output = '', timedOut = false): RecordedCheck => ({ command: 'npm test', source: 'user', exitCode, startedAt: new Date(), durationMs: 1, output, ...(timedOut ? { timedOut } : {}) });
const wrote = (file: string, tokens = 100): PersistedEvent[] => [
  { type: 'tool.call', name: 'write_file', status: 'completed', input: { path: file } },
  { type: 'cost.update', inputTokens: tokens, outputTokens: 0 },
] as unknown as PersistedEvent[];

// Every test makes a Git repository, which is slow on Windows when other suites are running.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let folder = '';
let root = '';
beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-cw-'));
  root = path.join(folder, 'project');
  await fs.mkdir(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init'); git('config', 'user.email', 'a@b.c'); git('config', 'user.name', 'T'); git('config', 'core.autocrlf', 'false');
  await fs.writeFile(path.join(root, 'app.txt'), 'one\n');
  git('add', '.'); git('commit', '-m', 'start');
  // Never committed: git alone could not bring this back.
  await fs.writeFile(path.join(root, 'draft.txt'), 'draft\n');
});
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 }); });

interface Setup { write?: CodeWriterPorts['write']; runCheck?: CodeWriterPorts['runCheck']; checks?: boolean; waitMs?: number; answerMs?: number; asked?: string[] }
function service(setup: Setup = {}): CodeWriterService {
  return new CodeWriterService({
    store: new CodeWriterStore(path.join(folder, 'memory')),
    write: setup.write ?? (async () => { await fs.writeFile(path.join(root, 'app.txt'), 'one\ntwo\n'); return { ok: true, report: 'Added two.', events: wrote('app.txt') }; }),
    checkpoint: createProjectCheckpoint, changes: diffFromCheckpoint, diff: textDiffFileFromCheckpoint, restore: restoreCheckpointFile,
    checks: async () => (setup.checks === false ? [] : [{ name: 'tests', command: 'npm test' }]),
    runCheck: setup.runCheck ?? (async () => recorded(0)),
    announce: () => undefined,
    needsPerson: (_conversation, question) => { setup.asked?.push(question); },
    ...(setup.waitMs ? { waitMs: setup.waitMs } : {}), ...(setup.answerMs ? { answerMs: setup.answerMs } : {}),
  });
}
async function open(writer: CodeWriterService, change: Partial<Parameters<CodeWriterService['open']>[0]> = {}): Promise<string> {
  const opened = await writer.open({ conversationId: 'c1', projectId: 'p1', root, autonomy: 'autoEdit', choice: { mode: 'on', target: gateway, backup: deepseek }, mainLabel: 'Claude', unattended: false, ...change });
  if ('refused' in opened) throw new Error(opened.refused);
  return opened.key;
}
const form = (job_key: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  job_key, goal: 'Add a second line saying two to the end of app.txt', kind: 'logic', files: ['app.txt'],
  must_not_change: 'The first line', done_when: ['app.txt has two lines'], ...more,
});
const until = async (ready: () => Promise<boolean>): Promise<void> => {
  for (let index = 0; index < 1_500; index += 1) { if (await ready()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
  throw new Error('It never happened.');
};

describe('the hand-off form', () => {
  it('refuses a vague form, a path outside the project and an unknown key before anything runs', async () => {
    let started = 0;
    const writer = service({ write: async () => { started += 1; return { ok: true, report: '', events: [] }; } });
    const key = await open(writer);
    await expect(writer.hand(form(key, { goal: 'Fix the page' }))).rejects.toThrow(/too short/);
    await expect(writer.hand(form(key, { done_when: ['works'] }))).rejects.toThrow(/can be checked/);
    await expect(writer.hand(form(key, { files: ['../other.txt'] }))).rejects.toThrow(/inside the project/);
    await expect(writer.hand(form(key, { files: undefined }))).rejects.toThrow(/files/);
    await expect(writer.hand(form('job_other'))).rejects.toThrow(/not open/);
    expect(started).toBe(0);
  });
  it('is not used where the person has not allowed editing', async () => {
    expect(await service().open({ conversationId: 'c1', projectId: 'p1', root, autonomy: 'ask', choice: { mode: 'on', target: gateway }, mainLabel: 'Claude', unattended: false })).toHaveProperty('refused');
  });
});

describe('checks', () => {
  it('gives the main model the changes and the real results', async () => {
    const writer = service();
    const answer = await writer.hand(form(await open(writer)));
    expect(answer).toMatchObject({ status: 'done', files: ['app.txt +1 -0'], checks: ['tests: passed'], writer_said: 'Added two.' });
    expect(String(answer.changes)).toContain('+two');
    expect(codeWriterStatusSchema.safeParse(await writer.status('c1', 'p1')).success).toBe(true);
  });
  it('sends a failed check back to the writer first, twice at most', async () => {
    const prompts: string[] = [];
    let turns = 0;
    // Every turn leaves the file different from how any earlier one did.
    const write: CodeWriterPorts['write'] = async ({ prompt }) => { prompts.push(prompt); turns += 1; await fs.writeFile(path.join(root, 'app.txt'), `one\n${turns}\n`); return { ok: true, report: '', events: wrote('app.txt') }; };
    let runs = 0;
    const fixes = service({ write, runCheck: async () => { runs += 1; return runs === 2 ? recorded(1, 'expected two') : recorded(0); } });
    expect(await fixes.hand(form(await open(fixes)))).toMatchObject({ status: 'done', fixed_its_own_checks: 1, checks: ['tests: passed'] });
    expect(prompts[1]).toContain('expected two');

    prompts.length = 0; let first = true;
    const stuck = service({ write, runCheck: async () => { if (first) { first = false; return recorded(0); } return recorded(1, 'still broken'); } });
    const answer = await stuck.hand(form(await open(stuck, { projectId: 'p2' })));
    expect(prompts).toHaveLength(3);
    expect(answer).toMatchObject({ checks: ['tests: failed'], fixed_its_own_checks: 2 });
    expect(String(answer.failing_output)).toContain('still broken');
  });
  it('does not blame the writer for what failed before', () => {
    expect(judgeCheck(recorded(1, 'Tests  2 failed | 5 passed'), recorded(1, 'Tests  2 failed | 5 passed'))).toBe('already-failing');
    expect(judgeCheck(recorded(1, 'Tests  2 failed | 5 passed'), recorded(1, 'Tests  3 failed | 4 passed'))).toBe('failed');
    expect(judgeCheck(recorded(0), recorded(1))).toBe('failed');
    expect(judgeCheck(recorded(0), recorded(1, '', true))).toBe('too-slow');
  });
  it('finds a project\'s typecheck and tests', async () => {
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc' } }));
    expect((await projectChecks(root, async () => 'npm test')).map((check) => check.command)).toEqual(['npm run typecheck', 'npm test']);
  });
});

describe('checks that follow the files', () => {
  const part = async (): Promise<void> => {
    await fs.mkdir(path.join(root, 'frontend', 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'frontend', 'package.json'), JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' } }));
  };
  it('also runs the checks of the folder the files are in, such as a React app beside a Python one', async () => {
    await part();
    const python = async (): Promise<string> => 'python -m pytest';
    expect((await projectChecks(root, python, ['frontend/src/App.jsx'])).map((check) => check.command)).toEqual(['python -m pytest', 'npm --prefix frontend run build']);
    expect((await projectChecks(root, python, ['accounts/api.py'])).map((check) => check.command)).toEqual(['python -m pytest']);
  });
  it('records a failed check last, so a later pass cannot hide it', async () => {
    const recordedOrder: string[] = [];
    let turn = 0;
    const writer = new CodeWriterService({
      store: new CodeWriterStore(path.join(folder, 'memory')),
      write: async () => { turn += 1; await fs.writeFile(path.join(root, 'app.txt'), `${turn}\n`); return { ok: true, report: '', events: wrote('app.txt') }; },
      checkpoint: createProjectCheckpoint, changes: diffFromCheckpoint, diff: textDiffFileFromCheckpoint, restore: restoreCheckpointFile,
      checks: async () => [{ name: 'a', command: 'a' }, { name: 'b', command: 'b' }],
      runCheck: async (_root, command) => ({ ...recorded(command === 'a' && turn > 0 ? 1 : 0), command }),
      record: async (_project, _root, check) => { recordedOrder.push(check.command); },
      announce: () => undefined, needsPerson: () => undefined,
    });
    await writer.hand(form(await open(writer)));
    expect(recordedOrder.slice(-2)).toEqual(['b', 'a']);
  });
  it('keeps committed work checked, and does not count notes against it', async () => {
    const store = new VerificationStore(path.join(folder, 'checks'));
    await fs.writeFile(path.join(root, 'app.txt'), 'two\n');
    await recordVerification(store, 'p1', root, recorded(0));
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=T', 'commit', '-am', 'work'], { cwd: root, stdio: 'ignore' });
    const overview = await verificationOverview(store, 'p1', root);
    expect(changedFileStatuses([{ path: 'app.txt' }, { path: 'docs/notes.md' }], overview)).toEqual(['verified']);
    await fs.writeFile(path.join(root, 'app.txt'), 'three\n');
    expect(changedFileStatuses([{ path: 'app.txt' }], await verificationOverview(store, 'p1', root))).toEqual(['stale']);
  });
});

describe('a writer that uses helpers', () => {
  it('is credited with what they changed, which its own tool calls do not name', async () => {
    const writer = service({ checks: false, write: async () => {
      await fs.writeFile(path.join(root, 'app.txt'), 'by a helper\n');
      return { ok: true, report: 'Done.', events: [{ type: 'tool.call', name: 'task', status: 'completed', input: { prompt: 'Change app.txt', write: true } } as unknown as PersistedEvent] };
    } });
    const key = await open(writer);
    const answer = await writer.hand(form(key)) as { changes?: string; status: string };
    expect(JSON.stringify(answer)).toContain('by a helper');
  });
});

describe('where the writer\'s box sits', () => {
  it('stays with the request that asked for the work', () => {
    const turns = [{ id: 'u1', role: 'user', createdAt: '2026-01-01T10:00:00Z' }, { id: 'a1', role: 'assistant', createdAt: '2026-01-01T10:05:00Z' }, { id: 'u2', role: 'user', createdAt: '2026-01-01T11:00:00Z' }];
    const task = (id: string, startedAt: string) => ({ id, startedAt }) as WriterTaskView;
    const groups = groupWriterTasks([task('old', '2026-01-01T10:01:00Z'), task('new', '2026-01-01T11:01:00Z')], turns);
    expect(groups.before.get('u2')?.map((item) => item.id)).toEqual(['old']);
    expect(groups.trailing.map((item) => item.id)).toEqual(['new']);
  });
});

describe('a box for each hand-off, where it happened', () => {
  it('marks every hand-off, so one sent back gets its own box further down', async () => {
    const marked: string[] = [];
    const writer = service();
    const key = await open(writer, { handedOff: (taskId) => { marked.push(taskId); } });
    const first = await writer.hand(form(key));
    const second = await writer.hand(form(key, { fixes: first.task_id, mistake: "Read the whole file before changing a line." }));
    expect(marked).toEqual([first.task_id, second.task_id]);
  });
  it('keeps each marker at its place in the saved reply', () => {
    const event = (id: string, textOffset: number): PersistedEvent => ({ id, textOffset, type: 'notice', timestamp: '2026-01-01T00:00:00.000Z', message: id }) as unknown as PersistedEvent;
    const events = [event('a', 0), event('b', 12)];
    const first = event('evt_writer_1', 6);
    const second = event('evt_writer_2', 12);
    placeMarkers(events, [first, second], new Map([['evt_writer_1', 6], ['evt_writer_2', 12]]));
    expect(events.map((item) => item.id)).toEqual(['a', 'evt_writer_1', 'b', 'evt_writer_2']);
    const shown = interleaveRun('First. Again. Done.', events)?.map((part) => part.kind === 'text' ? part.text : part.events.map((item) => item.id).join(' '));
    expect(shown).toEqual(['a', 'First.', 'evt_writer_1', 'Again', 'b evt_writer_2', '. Done.']);
  });
  it('still has the hand-off and its undo point if KAI closes part way', async () => {
    let release = (): void => undefined;
    const writer = service({ write: async () => { await fs.writeFile(path.join(root, 'app.txt'), 'one\ntwo\n'); await new Promise<void>((resolve) => { release = resolve; }); return { ok: true, report: '', events: wrote('app.txt') }; }, waitMs: 1 });
    const key = await open(writer);
    const answer = await writer.hand(form(key));
    const store = new CodeWriterStore(path.join(folder, 'memory'));
    await until(async () => Boolean((await store.read('p1')).tasks[0]?.before));
    // A second service is KAI opened again: nothing is running in it.
    expect((await service().status('c1', 'p1')).tasks).toMatchObject([{ id: answer.task_id, state: 'stopped', detail: 'KAI closed while this was running' }]);
    release();
    await until(async () => (await store.read('p1')).tasks[0]?.state === 'done');
    expect((await store.read('p1')).tasks).toHaveLength(1);
  });
});

describe('work in a connected tool', () => {
  const figma = [{ id: 'figcraft', name: 'FigCraft' }];
  const drew: PersistedEvent[] = [{ type: 'tool.call', name: 'mcp_figcraft_create_node', status: 'completed' }] as unknown as PersistedEvent[];
  const screens = (key: string, more: Record<string, unknown> = {}) => form(key, { goal: 'Redraw the Sign In screen in the new style, keeping every field it has', files: [], tools: ['FigCraft'], ...more });
  it('goes to the writer with that tool, is done by what it did there, and runs no project checks', async () => {
    const seen: Array<{ prompt: string; tools?: string[] }> = [];
    let checked = 0;
    const writer = service({ write: async ({ prompt, tools }) => { seen.push({ prompt, ...(tools ? { tools } : {}) }); return { ok: true, report: 'Drew it.', events: drew }; }, runCheck: async () => { checked += 1; return recorded(0); } });
    const opened = await writer.open({ conversationId: 'c1', projectId: 'p1', root, autonomy: 'full', choice: { mode: 'on', target: gateway }, mainLabel: 'Codex', unattended: false, toolServers: figma });
    if ('refused' in opened) throw new Error(opened.refused);
    expect(opened.briefing).toContain('connected tools: FigCraft');
    const answer = await writer.hand(screens(opened.key));
    expect(answer).toMatchObject({ status: 'done', result: 'Finished: 1 action in FigCraft', checks: 'none found in this project' });
    expect(String(answer.next)).toContain('screenshot');
    expect(seen[0]).toMatchObject({ tools: ['figcraft'] });
    expect(seen[0]!.prompt).toContain('find_tools');
    expect(checked).toBe(0);
  });
  it('is not done when the writer never used the tool, and an unknown tool or none with no files is refused', async () => {
    const writer = service({ write: async () => ({ ok: true, report: 'Sure.', events: [] }) });
    const key = await open(writer, { autonomy: 'full', toolServers: figma });
    expect(await writer.hand(screens(key))).toMatchObject({ status: 'failed', result: 'It did not use FigCraft' });
    await expect(writer.hand(screens(key, { tools: ['Photoshop'] }))).rejects.toThrow(/It can use: FigCraft/);
    await expect(writer.hand(screens(key, { tools: undefined }))).rejects.toThrow(/connected tool/);
    const plain = service();
    await expect(plain.hand(screens(await open(plain)))).rejects.toThrow(/Full access/);
  });
});

describe('follow-up lines', () => {
  it('are left out of the reply that is shown', () => {
    expect(withoutFollowUps('Done.\n\nFOLLOW_UP: Fix the list :: Make it sort\n- FOLLOW_UP: Other :: x')).toBe('Done.');
    expect(withoutFollowUps('The word FOLLOW_UP: inside a sentence stays.')).toContain('FOLLOW_UP:');
  });
});

describe('undo', () => {
  const both: CodeWriterPorts['write'] = async () => {
    await fs.writeFile(path.join(root, 'draft.txt'), 'overwritten\n');
    await fs.writeFile(path.join(root, 'new.txt'), 'new\n');
    // Saved by the person at the same moment, so it is not the writer's to undo.
    await fs.writeFile(path.join(root, 'app.txt'), 'mine\n');
    return { ok: true, report: '', events: [...wrote('draft.txt'), ...wrote(path.join(root, 'new.txt'))] };
  };
  it('puts back untracked files, removes new ones and leaves the person\'s own edit', async () => {
    const writer = service({ write: both, checks: false });
    const key = await open(writer);
    const id = String((await writer.hand(form(key, { files: ['draft.txt', 'new.txt'] }))).task_id);
    expect((await writer.undo('c1', 'p1', id)).undone).toBe(false);
    await writer.close(key);
    expect(await writer.undo('c1', 'p1', id)).toMatchObject({ undone: true });
    expect(await fs.readFile(path.join(root, 'draft.txt'), 'utf8')).toBe('draft\n');
    await expect(fs.access(path.join(root, 'new.txt'))).rejects.toThrow();
    expect(await fs.readFile(path.join(root, 'app.txt'), 'utf8')).toBe('mine\n');
    expect((await writer.status('c1', 'p1')).tasks[0]).toMatchObject({ state: 'undone', canUndo: false });
  });
  it('asks first when a file changed again since', async () => {
    const writer = service({ checks: false });
    const key = await open(writer);
    const id = String((await writer.hand(form(key))).task_id);
    await writer.close(key);
    await fs.writeFile(path.join(root, 'app.txt'), 'later\n');
    expect(await writer.undo('c1', 'p1', id)).toMatchObject({ undone: false, changedSince: ['app.txt'] });
    expect(await fs.readFile(path.join(root, 'app.txt'), 'utf8')).toBe('later\n');
    expect(await writer.undo('c1', 'p1', id, true)).toMatchObject({ undone: true });
    expect(await fs.readFile(path.join(root, 'app.txt'), 'utf8')).toBe('one\n');
  });
});

describe('corrections and what is learned', () => {
  it('stops at two corrections, and a repeated mistake joins the writer\'s instructions until removed', async () => {
    const prompts: string[] = [];
    let turn = 0;
    const writer = service({ checks: false, write: async ({ prompt }) => { prompts.push(prompt); turn += 1; await fs.writeFile(path.join(root, 'app.txt'), `${turn}\n`); return { ok: true, report: '', events: wrote('app.txt') }; } });
    const key = await open(writer);
    const mistake = 'Hard-codes colours instead of using the theme tokens';
    const first = String((await writer.hand(form(key))).task_id);
    await expect(writer.hand(form(key, { fixes: first }))).rejects.toThrow(/mistake/);
    const second = String((await writer.hand(form(key, { fixes: first, mistake }))).task_id);
    expect(prompts[1]).toContain('Add a second line');
    expect(prompts[1]).not.toContain('Corrections made before');
    await writer.hand(form(key, { fixes: second, mistake }));
    expect(prompts[2]).toContain(`Corrections made before in this project. Do not repeat these mistakes:\n- ${mistake}`);
    await expect(writer.hand(form(key, { fixes: second, mistake }))).rejects.toThrow(/already sent back 2 times/);
    const { notes } = await writer.status('c1', 'p1');
    expect(notes).toMatchObject([{ text: mistake, count: 2 }]);
    await writer.forgetNote('p1', notes[0]!.id);
    expect((await writer.status('c1', 'p1')).notes).toEqual([]);
  });
  it('suggests keeping a kind of work the writer mostly gets wrong', async () => {
    let turn = 0;
    const writer = service({ checks: false, write: async () => { turn += 1; await fs.writeFile(path.join(root, 'app.txt'), `${turn}\n`); return { ok: true, report: '', events: wrote('app.txt') }; } });
    for (let index = 0; index < 4; index += 1) {
      const key = await open(writer);
      const id = String((await writer.hand(form(key, { kind: 'screen' }))).task_id);
      await writer.hand(form(key, { kind: 'screen', fixes: id, mistake: `Wrong thing number ${index}` }));
      await writer.close(key);
    }
    const opened = await writer.open({ conversationId: 'c2', projectId: 'p1', root, autonomy: 'autoEdit', choice: { mode: 'on', target: gateway }, mainLabel: 'Claude', unattended: false });
    expect('briefing' in opened && opened.briefing).toContain('only 0 of its last 4 tasks on screens and styling');
    expect((await writer.status('c1', 'p1')).advice).toHaveLength(1);
  });
});

describe('a writer that is offline', () => {
  const offline = (used: string[]): CodeWriterPorts['write'] => async ({ target }) => {
    used.push(target.label);
    if (target.label === 'My gateway') return { ok: false, report: '', error: 'fetch failed', events: [] };
    await fs.writeFile(path.join(root, 'app.txt'), 'one\ntwo\n');
    return { ok: true, report: '', events: wrote('app.txt') };
  };
  const waiting = async (writer: CodeWriterService): Promise<string> => {
    await until(async () => (await writer.status('c1', 'p1')).tasks.at(-1)?.state === 'needs-you');
    return (await writer.status('c1', 'p1')).tasks.at(-1)!.id;
  };
  it('uses the paid backup only after a yes, then keeps it for the message', async () => {
    const used: string[] = []; const asked: string[] = [];
    const writer = service({ checks: false, write: offline(used), asked });
    const key = await open(writer);
    const work = writer.hand(form(key));
    const id = await waiting(writer);
    expect(used).toEqual(['My gateway']);
    expect(asked[0]).toContain('DeepSeek');
    writer.answer('c1', id, true);
    expect(await work).toMatchObject({ status: 'done', writer: 'DeepSeek' });
    await writer.hand(form(key, { goal: 'Add a third line saying three to the end of app.txt' }));
    expect(used).toEqual(['My gateway', 'DeepSeek', 'DeepSeek']);
  });
  it('a no, no answer, or a run nobody watches never spends money', async () => {
    const used: string[] = [];
    const writer = service({ checks: false, write: offline(used), answerMs: 60 });
    const key = await open(writer);
    const refused = writer.hand(form(key));
    writer.answer('c1', await waiting(writer), false);
    expect(await refused).toMatchObject({ status: 'failed' });
    expect(await writer.hand(form(key))).toMatchObject({ status: 'failed' });
    await writer.close(key);
    const alone = await open(writer, { unattended: true });
    expect(await writer.hand(form(alone))).toMatchObject({ status: 'failed' });
    expect(used).toEqual(['My gateway', 'My gateway', 'My gateway']);
  });
});

describe('one task at a time', () => {
  it('answers still_working, refuses a second task, and Stop ends it with nothing left running', async () => {
    const write: CodeWriterPorts['write'] = ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true, report: '', events: [] }), { once: true }));
    const writer = service({ checks: false, write, waitMs: 30 });
    const key = await open(writer);
    const started = await writer.hand(form(key));
    expect(started.status).toBe('still_working');
    await expect(writer.hand(form(key))).rejects.toThrow(/one task at a time/);
    const task_id = String(started.task_id);
    expect((await writer.wait({ job_key: key, task_id })).status).toBe('still_working');
    writer.stop('other', task_id);
    writer.stop('c1', task_id);
    await until(async () => (await writer.status('c1', 'p1')).tasks[0]?.state === 'stopped');
    expect(await writer.wait({ job_key: key, task_id })).toMatchObject({ status: 'stopped' });
  });
  it('carries what the person typed back with the waiting call, and lets the main model stop the writer', async () => {
    const write: CodeWriterPorts['write'] = ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, report: '', cancelled: true, events: [] })));
    const writer = service({ checks: false, write, waitMs: 60_000 });
    const key = await open(writer);
    expect(await writer.tell('c1', { text: 'too early', context: '', attachments: [] })).toBe(false);
    const call = writer.hand(form(key));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const told = writer.tell('c1', { text: 'use the icons from the design system', context: '', attachments: [] });
    const answer = await call;
    expect(answer).toMatchObject({ status: 'still_working', message_from_person: ['use the icons from the design system'] });
    expect(await told).toBe(true);
    expect(await writer.wait({ job_key: key, task_id: String(answer.task_id), stop: true })).toMatchObject({ status: 'stopped' });
  });

  it('ends the wait at once when an API run has a message to read', async () => {
    const write: CodeWriterPorts['write'] = ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, report: '', cancelled: true, events: [] })));
    const writer = service({ checks: false, write, waitMs: 60_000 });
    const key = await open(writer);
    const call = writer.hand(form(key));
    await new Promise((resolve) => setTimeout(resolve, 20));
    writer.hurry('c1');
    const answer = await call;
    expect(answer.status).toBe('still_working');
    expect(await writer.wait({ job_key: key, task_id: String(answer.task_id), stop: true })).toMatchObject({ status: 'stopped' });
  });

  it('ends the task when the run ends, and says who used what', async () => {
    const writer = service();
    const key = await open(writer);
    await writer.hand(form(key));
    const line = await writer.close(key, [{ type: 'cost.update', inputTokens: 11_000, outputTokens: 1_000 }]);
    expect(line).toBe('My gateway wrote 1 line in 1 hand-off (100 tokens). Claude used 12k tokens.');
    expect(await writer.close(key)).toBeNull();
    await expect(writer.hand(form(key))).rejects.toThrow(/not open/);
  });
  it('reads the files a patch touched', () => {
    const patch = [{ type: 'tool.call', name: 'apply_patch', status: 'completed', input: { patch: '*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** End Patch' } }] as unknown as PersistedEvent[];
    expect([...filesWritten(patch)]).toEqual(['src/a.ts', 'src/b.ts']);
  });
});

describe('reaching the tools', () => {
  it('works over the same local host the agents use', async () => {
    const writer = service();
    const host = await startTerminalMcpHost({} as AgentTerminal, () => writer);
    try {
      const call = async (name: string, input: unknown): Promise<{ text: string; isError?: boolean }> => {
        const response = await fetch(host.endpoint, { method: 'POST', headers: { authorization: host.authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }) });
        const { result } = await response.json() as { result: { content: Array<{ text: string }>; isError?: boolean } };
        return { text: result.content[0]!.text, isError: result.isError };
      };
      expect((await call('hand_to_writer', form('nope'))).isError).toBe(true);
      expect(JSON.parse((await call('hand_to_writer', form(await open(writer)))).text)).toMatchObject({ status: 'done' });
    } finally { await host.close(); }
  });
  it('approves only the two hand-off tools for Claude and Codex, and only with a writer chosen', () => {
    const run = (agent: 'claude' | 'codex', on: boolean) => buildAgentArgs({ prompt: 'x', autonomy: 'autoEdit', agent, ...(on ? { codeWriter: { mode: 'on', target: gateway } } : {}) } as never, root).join(' ');
    expect(run('claude', true)).toContain('--allowedTools mcp__kai-terminal__hand_to_writer mcp__kai-terminal__writer_wait');
    expect(run('codex', true)).toContain('mcp_servers.kai-terminal.tools.hand_to_writer.approval_mode="approve"');
    for (const agent of ['claude', 'codex'] as const) expect(run(agent, false)).not.toContain('writer');
    expect(run('codex', true)).not.toContain('terminal_run');
  });
  it('are not listed for a run without a writer', async () => {
    const port = withoutWriterTools({ definitions: async () => [{ name: 'mcp_kai-terminal_hand_to_writer' }, { name: 'mcp_kai-terminal_terminal_run' }], policy: () => ({ decision: 'allow' }), execute: async () => ({ ok: true, output: '' }) } as never);
    expect((await port.definitions()).map((entry) => (entry as { name: string }).name)).toEqual(['mcp_kai-terminal_terminal_run']);
    expect(port.policy('mcp_kai-terminal_hand_to_writer', 'full').decision).toBe('deny');
  });
});

describe('a command-line agent as the writer', () => {
  const codex = { agent: 'codex', model: 'gpt-x', label: 'Codex (gpt-x)' } as CodeWriterChoice['target'];
  it('counts what it wrote through its shell, and tells it not to run or publish', async () => {
    const prompts: string[] = [];
    const writer = service({ checks: false, write: async ({ prompt }) => { prompts.push(prompt); await fs.writeFile(path.join(root, 'app.txt'), 'one\ntwo\n'); return { ok: true, report: '', events: [] }; } });
    const answer = await writer.hand(form(await open(writer, { choice: { mode: 'on', target: codex } })));
    expect(answer).toMatchObject({ status: 'done', files: ['app.txt +1 -0'] });
    expect(prompts[0]).toContain('do not commit or push');
  });
  it('runs in its own session, on the chosen model, unable to publish', async () => {
    const seen: unknown[] = [];
    const agents = { cancel: () => true, run: async (...args: unknown[]) => { seen.push(args[0], args[5]); return { status: 'completed', output: '', events: [] }; } };
    await runCliWriter(agents as never, { conversationId: 'c1', projectRoot: root, prompt: 'x', agent: 'codex', model: 'gpt-x', signal: new AbortController().signal, onProgress: () => undefined });
    expect(seen[0]).toMatchObject({ agent: 'codex', execution: 'cli', autonomy: 'autoEdit', askBeforePublish: true });
    expect((seen[0] as { conversationId: string }).conversationId).toMatch(/^sub_c1_/);
    expect(seen[1]).toBe('gpt-x');
  });
  it('is offered in the picker with its models, and so are a cloud API\'s other models', () => {
    const agents = [{ agent: 'codex', label: 'Codex', tier: 'Subscription', available: true, models: ['gpt-x'] }] as never;
    const api = { provider: 'deepseek', credentialId: 'ds', label: 'DeepSeek', tier: 'Paid API', available: true, models: ['flash', 'pro'], defaultModel: 'flash' } as never;
    expect(writerOptions([api], agents).map((item) => item.label)).toEqual(['Off', 'Codex (CLI)', 'DeepSeek']);
    expect(writerModelOptions([api], agents, 'cli:codex').map((item) => item.value)).toEqual(['cli:codex', 'cli:codex|gpt-x']);
    expect(codeWriterFor([api], 'cli:codex|gpt-x', agents)).toMatchObject({ mode: 'on', target: { agent: 'codex', model: 'gpt-x', label: 'Codex (gpt-x)' }, backup: { label: 'DeepSeek' } });
    const other = writerModelOptions([api], agents, writerOptions([api])[1]!.value)[1]!.value;
    expect(codeWriterFor([api], other, agents)).toMatchObject({ target: { connection: { model: 'pro' }, label: 'DeepSeek (pro)' } });
  });
});

describe('the picker', () => {
  const local = { provider: 'openai-compatible', credentialId: 'gw', label: 'OpenAI Responses API (compatible)', tier: 'Local', available: true, models: ['coding'], defaultModel: 'coding', baseUrl: 'http://localhost:1' } as const;
  const paid = (provider: string) => ({ provider, credentialId: provider, label: provider, tier: 'Paid API', available: true, models: ['m'], defaultModel: 'm' }) as const;
  const lmStudio = { ...local, provider: 'lmstudio', credentialId: 'lm', label: 'LM Studio' };
  const all = [paid('openai'), lmStudio, paid('deepseek'), local] as never;
  it('lists Off, then the person\'s own models, then paid ones', () => {
    expect(writerOptions(all).map((item) => item.label)).toEqual(['Off', 'My gateway', 'LM Studio', 'deepseek', 'openai']);
  });
  it('offers DeepSeek as the backup, and keeps the gateway askable while off', () => {
    const own = writerOptions(all)[1]!.value;
    expect(codeWriterFor(all, own)).toMatchObject({ mode: 'on', target: { label: 'My gateway' }, backup: { label: 'deepseek' } });
    expect(codeWriterFor(all, '')).toMatchObject({ mode: 'available', target: { label: 'My gateway' } });
    expect(codeWriterFor([paid('openai')] as never, '')).toBeUndefined();
    expect(codeWriterFor(all, 'gone')).toBeUndefined();
  });
});
