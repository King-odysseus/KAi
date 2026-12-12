import { describe, expect, it, vi } from 'vitest';
import {
  ARCHITECT_MESSAGE_SENTINEL, ARCHITECT_BRIEF_SENTINEL, ARCHITECT_VERDICT_SENTINEL, architectRunInputSchema, conversationRecordV1Schema, hasArchitectConversation,
  type AgentRunRequest, type ArchitectSplit, type ConversationRecord,
} from '@kai/contracts';
import { architectConversationPorts, isolatedArchitectReply } from '../apps/desktop/src/main/architect-conversation';
import { ArchitectLoop } from '../apps/desktop/src/main/architect-loop';

const split: ArchitectSplit = { enabled: true, architect: { execution: 'cli', agent: 'qwen' },
  implementer: { execution: 'cli', agent: 'codex' }, fallback: null };
function record(): ConversationRecord {
  return conversationRecordV1Schema.parse({ schemaVersion: 1, id: 'chat', projectId: 'project', title: 'Chat controls',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', archived: false, unread: false,
    activeAgent: 'qwen', route: 'proxy', autonomy: 'full', execution: 'cli', architect: split,
    architectTask: 'Improve the chat clearer', architectClosing: { outcome: 'completed', text: 'The chat clearer is ready.' },
    turns: [{ id: 'decision', role: 'user', text: 'Keep the clear button visible.', createdAt: '2026-01-01T00:00:00.000Z' }], events: [] });
}
function memory() {
  let saved = record();
  const store = { get: async () => structuredClone(saved), save: vi.fn(async (next: ConversationRecord) => { saved = conversationRecordV1Schema.parse(next); }) };
  const changed = vi.fn();
  return { store, changed, ports: architectConversationPorts(store, changed), read: () => saved };
}
const request: AgentRunRequest = { conversationId: 'chat', prompt: 'What is happening?', agent: 'qwen', execution: 'cli', route: 'proxy', autonomy: 'full' };

