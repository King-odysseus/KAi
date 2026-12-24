import type { ExternalToolPort, ProjectToolExecution, ProjectToolPolicy } from './project-tools';

/**
 * Earlier turns of a conversation, read when a model asks instead of sent with every request. A local model pays for
 * every token it is sent in time as well as context, so a run carries the recent turns and looks the rest up here. The
 * turns are the ones on disk, so a turn already folded into a summary can still be read in full.
 */
export interface HistoryAccess {
  turns(conversationId: string): Promise<ReadonlyArray<{ role: string; text: string; toolDigest?: string | undefined }>>;
  /** The other conversations of the same project as `conversationId`, most recent first. When absent, the sibling tools are not offered. */
  siblings?(conversationId: string): Promise<ReadonlyArray<{ id: string; title: string; updatedAt: string }>>;
  /** Leaves a visible note in another conversation of the same project. It must never start a run there. */
  post?(fromConversationId: string, toConversationId: string, text: string): Promise<void>;
}

export const READ_HISTORY_TOOL = 'read_history';
export const READ_CONVERSATION_TOOL = 'read_conversation';
export const MESSAGE_CONVERSATION_TOOL = 'message_conversation';
/** The longest note `message_conversation` carries. */
export const MESSAGE_CONVERSATION_LIMIT = 2_000;
const MAX_TURN_CHARACTERS = 6_000;
const INDEX_ENTRIES = 40;
const MATCHES = 5;

export function historyNote(omitted: number): string {
  return `[${omitted} earlier ${omitted === 1 ? 'turn is' : 'turns are'} not shown, to keep this request small. Call ${READ_HISTORY_TOOL} to list them, to read one by number, or to search them.]`;
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

/** Reads turns the way `read_history` does: list them, read one by number, or search them. Shared with `read_conversation`. */
async function readTurns(
  access: HistoryAccess,
  targetId: string,
  args: Record<string, unknown>,
  self: boolean,
): Promise<ProjectToolExecution> {
  const turns = await access.turns(targetId).catch(() => []);
  const nothing = self ? 'This conversation has no earlier turns.' : 'That conversation has no turns.';
  if (turns.length === 0) return { ok: true, output: nothing };
  const label = (index: number): string => `${index + 1}. ${turns[index]!.role === 'user' ? 'You were asked' : 'You answered'}`;

  if (typeof args.turn === 'number' && Number.isInteger(args.turn)) {
    const turn = turns[args.turn - 1];
    if (!turn) return { ok: false, output: { error: `There is no turn ${args.turn}; ${self ? 'this conversation has' : 'that conversation has'} ${turns.length}.` } };
    const body = turn.toolDigest ? `${turn.text}\n\n[What this turn did]\n${turn.toolDigest}` : turn.text;
    return { ok: true, output: `${label(args.turn - 1)}:\n${body.slice(0, MAX_TURN_CHARACTERS)}${body.length > MAX_TURN_CHARACTERS ? '\n[cut]' : ''}` };
  }

  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  if (query) {
    const words = query.split(/\s+/).filter((word) => word.length > 2);
    const needles = words.length ? words : [query];
    const scored = turns
      .map((turn, index) => {
        const lower = `${turn.text}\n${turn.toolDigest ?? ''}`.toLowerCase();
        return { index, hits: needles.filter((word) => lower.includes(word)).length, lower };
      })
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.index - a.index)
      .slice(0, MATCHES);
    if (scored.length === 0) return { ok: true, output: self ? `No earlier turn mentions "${query}".` : `No turn in that conversation mentions "${query}".` };
    return {
      ok: true,
      output: scored.map((entry) => {
        const at = Math.max(0, entry.lower.indexOf(needles.find((word) => entry.lower.includes(word)) ?? ''));
        const source = `${turns[entry.index]!.text}\n${turns[entry.index]!.toolDigest ?? ''}`;
        return `${label(entry.index)}: …${oneLine(source.slice(Math.max(0, at - 150), at + 350), 500)}…`;
      }).join('\n\n'),
    };
  }

  const start = Math.max(0, turns.length - INDEX_ENTRIES);
  const lines = turns.slice(start).map((turn, offset) => `${label(start + offset)}: ${oneLine(turn.text, 110)}`);
  return { ok: true, output: `${start > 0 ? `(the ${turns.length - start} most recent of ${turns.length} turns)\n` : ''}${lines.join('\n')}` };
}

/** The id a `conversation` argument names: the number from the sibling list, or an id that is on the list. */
function resolveTarget(siblings: ReadonlyArray<{ id: string }>, wanted: unknown): string | undefined {
  if (typeof wanted === 'number' && Number.isInteger(wanted)) return siblings[wanted - 1]?.id;
  if (typeof wanted === 'string' && siblings.some((entry) => entry.id === wanted)) return wanted;
  return undefined;
}

