import { describe, expect, it } from 'vitest';
import { acquireJobLane, LaneHeldByAncestorError } from '../apps/desktop/src/main/gateway-lane';
import { ancestorConversations, helperProgressReporter, laneLentToHelpers } from '../apps/desktop/src/main/direct-provider-runtime';
import type { PersistedEvent } from '@kai/contracts';

const signal = () => new AbortController().signal;
const within = <T>(work: Promise<T>, ms = 500): Promise<T | 'hung'> =>
  Promise.race([work, new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), ms))]);

describe('helpers started by a job on the own gateway', () => {
  it('get the model while the parent waits for them, instead of queueing behind it forever', async () => {
    const parent = await acquireJobLane('helpers', 'parent', signal(), () => undefined);
    // A helper is a job of its own on the same model, as runTaskQuery's nested run is.
    const helper = async (id: string) => {
      const lane = await acquireJobLane('helpers', id, signal(), () => undefined);
      lane.finish();
      return { answer: id, costUsd: 0 };
    };
    const run = Object.assign((prompt: string) => helper(prompt), {
      writeBatch: async (tasks: Array<{ id: string }>) => {
        await Promise.all(tasks.map((task) => helper(task.id)));
        return { outcomes: [], notice: null };
      },
    });
    const lent = laneLentToHelpers(run, parent, signal());

    expect(await within(lent('one', undefined))).toEqual({ answer: 'one', costUsd: 0 });
    expect(await within(lent.writeBatch!([{ id: 'a', prompt: '', model: undefined }, { id: 'b', prompt: '', model: undefined }], signal()))).toEqual({ outcomes: [], notice: null });

    // The parent has the lane back: a newcomer waits behind it.
    let entered = false;
    const late = acquireJobLane('helpers', 'late', signal(), () => undefined).then((lane) => { entered = true; return lane; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(entered).toBe(false);
    parent.finish();
    (await late).finish();
  });

  it('pauses once for helpers that run together and resumes after the last', async () => {
    const calls: string[] = [];
    const lane = { pause: () => { calls.push('pause'); }, resume: async () => { calls.push('resume'); } };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const lent = laneLentToHelpers(Object.assign(async () => { await gate; return { answer: '', costUsd: 0 }; }), lane, signal());
    const both = Promise.all([lent('a', undefined), lent('b', undefined)]);
    release();
    await both;
    expect(calls).toEqual(['pause', 'resume']);
  });
});

describe('a job that would wait for a lane its own parent holds', () => {
  const parentConversation = 'conv_ab8d6026-5e48-46d3-8073-3278d7ba5250';
  const helperConversation = `sub_${parentConversation}_0b0f2c3e-1111-4222-8333-944455556666`;

  it('knows the runs that started it', () => {
    expect(ancestorConversations(helperConversation)).toEqual([parentConversation]);
    expect(ancestorConversations(`sub_${helperConversation}_1a2b`)).toEqual([helperConversation, parentConversation]);
    expect(ancestorConversations(parentConversation)).toEqual([]);
  });

  it('fails at once with a message saying why, instead of waiting', async () => {
    const parent = await acquireJobLane('ancestor', `${parentConversation}:p1`, signal(), () => undefined);
    let waited = false;
    const attempt = acquireJobLane('ancestor', `${helperConversation}:h1`, signal(), () => { waited = true; }, ancestorConversations(helperConversation));
    const outcome = await within(attempt.then(() => 'acquired', (error: unknown) => error));
    expect(outcome).toBeInstanceOf(LaneHeldByAncestorError);
    expect((outcome as Error).message).toMatch(/run that started it is holding the gateway/);
    expect(waited).toBe(false);
    parent.finish();
  });

  it('still waits its turn behind a job that is not its parent', async () => {
    const other = await acquireJobLane('stranger', 'conv_other:o1', signal(), () => undefined);
    let entered = false;
    const attempt = acquireJobLane('stranger', `${helperConversation}:h1`, signal(), () => undefined, ancestorConversations(helperConversation)).then((lane) => { entered = true; return lane; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(entered).toBe(false);
    other.finish();
    (await attempt).finish();
  });
});

describe("a helper's progress line", () => {
  const base = { schemaVersion: 1 as const, id: 'e', taskId: 'sub_x_y', timestamp: new Date().toISOString(), agent: 'claude' as const };

  it('passes waiting for the gateway straight up, and spaces out ordinary steps', () => {
    const lines: string[] = [];
    let clock = 0;
    const report = helperProgressReporter((text) => lines.push(text), () => clock);
    const step = (path: string) => ({ ...base, type: 'tool.call', name: 'read_file', status: 'started', input: { path } }) as PersistedEvent;
    report(step('a.ts'));
    clock = 500;
    report(step('b.ts'));
    report({ ...base, type: 'agent.lifecycle', status: 'starting', detail: 'Waiting for the gateway: another job is using it.' } as PersistedEvent);
    clock = 3_000;
    report(step('c.ts'));
    expect(lines).toEqual(['read file a.ts', 'Waiting for the gateway: another job is using it.', 'read file c.ts']);
  });
});
