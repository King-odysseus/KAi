import { randomUUID } from 'node:crypto';
import type { AgentRunRequest, AgentRunResult, ConversationRecord } from '@kai/contracts';
import type { ArchitectLoopPorts } from './architect-loop';

/** Ordered writes reload the record at the boundary, preserving completed worker turns. */
export function architectConversationPorts(store: {
  get(id: string): Promise<ConversationRecord | null>;
  save(record: ConversationRecord): Promise<void>;
}, changed: (id: string) => void): Pick<ArchitectLoopPorts, 'loadConversation' | 'saveDialogue' | 'saveClosing' | 'rememberSplit'> {
  const tails = new Map<string, Promise<void>>();
  const update = (id: string, change: (record: ConversationRecord) => ConversationRecord): Promise<void> => {
    const previous = tails.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const record = await store.get(id);
      if (!record) throw new Error('The Architect conversation no longer exists.');
      await store.save(change(record));
      changed(id);
    });
    tails.set(id, next);
    void next.finally(() => { if (tails.get(id) === next) tails.delete(id); }).catch(() => undefined);
    return next;
  };
  return {
    loadConversation: (id) => store.get(id),
    rememberSplit: (id, split, input) => update(id, (record) => ({ ...record, architect: split,
      ...(input ? { architectTask: input.prompt, architectClosing: undefined } : {}), updatedAt: new Date().toISOString() })),
    saveDialogue: (id, turns) => update(id, (record) => {
      const ids = new Set(record.turns.map((turn) => turn.id));
      const at = new Date().toISOString();
      const additions = turns.filter((turn) => !turn.id || !ids.has(turn.id)).map((turn) => ({
        id: turn.id ?? `architect_${randomUUID()}`, role: turn.role, text: turn.text, createdAt: at,
        ...(turn.clientMessageId ? { clientMessageId: turn.clientMessageId } : {}),
      }));
      return { ...record, updatedAt: at, turns: [...record.turns, ...additions] };
    }),
    saveClosing: (id, closing, deliveryId) => update(id, (record) => {
      const turnId = `architect_delivery_${deliveryId ?? randomUUID()}`;
      if (record.turns.some((turn) => turn.id === turnId)) return record;
      const at = new Date().toISOString();
      return { ...record, architectClosing: closing, updatedAt: at,
        turns: [...record.turns, { id: turnId, role: 'assistant', text: closing.text, createdAt: at }] };
    }),
  };
}

/** Side questions never acquire the worker's conversation or provider session. */
export async function isolatedArchitectReply(request: AgentRunRequest, signal: AbortSignal | undefined, runtime: {
  run(request: AgentRunRequest): Promise<AgentRunResult>;
  cancel(id: string): void;
}, timeoutMs = 90_000): Promise<AgentRunResult> {
  signal?.throwIfAborted();
  const child: AgentRunRequest = { ...request, conversationId: `architect_message_${randomUUID()}`,
    autonomy: 'plan', freshSession: true, toolRoundLimit: 1, maxCostUsd: Math.min(request.maxCostUsd ?? 0.25, 0.25),
    permissionRules: [{ id: 'architect-message-only', effect: 'deny', tools: ['*'], commands: [], paths: [] }] };
  let rejectStop: (reason: Error) => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  const stop = () => { runtime.cancel(child.conversationId); rejectStop(new Error('Architect message cancelled.')); };
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { runtime.cancel(child.conversationId); rejectStop(new Error('The Architect took too long to answer. Retry your message.')); }, timeoutMs);
  try { return await Promise.race([runtime.run(child), interrupted]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}