describe('Architect desktop conversation adapters', () => {
  it('routes an existing task through conversation after completion and restart, with first-task startup intact', () => {
    expect(hasArchitectConversation(split, record())).toBe(true);
    expect(hasArchitectConversation(split, {}, { phase: 'finished' })).toBe(true);
    expect(hasArchitectConversation(split, {}, { phase: 'waiting-for-you' })).toBe(true);
    expect(hasArchitectConversation(split, {})).toBe(false);
    expect(hasArchitectConversation({ ...split, enabled: false }, record())).toBe(false);
  });

  it('orders dialogue and closing writes and deduplicates retried deliveries', async () => {
    const h = memory();
    const user = { id: 'message', role: 'user' as const, text: 'What changed?', clientMessageId: 'queue-1' };
    await Promise.all([
      h.ports.saveDialogue!('chat', [user]),
      h.ports.saveDialogue!('chat', [{ id: 'answer', role: 'assistant', text: 'The clear button stays visible.' }]),
      h.ports.saveClosing!('chat', { outcome: 'completed', text: 'The control is ready.' }, 'run-1'),
    ]);
    await h.ports.saveDialogue!('chat', [user]);
    await h.ports.saveClosing!('chat', { outcome: 'completed', text: 'The control is ready.' }, 'run-1');
    expect(h.read().turns.map((turn) => turn.id)).toEqual(['decision', 'message', 'answer', 'architect_delivery_run-1']);
    expect(h.read().turns[1]?.clientMessageId).toBe('queue-1');
    expect(h.read().turns.at(-1)?.text).toBe('The control is ready.');
    expect(h.read().architectClosing?.outcome).toBe('completed');
    expect(h.read().updatedAt > h.read().createdAt).toBe(true);
  });

  it('allows a failed persistence operation to be retried without duplicating a message', async () => {
    const h = memory();
    h.store.save.mockRejectedValueOnce(new Error('Disk busy'));
    const turn = { id: 'retry-me', role: 'user' as const, text: 'Continue please' };
    await expect(h.ports.saveDialogue!('chat', [turn])).rejects.toThrow('Disk busy');
    await h.ports.saveDialogue!('chat', [turn]);
    expect(h.read().turns.filter((item) => item.id === 'retry-me')).toHaveLength(1);
  });

  it('isolates side requests from the worker session and forces read-only bounded execution', async () => {
    const run = vi.fn(async (_child: AgentRunRequest) => ({ conversation: record(), status: 'completed' as const, output: 'Working.' }));
    await isolatedArchitectReply(request, undefined, { run, cancel: vi.fn() });
    const child = run.mock.calls[0]?.[0] as unknown as AgentRunRequest;
    expect(child.conversationId).not.toBe('chat');
    expect(child.route).toBe('proxy');
    expect(child.autonomy).toBe('plan');
    expect(child.freshSession).toBe(true);
    expect(child.permissionRules?.[0]?.effect).toBe('deny');
    expect(child.toolRoundLimit).toBe(1);
    expect(child.maxCostUsd).toBeGreaterThan(0);
    expect(request.autonomy).toBe('full');
  });

  it('cancels the isolated request, never the parent, when the run stops', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const run = vi.fn((_request: AgentRunRequest) => new Promise<never>(() => {}));
    const reply = isolatedArchitectReply(request, controller.signal, { run, cancel });
    controller.abort();
    await expect(reply).rejects.toThrow('cancelled');
    expect(cancel).toHaveBeenCalledWith(expect.stringMatching(/^architect_message_/));
    expect(cancel).not.toHaveBeenCalledWith('chat');
  });

  it('times out an unresponsive side request and cancels it', async () => {
    const cancel = vi.fn();
    await expect(isolatedArchitectReply(request, undefined, { run: () => new Promise<never>(() => {}), cancel }, 5)).rejects.toThrow('too long');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rehydrates the saved task and conversation after restart without rebuilding it', async () => {
    const h = memory();
    const runAgent = vi.fn(async () => { throw new Error('A question must not start work'); });
    const side = vi.fn(async (_child: AgentRunRequest) => ({ conversation: h.read(), status: 'completed' as const,
      output: `${ARCHITECT_MESSAGE_SENTINEL} ${JSON.stringify({ intent: 'question', reply: 'The clear button remains visible, as you requested.' })}` }));
    const loop = new ArchitectLoop({ ...h.ports, runAgent, runIsolated: side, ready: async () => ({ ready: true }),
      cancelAgent: () => false, announce: () => {}, now: () => Date.now(), reviewMaterial: async () => '' });
    await loop.respond('chat', 'what did you change?', 7, 'queued-question');
    await loop.respond('chat', 'what did you change?', 7, 'queued-question');
    expect(runAgent).not.toHaveBeenCalled();
    expect(side).toHaveBeenCalledOnce();
    expect(side.mock.calls[0]?.[0]?.prompt).toContain('Keep the clear button visible.');
    expect(side.mock.calls[0]?.[0]?.route).toBe('proxy');
    expect(h.read().turns.filter((turn) => turn.clientMessageId === 'queued-question')).toHaveLength(1);
    expect(h.read().turns.at(-1)?.text).toContain('as you requested');
  });

  it('preserves live dialogue when the worker saves its original conversation snapshot', async () => {
    const h = memory();
    let release = () => {};
    let building = false;
    let builds = 0;
    const loop = new ArchitectLoop({ ...h.ports,
      runIsolated: async () => ({ conversation: h.read(), status: 'completed',
        output: `${ARCHITECT_MESSAGE_SENTINEL} ${JSON.stringify({ intent: 'question', reply: 'I am changing the clear button.' })}` }),
      runAgent: async (input) => {
        if (input.freshSession) return { conversation: h.read(), status: 'completed', output: input.prompt.includes('reviewing the Implementer')
          ? `${ARCHITECT_VERDICT_SENTINEL} ${JSON.stringify({ verdict: 'approve', summary: 'The clear button is ready.', corrections: [] })}`
          : `${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Improve the clear button', files: ['src/chat.ts'], avoid: [], doneChecks: ['The clear button stays visible'] })}` };
        builds += 1;
        const snapshot = await h.store.get();
        building = true;
        await new Promise<void>((resolve) => { release = resolve; });
        building = false;
        snapshot.turns.push({ id: 'worker-result', role: 'assistant', text: 'Updated the button.', createdAt: new Date().toISOString() });
        await h.store.save(snapshot);
        return { conversation: snapshot, status: 'completed', output: 'Updated the button.' };
      }, ready: async () => ({ ready: true }), cancelAgent: () => { release(); return true; },
      reviewMaterial: async () => `--- src/chat.ts\n+ revision ${builds}`, fingerprint: async () => `revision-${builds}`,
      announce: () => {}, now: () => Date.now(),
    });
    await loop.start(architectRunInputSchema.parse({ ...request, projectId: 'project', split, prompt: 'Improve the clear button' }), 7);
    await vi.waitFor(() => expect(building).toBe(true));
    await loop.respond('chat', 'what are you doing?', 7, 'live-question');
    expect(h.read().turns.some((turn) => turn.clientMessageId === 'live-question')).toBe(false);
    release();
    await vi.waitFor(() => expect(loop.isRunning('chat')).toBe(false));
    expect(h.read().turns.some((turn) => turn.id === 'worker-result')).toBe(true);
    expect(h.read().turns.filter((turn) => turn.clientMessageId === 'live-question')).toHaveLength(1);
    expect(h.read().turns.some((turn) => turn.text === 'I am changing the clear button.')).toBe(true);
    expect(h.read().turns.at(-1)?.id).toMatch(/^architect_delivery_/);
  });
});
