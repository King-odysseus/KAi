import { describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AgentRunResult } from '@kai/contracts';
import { isolatedLeadReply, leadClosingText, readLeadIntent } from '../apps/desktop/src/main/lead-conversation';

const request: AgentRunRequest = {
  conversationId: 'live-run', prompt: 'the work under way', agent: 'claude', route: 'direct', autonomy: 'autoEdit', maxCostUsd: 2,
};
const completed = (output: string): AgentRunResult => ({ status: 'completed', output, costUsd: 0, conversation: {} as never });

describe('reading one typed message against a run', () => {
  it('returns the reading when the reply fits the shape', async () => {
    const ask = vi.fn(() => Promise.resolve(`some words\n<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'question', reply: 'It is working.' })}`));
    const { reading, problem } = await readLeadIntent({ state: 'the run is working', message: 'what are you doing?', label: 'the Planner', ask });
    expect(reading).toMatchObject({ intent: 'question', reply: 'It is working.' });
    expect(problem).toBe('');
    expect(ask).toHaveBeenCalledOnce();
    // The state and the message are both in front of the model that reads it.
    expect(ask.mock.calls[0][0]).toContain('the run is working');
    expect(ask.mock.calls[0][0]).toContain('what are you doing?');
  });

  it('asks once more with the reason when the reply cannot be read, then says so', async () => {
    const ask = vi.fn(() => Promise.resolve('I am not sure what to say.'));
    const { reading, problem } = await readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask });
    expect(reading).toBeNull();
    expect(problem).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(2);
    // The retry names what was wrong with the first reply, the way the planner retry does.
    expect(ask.mock.calls[1][0]).toContain('could not be used');
  });

  it('uses the settled reading rules when told the run has settled', async () => {
    const ask = vi.fn(() => Promise.resolve(`<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'new-work', reply: 'Noted.', guidance: 'add a confirmation' })}`));
    const { reading } = await readLeadIntent({ state: 'the task settled', message: 'now add it', label: 'the Planner', mode: 'settled', ask });
    expect(reading).toMatchObject({ intent: 'new-work' });
    expect(ask.mock.calls[0][0]).toContain('has settled');
  });
});

describe('answering a side question beside a live run', () => {
  it('never acquires the worker session, budget or tools', async () => {
    const seen: AgentRunRequest[] = [];
    const runtime = { run: (child: AgentRunRequest) => { seen.push(child); return Promise.resolve(completed('done')); }, cancel: () => {} };
    const result = await isolatedLeadReply(request, undefined, runtime, { label: 'the Planner' });
    expect(result.status).toBe('completed');
    const child = seen[0];
    expect(child.conversationId).not.toBe('live-run');
    expect(child.conversationId).toMatch(/^lead_message_/);
    expect(child.freshSession).toBe(true);
    expect(child.autonomy).toBe('plan');
    expect(child.toolRoundLimit).toBe(1);
    expect(child.maxCostUsd).toBeLessThanOrEqual(0.25);
    expect(child.permissionRules).toEqual([{ id: 'lead-message-only', effect: 'deny', tools: ['*'], commands: [], paths: [] }]);
  });

  it('is cancelled with the run and never outlives its timeout', async () => {
    const cancelled: string[] = [];
    const never = new Promise<AgentRunResult>(() => {});
    const runtime = { run: () => never, cancel: (id: string) => { cancelled.push(id); } };
    const controller = new AbortController();
    const pending = isolatedLeadReply(request, controller.signal, runtime, { label: 'the build' });
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(cancelled).toHaveLength(1);

    const timed = isolatedLeadReply(request, undefined, runtime, { label: 'the build', timeoutMs: 20 });
    await expect(timed).rejects.toThrow(/took too long/);
    expect(cancelled).toHaveLength(2);
  });
});

describe('the closing a settled run leaves in the conversation', () => {
  it('only calls work done when it was done', () => {
    expect(leadClosingText('completed', { words: 'The owner page is ready.' })).toBe('The owner page is ready.');
    expect(leadClosingText('completed', { detail: '2 of 2 tasks passed.' })).toBe('2 of 2 tasks passed.');
  });

  it('never dresses a partial, stopped or failed run up as success', () => {
    const partial = leadClosingText('partial', { goal: 'Owner page', detail: '1 of 2 tasks passed.' });
    expect(partial).toContain('only partly done');
    expect(partial).toContain('Owner page');
    expect(partial).toContain('1 of 2 tasks passed');
    const stopped = leadClosingText('stopped', { goal: 'Owner page', detail: '1 of 2 tasks had passed.' });
    expect(stopped).toContain('You stopped the run');
    expect(stopped).toContain('Nothing was marked complete');
    const failed = leadClosingText('failed', { detail: 'The model could not be reached.' });
    expect(failed).toBe('The model could not be reached.');
    expect(failed).not.toMatch(/done|passed|complete/i);
  });
});