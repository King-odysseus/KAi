import { describe, expect, it, vi } from 'vitest';
import {
  ARCHITECT_BRIEF_SENTINEL, ARCHITECT_MESSAGE_SENTINEL, ARCHITECT_VERDICT_SENTINEL,
  architectRunInputSchema, type AgentRunRequest, type ArchitectClosing,
  type ArchitectMessageReading, type ArchitectSplit,
} from '@kai/contracts';
import { ArchitectLoop, type ArchitectLoopPorts, type DialogueTurn } from '../apps/desktop/src/main/architect-loop';

const split: ArchitectSplit = {
  enabled: true, architect: { execution: 'cli', agent: 'claude' },
  implementer: { execution: 'cli', agent: 'codex' }, fallback: null,
};
const brief = { goal: 'Make chat clearing understandable', files: ['src/chat.ts'], avoid: [], doneChecks: ['The clear button stays visible'] };
const response = (output: string) => ({ conversation: {} as never, status: 'completed' as const, output, costUsd: 0 });

function harness(options: { handsOn?: boolean; holdBuild?: boolean; reading?: ArchitectMessageReading } = {}) {
  let releaseBuild = () => {};
  let building = false;
  let cancelled = false;
  let buildCount = 0;
  let reading = options.reading ?? { intent: 'question' as const, reply: 'I am updating the chat controls.' };
  const requests: AgentRunRequest[] = [];
  const sideRequests: AgentRunRequest[] = [];
  const dialogue: DialogueTurn[] = [];
  const closings: ArchitectClosing[] = [];
  const ports: ArchitectLoopPorts = {
    ready: async () => ({ ready: true }),
    reviewMaterial: async () => `--- src/chat.ts\n+ // revision ${buildCount}`,
    fingerprint: async () => `revision-${buildCount}`,
    announce: () => {}, now: () => Date.now(),
    cancelAgent: () => { cancelled = true; releaseBuild(); return true; },
    saveDialogue: async (_id, turns) => { dialogue.push(...turns); },
    saveClosing: async (_id, closing) => { closings.push(closing); },
    runIsolated: async (request) => {
      sideRequests.push(request);
      return response(`${ARCHITECT_MESSAGE_SENTINEL} ${JSON.stringify(reading)}`);
    },
    runAgent: async (request) => {
      requests.push(request);
      if (request.freshSession) {
        if (request.prompt.includes('reviewing the Implementer')) {
          return response(`${ARCHITECT_VERDICT_SENTINEL} ${JSON.stringify({ verdict: 'approve', summary: 'The chat controls meet the request.', corrections: [], closing: 'The clear-chat control is ready. Its visibility was reviewed in the changed code.' })}`);
        }
        return response(`${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify(brief)}`);
      }
      buildCount += 1;
      building = true;
      if (options.holdBuild && buildCount === 1) await new Promise<void>((resolve) => { releaseBuild = resolve; });
      building = false;
      return { ...response('Updated the chat control.'), ...(cancelled ? { cancelled: true } : {}) };
    },
  };
  const loop = new ArchitectLoop(ports);
  const input = architectRunInputSchema.parse({ conversationId: 'chat', projectId: 'project', prompt: 'Improve the chat clearer',
    split: { ...split, ...(options.handsOn ? { participation: 'handsOn' } : {}) },
    route: 'direct', autonomy: 'full', agent: 'claude' });
  return { loop, ports, input, requests, sideRequests, dialogue, closings,
    release: () => releaseBuild(), building: () => building, builds: () => buildCount,
    setReading: (next: ArchitectMessageReading) => { reading = next; } };
}

async function settled(loop: ArchitectLoop) {
  await vi.waitFor(() => expect(loop.isRunning('chat')).toBe(false), { timeout: 3_000 });
}

