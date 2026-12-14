import { describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AgentRunResult } from '@kai/contracts';
import { asksFor, deliveryNote, deliveryPrompt, deliveryShortfall, isolatedLeadReply, leadClosingText, readLeadIntent, type DeliveryGitFacts } from '../apps/desktop/src/main/lead-conversation';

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

  it('does not call the fallback when the first reply reads', async () => {
    const ask = vi.fn(() => Promise.resolve(`<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'answer', carryOn: true, reply: 'It is working.' })}`));
    const fallback = vi.fn(() => Promise.resolve('never used'));
    const { reading, problem } = await readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask, fallback });
    expect(reading).toMatchObject({ intent: 'answer' });
    expect(problem).toBe('');
    expect(ask).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('reads on the fallback model after the lead model’s two replies could not be used', async () => {
    const ask = vi.fn(() => Promise.resolve('I am not sure what to say.'));
    const fallback = vi.fn(() => Promise.resolve(`<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'question', reply: 'The other model read it.' })}`));
    const { reading, problem } = await readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask, fallback });
    expect(reading).toMatchObject({ intent: 'question', reply: 'The other model read it.' });
    expect(problem).toBe('');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledOnce();
    // The fallback gets the same first prompt with the reason the last reply could not be used.
    expect(fallback.mock.calls[0][0]).toContain('hi');
    expect(fallback.mock.calls[0][0]).toContain('could not be used');
  });

  it('reads on the fallback model once when the lead model could not be reached', async () => {
    const ask = vi.fn(() => Promise.reject(new Error('the model is offline')));
    const fallback = vi.fn(() => Promise.resolve(`<<KAI_MESSAGE>> ${JSON.stringify({ intent: 'question', reply: 'The other model read it.' })}`));
    const { reading, problem } = await readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask, fallback });
    expect(reading).toMatchObject({ intent: 'question' });
    expect(problem).toBe('');
    expect(ask).toHaveBeenCalledOnce();
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('rethrows the original error when the fallback could not be reached either', async () => {
    const ask = vi.fn(() => Promise.reject(new Error('the model is offline')));
    const fallback = vi.fn(() => Promise.reject(new Error('the other model is offline')));
    await expect(readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask, fallback })).rejects.toThrow('the model is offline');
  });

  it('gives up with the problem named when the fallback’s reply could not be read either', async () => {
    const ask = vi.fn(() => Promise.resolve('I am not sure what to say.'));
    const fallback = vi.fn(() => Promise.resolve('still not usable'));
    const { reading, problem } = await readLeadIntent({ state: 'state', message: 'hi', label: 'the build', ask, fallback });
    expect(reading).toBeNull();
    expect(problem).toBeTruthy();
    expect(fallback).toHaveBeenCalledOnce();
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

describe('the delivery check against the project’s own git', () => {
  const facts = (over: Partial<DeliveryGitFacts> = {}): DeliveryGitFacts => ({ head: 'abc123', dirty: 0, ahead: 0, upstream: true, ...over });

  it('reads commit and push out of the person’s words, on word boundaries', () => {
    expect(asksFor('commit push and rebuild')).toEqual({ commit: true, push: true });
    expect(asksFor('Commit the changes')).toEqual({ commit: true, push: false });
    expect(asksFor('push it')).toEqual({ commit: false, push: true });
    expect(asksFor('pushed and committed already')).toEqual({ commit: true, push: true });
    // "rebuild" and "repackage" carry neither word whole, so neither is asked for.
    expect(asksFor('rebuild the app')).toEqual({ commit: false, push: false });
    expect(asksFor('')).toEqual({ commit: false, push: false });
  });

  it('says nothing when the request asked for neither, or the facts cannot be checked', () => {
    expect(deliveryShortfall('rebuild the app', facts(), facts({ head: 'def456' }))).toBeNull();
    // Not a git repo, or the read failed: nothing can be checked, so nothing is claimed missing.
    expect(deliveryShortfall('commit push', null, null)).toBeNull();
    expect(deliveryShortfall('commit', facts(), null)).toBeNull();
    expect(deliveryShortfall('commit', null, facts())).toBeNull();
  });

  it('names a commit that never happened, with the files it left behind', () => {
    const same = deliveryShortfall('commit and push', facts({ dirty: 2 }), facts({ dirty: 2 }));
    expect(same).toContain("KAI's own check found no new commit");
    expect(same).toContain('the latest commit is the same as before the run');
    expect(same).toContain('2 changed file(s) are still uncommitted');
    // One file is still named as still uncommitted.
    expect(deliveryShortfall('commit', facts({ dirty: 1 }), facts({ dirty: 1 }))).toContain('1 changed file(s) are still uncommitted');
    // A tree with changes that were committed away elsewhere still names only the missing commit.
    expect(deliveryShortfall('commit', facts({ dirty: 3 }), facts())).toBe('KAI\'s own check found no new commit: the latest commit is the same as before the run.');
    // Nothing to commit before the run: the same head is not a shortfall.
    expect(deliveryShortfall('commit', facts(), facts())).toBeNull();
  });

  it('names commits left unpushed and a missing remote branch', () => {
    const ahead = deliveryShortfall('push', facts({ head: 'abc123' }), facts({ head: 'def456', ahead: 2 }));
    expect(ahead).toBe('KAI\'s own check found 2 commit(s) not pushed to the remote yet.');
    expect(deliveryShortfall('push', facts(), facts({ ahead: 1 }))).toBe('KAI\'s own check found 1 commit(s) not pushed to the remote yet.');
    expect(deliveryShortfall('push', facts(), facts({ upstream: false, ahead: null }))).toBe('KAI\'s own check found no remote branch to push to, so nothing was pushed.');
    // A commit asked for that really landed is not called missing, even with files still dirty.
    expect(deliveryShortfall('commit', facts(), facts({ head: 'def456', dirty: 3 }))).toBeNull();
  });

  it('stays quiet when the commit and push the run was asked for really happened', () => {
    expect(deliveryShortfall('commit push and rebuild', facts({ head: 'abc123', dirty: 2 }), facts({ head: 'def456', dirty: 0, ahead: 0, upstream: true }))).toBeNull();
  });
});

describe('the note a delivery that worked leaves in the project’s notes', () => {
  it('names the commands the run found in its own words, once each and at most six', () => {
    const note = deliveryNote('commit push and rebuild',
      'I ran `npm run dist` and it passed. Then `npm run dist` again, and `git add -A`, `git commit -m done`, `git push`, `npm test`, `pnpm build`, `node scripts/x.js`, `make install` and `pwsh ./a.ps1`.');
    expect(note).toBe('Delivery that worked: "commit push and rebuild" -> npm run dist; git add -A; git commit -m done; git push; npm test; pnpm build');
  });

  it('keeps a path that ends in an executable as a command even when the span starts with something else', () => {
    expect(deliveryNote('rebuild', 'The installer ran `open C:\\tools\\setup.exe` and finished.')).toContain('-> open C:\\tools\\setup.exe');
  });

  it('falls back to the output’s first sentence when no command can be named', () => {
    const note = deliveryNote('rebuild the app', 'The build passed cleanly.\nIt also installed.');
    expect(note).toBe('Delivery that worked: "rebuild the app" -> The build passed cleanly.');
  });

  it('stays short: the request is cut to 120 chars and the whole note to 400', () => {
    const long = 'a'.repeat(300);
    expect(deliveryNote(long, 'nothing useful here.')).toBe(`Delivery that worked: "${'a'.repeat(120)}" -> nothing useful here.`);
    const many = Array.from({ length: 9 }, (_, index) => `\`npm run task${index}\``).join(' ');
    const capped = deliveryNote(long, many);
    expect(capped.length).toBeLessThanOrEqual(400);
    expect(capped).toContain('npm run task0; npm run task1; npm run task2; npm run task3; npm run task4; npm run task5');
    expect(capped).not.toContain('task6');
  });
});

describe('what the delivery prompt tells the run about earlier deliveries', () => {
  it('carries the earlier notes only when there are some', () => {
    const without = deliveryPrompt('commit push', { goal: 'Owner page', project: 'kai' });
    expect(without).not.toContain('What worked for this project');
    const withNotes = deliveryPrompt('commit push', { goal: 'Owner page', project: 'kai', notes: ['Delivery that worked: "push" -> git push'] });
    expect(withNotes).toContain("What worked for this project's deliveries before (reuse these commands when they fit the request):");
    expect(withNotes).toContain('- Delivery that worked: "push" -> git push');
    // The four most recent, newest last.
    const many = deliveryPrompt('rebuild', { notes: ['old', 'second', 'third', 'fourth', 'fifth'].map((note) => `Delivery that worked: "${note}" -> x`) });
    expect(many).toContain('- Delivery that worked: "second" -> x');
    expect(many).toContain('- Delivery that worked: "fifth" -> x');
    expect(many).not.toContain('- Delivery that worked: "old" -> x');
  });

  it('gates a force-close rather than banning it, to make an install work', () => {
    const prompt = deliveryPrompt('rebuild and install app', {});
    expect(prompt).toContain('KAI gates these commands');
    expect(prompt).toContain('ask the person to close it');
  });
});
