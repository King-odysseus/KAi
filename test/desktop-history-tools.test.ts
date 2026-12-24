import { describe, expect, it } from 'vitest';
import { historyNote, MESSAGE_CONVERSATION_TOOL, MESSAGE_CONVERSATION_LIMIT, READ_CONVERSATION_TOOL, windowedHistory, withHistoryTools, type HistoryAccess } from '../apps/desktop/src/main/history-tools';

const turns = Array.from({ length: 12 }, (_, index) => ({
  role: index % 2 === 0 ? 'user' : 'assistant',
  text: index === 5 ? 'We chose zod for the boundary because one place validates.' : `turn ${index + 1} ${'filler '.repeat(40)}`,
}));
const access: HistoryAccess = { turns: async () => turns };

describe('read_history', () => {
  const port = withHistoryTools(undefined, 'conv', access);

  it('is offered, and allowed at every access level', async () => {
    expect((await port.definitions()).map((definition) => (definition as { name: string }).name)).toEqual(['read_history']);
    for (const autonomy of ['plan', 'ask', 'full'] as const) expect(port.policy('read_history', autonomy)).toEqual({ decision: 'allow' });
    expect(port.policy('other', 'plan')).toBeUndefined();
  });

  it('lists the turns with no arguments, newest last', async () => {
    const result = await port.execute('read_history', {});
    const text = String(result?.output);
    expect(text).toContain('1. You were asked: turn 1');
    expect(text).toContain('12. You answered: turn 12');
  });

  it('reads one turn in full, and says when there is no such turn', async () => {
    expect(String((await port.execute('read_history', { turn: 6 }))?.output)).toContain('We chose zod for the boundary');
    expect((await port.execute('read_history', { turn: 99 }))?.ok).toBe(false);
  });

  it('finds the turns that mention a query', async () => {
    const found = String((await port.execute('read_history', { query: 'zod boundary' }))?.output);
    expect(found).toContain('6. You answered');
    expect(found).toContain('zod');
    expect(String((await port.execute('read_history', { query: 'kubernetes' }))?.output)).toContain('No earlier turn mentions');
  });

  it('says so when the conversation has no turns', async () => {
    const empty = withHistoryTools(undefined, 'conv', { turns: async () => [] });
    expect(String((await empty.execute('read_history', {}))?.output)).toBe('This conversation has no earlier turns.');
  });
});

