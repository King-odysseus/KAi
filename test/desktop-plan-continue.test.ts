import { describe, expect, it } from 'vitest';
import type { AgentRunRequest, ConversationRecord, Plan } from '../packages/contracts/src';
import { parseAgentLine } from '../apps/desktop/src/main/agent-runtime';
import type { AutomationOutcome } from '../apps/desktop/src/main/automation';
import { onlyServers } from '../apps/desktop/src/main/direct-provider-runtime';
import { CHECK_IN_AFTER, continuePlan, continuesPlan, type PlanContinuePorts } from '../apps/desktop/src/main/plan-continue';

const request = { conversationId: 'c1', prompt: 'Redraw the screens', agent: 'codex', execution: 'cli', route: 'direct', autonomy: 'full', clientMessageId: 'm1' } as AgentRunRequest;
const done = (status = 'completed'): AutomationOutcome => ({ result: { status, output: '', conversation: {} }, fixRounds: 0, checkPassed: null, filesChanged: 0 }) as unknown as AutomationOutcome;
const plan = (states: string[], updatedAt = '2030-01-01T00:00:00.000Z'): Plan => ({ schemaVersion: 1, updatedAt, items: states.map((state, index) => ({ text: `Screen ${index + 1}`, state })) }) as Plan;
const chat = (turns: unknown[] = [], events: unknown[] = []): ConversationRecord => ({ turns, events }) as unknown as ConversationRecord;

function ports(plans: Plan[], more: Partial<PlanContinuePorts> = {}): PlanContinuePorts & { sent: AgentRunRequest[]; notes: string[] } {
  const sent: AgentRunRequest[] = [];
  const notes: string[] = [];
  return {
    sent, notes,
    conversation: async () => chat(),
    plan: async () => plans[Math.min(sent.length, plans.length - 1)]!,
    run: async (turn) => { sent.push(turn); return done(); },
    cancelled: () => false,
    note: async (text) => { notes.push(text); },
    ...more,
  };
}
const since = '2029-01-01T00:00:00.000Z';

describe('a normal chat carries on with an unfinished plan', () => {
  it('sends the model back until every step is done', async () => {
    const world = ports([plan(['done', 'active', 'pending']), plan(['done', 'done', 'active']), plan(['done', 'done', 'done'])]);
    await continuePlan(world, request, done(), since);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[0]).toMatchObject({ displaySource: 'kai', autonomy: 'full' });
    expect(world.sent[0]!.prompt).toContain('- Screen 2');
    expect(world.sent[0]).not.toHaveProperty('clientMessageId');
  });
  it('stops after two turns that get nowhere, and says why', async () => {
    const world = ports([plan(['active'])]);
    await continuePlan(world, request, done(), since);
    expect(world.sent).toHaveLength(2);
    expect(world.notes[0]).toContain('changed nothing');
  });
  it('keeps going while turns change things, then asks the person', async () => {
    const drew = { type: 'tool.call', status: 'completed', name: 'mcp_figcraft_create_node', timestamp: '2040-01-01T00:00:00.000Z' };
    const world = ports([plan(['active'])], { conversation: async () => chat([], [drew]) });
    await continuePlan(world, request, done(), since);
    expect(world.sent).toHaveLength(CHECK_IN_AFTER);
    expect(world.notes[0]).toContain('Send "continue"');
  });
  it('leaves alone an old plan, a question to the person, a failed run and a Stop', async () => {
    for (const [world, outcome] of [
      [ports([plan(['active'], '2000-01-01T00:00:00.000Z')]), done()],
      [ports([plan(['active'])], { conversation: async () => chat([{ role: 'assistant', awaitingAnswer: true }]) }), done()],
      [ports([plan(['active'])]), done('failed')],
      [ports([plan(['active'])], { cancelled: () => true }), done()],
    ] as const) {
      await continuePlan(world, request, outcome, since);
      expect(world.sent).toHaveLength(0);
    }
  });
  it('applies to a command-line agent in a chat, not to the engines that run their own loop', () => {
    expect(continuesPlan(request, chat())).toBe(true);
    expect(continuesPlan({ ...request, execution: 'api' }, chat())).toBe(false);
    expect(continuesPlan({ ...request, autonomy: 'plan' }, chat())).toBe(false);
    expect(continuesPlan(request, { ...chat(), origin: { kind: 'crew' } } as ConversationRecord)).toBe(false);
  });
});

describe('outside tools', () => {
  it('shows a Codex call in the chat, with its start and finish paired and no picture kept', () => {
    const item = { id: 'item_1', type: 'mcp_tool_call', server: 'figcraft', tool: 'screenshot', arguments: { ids: [1] }, result: null, error: null, status: 'in_progress' };
    expect(parseAgentLine(JSON.stringify({ type: 'item.started', item }), 'codex').tools).toEqual([{ name: 'mcp_figcraft_screenshot', callId: 'item_1', input: { ids: [1] }, status: 'started' }]);
    const finished = parseAgentLine(JSON.stringify({ type: 'item.completed', item: { ...item, status: 'completed', result: { content: [{ type: 'image', data: 'x'.repeat(100_000) }] } } }), 'codex').tools![0]!;
    expect(finished).toMatchObject({ callId: 'item_1', status: 'completed', output: { output: '[image]' } });
    const command = { id: 'item_2', type: 'command_execution', command: 'dir', exit_code: 0 };
    expect(parseAgentLine(JSON.stringify({ type: 'item.completed', item: command }), 'codex').tools![0]).toMatchObject({ callId: 'item_2' });
  });
  it('gives the writer only the named server, without asking', async () => {
    const asked: string[] = [];
    const tools = onlyServers({
      definitions: async () => [{ name: 'mcp_figcraft_create_node' }, { name: 'mcp_kai-terminal_terminal_run' }],
      policy: (_name, autonomy) => { asked.push(autonomy); return { decision: 'allow' }; },
      execute: async () => 'ran',
    }, ['figcraft']);
    expect(await tools.definitions()).toEqual([{ name: 'mcp_figcraft_create_node' }]);
    expect(tools.policy('mcp_figcraft_create_node', 'autoEdit')).toEqual({ decision: 'allow' });
    expect(asked).toEqual(['full']);
    expect(tools.policy('mcp_kai-terminal_terminal_run', 'autoEdit')).toBeUndefined();
    expect(await tools.execute('mcp_kai-terminal_terminal_run', {})).toBeUndefined();
  });
});