describe('Architect conversational lifecycle through the controller', () => {
  it('consumes a rough typed answer to the outstanding hands-on question and carries its guidance', async () => {
    const h = harness({ handsOn: true, reading: { intent: 'answer', carryOn: true, guidance: 'Keep the clear button visible.' } });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.loop.status('chat')?.phase).toBe('waiting-for-you'));
    await h.loop.respond('chat', 'yea do it but keep the clear button there');
    await settled(h.loop);
    expect(h.builds()).toBe(1);
    expect(h.requests.find((request) => !request.freshSession)?.prompt).toContain('Keep the clear button visible.');
    expect(h.sideRequests).toHaveLength(1);
    expect(h.sideRequests[0]?.prompt).toContain('yea do it');
  });

  it('answers a status question while a worker is still live without running another worker', async () => {
    const h = harness({ holdBuild: true });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.building()).toBe(true));
    await h.loop.respond('chat', 'what are you changing?');
    expect(h.building()).toBe(true);
    expect(h.builds()).toBe(1);
    expect(h.sideRequests).toHaveLength(1);
    expect(h.loop.status('chat')?.messages?.some((message) => message.text.includes('chat controls'))).toBe(true);
    h.release();
    await settled(h.loop);
    expect(h.dialogue.filter((turn) => turn.role === 'user' && turn.text === 'what are you changing?')).toHaveLength(1);
    expect(h.dialogue.filter((turn) => turn.role === 'assistant' && turn.text.includes('chat controls'))).toHaveLength(1);
  });

  it('handles typed stop during a live worker without deadlocking or claiming completion', async () => {
    const h = harness({ holdBuild: true, reading: { intent: 'stop' } });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.building()).toBe(true));
    await h.loop.respond('chat', 'stop now please');
    await settled(h.loop);
    expect(h.loop.status('chat')?.phase).toBe('stopped');
    expect(h.closings.some((closing) => closing.outcome === 'completed')).toBe(false);
  }, 4_000);

  it('does not let approval discard a correction received during the worker turn', async () => {
    const h = harness({ holdBuild: true, reading: { intent: 'correction', guidance: 'Keep the clear button visible.', reply: 'I will keep the button visible.' } });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.building()).toBe(true));
    await h.loop.respond('chat', 'actually keep the clear button visible');
    h.release();
    await settled(h.loop);
    expect(h.builds()).toBeGreaterThanOrEqual(2);
    expect(h.requests.filter((request) => !request.freshSession).at(-1)?.prompt).toContain('Keep the clear button visible.');
  });

  it('answers a question about finished work and starts genuine new work only when asked', async () => {
    const h = harness();
    await h.loop.start(h.input, 1);
    await settled(h.loop);
    expect(h.loop.status('chat')?.phase, h.loop.status('chat')?.message).toBe('finished');
    await h.loop.respond('chat', 'can you explain what changed?');
    expect(h.builds()).toBe(1);
    h.setReading({ intent: 'new-work', reply: 'I will add a confirmation to the clear action.' });
    await h.loop.respond('chat', 'now add a confirmation before clearing');
    await vi.waitFor(() => expect(h.builds()).toBe(2));
    await settled(h.loop);
  });

  it('starts a settled delivery request as its own follow-up run, the way new work does', async () => {
    const h = harness();
    await h.loop.start(h.input, 1);
    await settled(h.loop);
    expect(h.loop.status('chat')?.phase).toBe('finished');
    h.setReading({ intent: 'delivery', guidance: 'commit, push and rebuild', reply: 'On it.' });
    await h.loop.respond('chat', 'commit, push and rebuild what you just did');
    await vi.waitFor(() => expect(h.builds()).toBe(2));
    await settled(h.loop);
    expect(h.sideRequests.some((request) => request.prompt.includes('commit, push and rebuild what you just did'))).toBe(true);
  });

  it('persists one closing without a separate summarisation call', async () => {
    const h = harness();
    await h.loop.start(h.input, 1);
    await settled(h.loop);
    expect(h.closings).toHaveLength(1);
    expect(h.closings[0]?.outcome).toBe('completed');
    expect(h.closings[0]?.text).toContain('clear-chat control is ready');
    expect(h.sideRequests).toHaveLength(0);
  });

  it('keeps Finish here partial when no block was built', async () => {
    const h = harness({ handsOn: true });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.loop.status('chat')?.phase).toBe('waiting-for-you'));
    h.loop.answer('chat', false);
    await settled(h.loop);
    expect(h.builds()).toBe(0);
    expect(h.closings).toHaveLength(1);
    expect(h.closings[0]?.outcome).toBe('partial');
  });

  it('waits for a pending message interpretation before accepting the old work', async () => {
    const h = harness({ holdBuild: true });
    let interpret = (_value: ReturnType<typeof response>) => {};
    const side = vi.fn(() => new Promise<ReturnType<typeof response>>((resolve) => { interpret = resolve; }));
    const loop = new ArchitectLoop({ ...h.ports, runIsolated: side });
    await loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.building()).toBe(true));
    const reply = loop.respond('chat', 'keep the clear button visible');
    await vi.waitFor(() => expect(side).toHaveBeenCalledOnce());
    h.release();
    await vi.waitFor(() => expect(h.requests.some((request) => request.prompt.includes('reviewing the Implementer'))).toBe(true));
    expect(loop.isRunning('chat')).toBe(true);
    expect(h.closings).toHaveLength(0);
    interpret(response(`${ARCHITECT_MESSAGE_SENTINEL} ${JSON.stringify({ intent: 'correction', guidance: 'Keep the clear button visible.' })}`));
    await reply;
    await settled(loop);
    expect(h.builds()).toBe(2);
  });

  it('does not declare orchestration finished before its closing is saved', async () => {
    const h = harness();
    let save = () => {};
    const writing = new Promise<void>((resolve) => { save = resolve; });
    const started = vi.fn();
    const loop = new ArchitectLoop({ ...h.ports, saveClosing: async (_id, closing) => { started(); await writing; h.closings.push(closing); } });
    await loop.start(h.input, 1);
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    expect(loop.isRunning('chat')).toBe(true);
    save();
    await settled(loop);
    expect(h.closings).toHaveLength(1);
  });

  it('reports a skipped verification command without calling it passed', async () => {
    const h = harness();
    const loop = new ArchitectLoop({ ...h.ports, runAgent: async (request, owner) => {
      if (request.freshSession && !request.prompt.includes('reviewing the Implementer')) return response(`${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ ...brief, checkCommand: 'npm test' })}`);
      return h.ports.runAgent(request, owner);
    } });
    await loop.start(h.input, 1);
    await settled(loop);
    expect(h.closings[0]?.text).toContain('was not run');
    expect(h.closings[0]?.text).not.toMatch(/checks? passed/i);
  });

  it('respects current Plan access when a finished conversation requests new implementation', async () => {
    const h = harness();
    await h.loop.start(h.input, 1);
    await settled(h.loop);
    h.setReading({ intent: 'new-work', reply: 'The new request is saved.' });
    await expect(h.loop.respond('chat', 'add a confirmation', 1, undefined,
      { agent: 'claude', execution: 'cli', route: 'direct', autonomy: 'plan' })).rejects.toThrow('Choose Edit files');
    expect(h.builds()).toBe(1);
  });

  it('has the Implementer read the message when the Architect replies could not be read twice', async () => {
    const unreadable = ['I am not sure what to say.', 'still not usable'];
    const side = vi.fn(async (request: AgentRunRequest) => {
      // The Architect's two reads cannot be used; the Implementer's one read is the one that works.
      if (request.splitRole === 'implementer') return response(`${ARCHITECT_MESSAGE_SENTINEL} ${JSON.stringify({ intent: 'new-work', guidance: 'add a confirmation', reply: 'Noted.' })}`);
      return response(unreadable.shift() ?? 'nothing usable');
    });
    const h = harness();
    const loop = new ArchitectLoop({ ...h.ports, runIsolated: side });
    await loop.start(h.input, 1);
    await settled(loop);
    expect(loop.status('chat')?.phase).toBe('finished');
    await loop.respond('chat', 'now add a confirmation before clearing');
    // Three reads: the Architect's two, then the Implementer's.
    expect(side).toHaveBeenCalledTimes(3);
    expect(side.mock.calls.some(([request]) => request.splitRole === 'implementer')).toBe(true);
    await vi.waitFor(() => expect(h.builds()).toBe(2));
    await settled(loop);
    // The reading the Implementer gave is the one acted on: the new work started.
    expect(h.requests.filter((request) => !request.freshSession).at(-1)?.prompt).toContain('now add a confirmation before clearing');
  });

  it('keeps a hands-on correction parked until the person explicitly approves the block', async () => {
    const h = harness({ handsOn: true, reading: { intent: 'correction', guidance: 'Keep the clear button visible.', reply: 'The plan now keeps the button visible.' } });
    await h.loop.start(h.input, 1);
    await vi.waitFor(() => expect(h.loop.status('chat')?.phase).toBe('waiting-for-you'));
    await h.loop.respond('chat', 'keep that button visible');
    expect(h.builds()).toBe(0);
    expect(h.loop.status('chat')?.phase).toBe('waiting-for-you');
    h.loop.answer('chat', true);
    await settled(h.loop);
    expect(h.builds()).toBe(1);
  });
});