describe('read_conversation and message_conversation', () => {
  const others = [
    { id: 'conv-b', title: 'Beta page', updatedAt: '2026-12-20T10:00:00.000Z' },
    { id: 'conv-c', title: 'Gamma styles', updatedAt: '2026-12-19T10:00:00.000Z' },
  ];
  const turnsOf = (id: string): typeof turns => (id === 'conv-b'
    ? [{ role: 'user', text: 'Restyle the beta page header.' }, { role: 'assistant', text: 'The header uses the beta palette from tokens.css.' }]
    : turns);
  const posted: Array<[string, string, string]> = [];
  const full: HistoryAccess = {
    turns: async (id) => turnsOf(id),
    siblings: async () => others,
    post: async (from, to, text) => { posted.push([from, to, text]); },
  };
  const port = withHistoryTools(undefined, 'conv', full);

  it('offers both tools when the ports exist, and read_conversation is allowed while a note is always asked', async () => {
    expect((await port.definitions()).map((definition) => (definition as { name: string }).name)).toEqual(['read_history', READ_CONVERSATION_TOOL, MESSAGE_CONVERSATION_TOOL]);
    for (const autonomy of ['plan', 'ask', 'full'] as const) {
      expect(port.policy(READ_CONVERSATION_TOOL, autonomy)).toEqual({ decision: 'allow' });
      expect(port.policy(MESSAGE_CONVERSATION_TOOL, autonomy)).toEqual({
        decision: 'ask',
        title: 'Leave a note in another conversation?',
        detail: 'This adds a visible note to another conversation of this project. It does not start a run there.',
        risk: 'high',
      });
    }
  });

  it('offers neither tool when the ports do not exist', async () => {
    const bare = withHistoryTools(undefined, 'conv', { turns: async () => [] });
    expect((await bare.definitions()).map((definition) => (definition as { name: string }).name)).toEqual(['read_history']);
    expect(bare.policy(READ_CONVERSATION_TOOL, 'full')).toBeUndefined();
    expect(bare.policy(MESSAGE_CONVERSATION_TOOL, 'full')).toBeUndefined();
    expect(await bare.execute(READ_CONVERSATION_TOOL, {})).toBeUndefined();
  });

  it('lists the sibling conversations with their number, title and last activity', async () => {
    const output = String((await port.execute(READ_CONVERSATION_TOOL, {}))?.output);
    expect(output).toContain('1. Beta page');
    expect(output).toContain('2. Gamma styles');
    expect(output).toContain('2026-12-20');
    // Itself and helper conversations are not on the list.
    expect(output).not.toContain('conv');
  });

  it('reads another conversation by number and by id, one turn or by query', async () => {
    const byNumber = String((await port.execute(READ_CONVERSATION_TOOL, { conversation: 1, turn: 2 }))?.output);
    expect(byNumber).toContain('beta palette');
    const byId = String((await port.execute(READ_CONVERSATION_TOOL, { conversation: 'conv-b', query: 'palette' }))?.output);
    expect(byId).toContain('You answered');
    expect(byId).toContain('beta palette');
    const missing = await port.execute(READ_CONVERSATION_TOOL, { conversation: 99 });
    expect(missing?.ok).toBe(false);
    expect(missing?.output).toMatchObject({ error: expect.stringContaining('There is no conversation') });
  });

  it('leaves a note when asked, says no run was started, and refuses empty, oversized or foreign notes', async () => {
    const left = await port.execute(MESSAGE_CONVERSATION_TOOL, { conversation: 1, text: 'The beta page now shares the tokens.' });
    expect(left?.ok).toBe(true);
    expect(String(left?.output)).toContain('Beta page');
    expect(String(left?.output)).toContain('No run was started');
    expect(posted).toEqual([['conv', 'conv-b', 'The beta page now shares the tokens.']]);

    const empty = await port.execute(MESSAGE_CONVERSATION_TOOL, { conversation: 1, text: '   ' });
    expect(empty?.ok).toBe(false);
    const tooLong = await port.execute(MESSAGE_CONVERSATION_TOOL, { conversation: 1, text: 'x'.repeat(MESSAGE_CONVERSATION_LIMIT + 1) });
    expect(tooLong?.ok).toBe(false);
    const foreign = await port.execute(MESSAGE_CONVERSATION_TOOL, { conversation: 'conv-z', text: 'hello' });
    expect(foreign?.ok).toBe(false);
    expect(posted).toHaveLength(1);
  });
});

describe('windowedHistory', () => {
  const long = Array.from({ length: 20 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', text: `t${index} ${'x'.repeat(400)}` }));

  it('sends everything when the budget is off or the history is short', () => {
    expect(windowedHistory(long, 0)).toHaveLength(20);
    expect(windowedHistory(long.slice(0, 3), 10)).toHaveLength(3);
  });

  it('keeps the newest turns that fit, always the request, and says how many were left out', () => {
    const windowed = windowedHistory(long, 400);
    expect(windowed.at(-1)).toBe(long[19]);
    expect(windowed.length).toBeLessThan(20);
    expect(windowed.length).toBeGreaterThanOrEqual(3);
    const omitted = 20 - windowed.length;
    expect(windowed[0]!.text.startsWith(historyNote(omitted))).toBe(true);
    expect(windowed[0]!.text).toContain(long[20 - windowed.length]!.text);
  });

  it('never drops below the last two turns before the request', () => {
    expect(windowedHistory(long, 1).length).toBe(3);
  });
});
