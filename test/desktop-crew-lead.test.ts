import { describe, expect, it } from 'vitest';
import { buildCrewLeadPrompt, parseCrewLeadReply } from '../apps/desktop/src/main/crew-lead';

describe('crew Lead chat parser', () => {
  it('reads a reply, and keeps ready and goal when given', () => {
    const read = parseCrewLeadReply(JSON.stringify({
      reply: 'Who signs in to it?',
      ready: false,
      goal: '',
    }))!;
    expect(read.reply).toBe('Who signs in to it?');
    expect(read.ready).toBe(false);
    expect(read.goal).toBe('');
  });

  it('carries the brief when the Lead is ready', () => {
    const read = parseCrewLeadReply(JSON.stringify({
      reply: 'Here is what I will hand the crew.',
      ready: true,
      goal: 'Build a log viewer with search and sign-in. Done when the tests pass.',
    }))!;
    expect(read.ready).toBe(true);
    expect(read.goal).toContain('log viewer');
  });

  it('treats a missing or non-true ready as not ready', () => {
    expect(parseCrewLeadReply(JSON.stringify({ reply: 'Still thinking.' }))!.ready).toBe(false);
    expect(parseCrewLeadReply(JSON.stringify({ reply: 'Still thinking.', ready: 'yes' }))!.ready).toBe(false);
  });

  it('reads nothing from prose with no reply field', () => {
    expect(parseCrewLeadReply('I think we should build a log viewer.')).toBeNull();
    expect(parseCrewLeadReply(JSON.stringify({ ready: true, goal: 'x' }))).toBeNull();
  });

  it('includes the conversation so far and the brief in the prompt', () => {
    const { system, user } = buildCrewLeadPrompt({
      message: 'A tool to read our logs.',
      history: [
        { role: 'user', text: 'I want a log viewer.' },
        { role: 'assistant', text: 'Who uses it?' },
      ],
      brief: 'The team needs to search production logs.',
    });
    expect(system).toContain('Lead of a crew');
    expect(user).toContain('I want a log viewer.');
    expect(user).toContain('Who uses it?');
    expect(user).toContain('search production logs');
    expect(user).toContain('A tool to read our logs.');
  });
});