export function withHistoryTools(port: ExternalToolPort | undefined, conversationId: string, access: HistoryAccess): ExternalToolPort {
  const definition = {
    type: 'function',
    name: READ_HISTORY_TOOL,
    description: 'Read earlier turns of this conversation that are not in the request. With no arguments it lists them; with `turn` it returns one in full; with `query` it returns the turns that mention those words.',
    parameters: {
      type: 'object',
      properties: {
        turn: { type: 'integer', description: 'The number of a turn to read in full (1 is the first).' },
        query: { type: 'string', description: 'Words to look for in earlier turns.' },
      },
      additionalProperties: false,
    },
  };
  // The two conversation tools exist only when the port behind them does: a run with no sibling access is offered
  // nothing it could not use.
  const siblingDefinition = access.siblings ? {
    type: 'function',
    name: READ_CONVERSATION_TOOL,
    description: 'Read the other conversations of this project. With no arguments it lists them with their number, title and last activity; with `conversation` (the number from the list, or an id) and optionally `turn` or `query` it reads that conversation the way read_history reads this one.',
    parameters: {
      type: 'object',
      properties: {
        conversation: { description: 'The number of a conversation from the list, or its id. Leave out to list the conversations.' },
        turn: { type: 'integer', description: 'The number of a turn to read in full (1 is the first).' },
        query: { type: 'string', description: 'Words to look for in that conversation.' },
      },
      additionalProperties: false,
    },
  } : undefined;
  const messageDefinition = access.post ? {
    type: 'function',
    name: MESSAGE_CONVERSATION_TOOL,
    description: `Leave a visible note in another conversation of this project. The note is added to that conversation's transcript, labelled as coming from this one; it never starts a run there. The person is asked before every note.`,
    parameters: {
      type: 'object',
      properties: {
        conversation: { description: 'The number of a conversation from the read_conversation list, or its id.' },
        text: { type: 'string', description: `The note, at most ${MESSAGE_CONVERSATION_LIMIT} characters.` },
      },
      required: ['conversation', 'text'],
      additionalProperties: false,
    },
  } : undefined;
  const extra = [siblingDefinition, messageDefinition].filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  return {
    definitions: async () => [...(port ? await port.definitions().catch(() => []) : []), definition, ...extra],
    policy: (name, autonomy): ProjectToolPolicy | undefined => {
      if (name === READ_HISTORY_TOOL || (name === READ_CONVERSATION_TOOL && access.siblings)) return { decision: 'allow' };
      // A note in another conversation is always asked about, at every access level: it is written where someone
      // else will read it, and no run is ever started by it.
      if (name === MESSAGE_CONVERSATION_TOOL && access.post) return { decision: 'ask', title: 'Leave a note in another conversation?', detail: 'This adds a visible note to another conversation of this project. It does not start a run there.', risk: 'high' };
      return port?.policy(name, autonomy);
    },
    execute: async (name, input, signal): Promise<ProjectToolExecution | undefined> => {
      if (name === READ_HISTORY_TOOL) {
        const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
        return readTurns(access, conversationId, args, true);
      }
      if (name === READ_CONVERSATION_TOOL && access.siblings) {
        const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
        const siblings = await access.siblings(conversationId).catch(() => []);
        if (args.conversation === undefined) {
          if (siblings.length === 0) return { ok: true, output: 'This project has no other conversations.' };
          return { ok: true, output: siblings.map((entry, index) => `${index + 1}. ${entry.title} (last active ${entry.updatedAt})`).join('\n') };
        }
        const wanted = resolveTarget(siblings, args.conversation);
        if (!wanted) return { ok: false, output: { error: `There is no conversation ${JSON.stringify(args.conversation)} in this project; call read_conversation with no arguments to list them.` } };
        return readTurns(access, wanted, args, false);
      }
      if (name === MESSAGE_CONVERSATION_TOOL && access.post) {
        const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
        const siblings = await access.siblings?.(conversationId).catch(() => []) ?? [];
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!text) return { ok: false, output: { error: 'The note is empty. Call message_conversation again with the text to leave.' } };
        if (text.length > MESSAGE_CONVERSATION_LIMIT) return { ok: false, output: { error: `The note is ${text.length} characters; the limit is ${MESSAGE_CONVERSATION_LIMIT}. Shorten it and call again.` } };
        const wanted = resolveTarget(siblings, args.conversation);
        if (!wanted) return { ok: false, output: { error: `There is no conversation ${JSON.stringify(args.conversation)} in this project; call read_conversation with no arguments to list them.` } };
        try {
          await access.post(conversationId, wanted, text);
        } catch (error) {
          return { ok: false, output: { error: error instanceof Error ? error.message : String(error) } };
        }
        const title = siblings.find((entry) => entry.id === wanted)?.title ?? wanted;
        return { ok: true, output: `The note was left in "${title}". No run was started there; the person will see it in that conversation.` };
      }
      return port?.execute(name, input, signal);
    },
  };
}


/**
 * The turns a local model is sent: the newest that fit `budget` tokens (at least the last two before the request), with
 * a note on the first saying how many were left out and how to read them. A budget of 0 sends everything, as before.
 */
export function windowedHistory<T extends { role: string; text: string }>(turns: readonly T[], budget: number): T[] {
  if (budget <= 0 || turns.length <= 3) return [...turns];
  const current = turns[turns.length - 1]!;
  const earlier = turns.slice(0, -1);
  let used = 0;
  let keepFrom = earlier.length;
  while (keepFrom > 0) {
    const cost = Math.ceil(earlier[keepFrom - 1]!.text.length / 4);
    if (earlier.length - keepFrom >= 2 && used + cost > budget) break;
    used += cost;
    keepFrom -= 1;
  }
  if (keepFrom === 0) return [...turns];
  const kept = earlier.slice(keepFrom);
  const first = kept[0]!;
  return [{ ...first, text: `${historyNote(keepFrom)}\n\n${first.text}` }, ...kept.slice(1), current];
}
