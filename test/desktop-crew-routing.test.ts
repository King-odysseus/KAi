import { describe, expect, it } from 'vitest';
import type { ArchitectMessageReading } from '@kai/contracts';
import { crewKindFromReading } from '../apps/desktop/src/main/crew-runner';
import { routeMessage } from '../apps/desktop/src/renderer/src/crew-routing';

describe('working out what a message to the Lead means', () => {
  it('treats questions as questions, in any state', () => {
    for (const text of ['What is stopping Phase 1?', 'whats done so far', 'Why did it stop?', 'How much has it cost', 'Is the security review finished?', 'Explain the plan', 'tell me what is left']) {
      expect(routeMessage(text, true), text).toBe('ask');
      expect(routeMessage(text, false), text).toBe('ask');
    }
  });

  it('treats a plain instruction as more work on a finished crew, and a steer on one that is working', () => {
    for (const text of ['Start Phase 1', 'Build the shell and the login', 'Continue with the next phase', 'install it and run the tests']) {
      expect(routeMessage(text, true), text).toBe('work');
      expect(routeMessage(text, false), text).toBe('steer');
    }
  });

  it('does not let a polite wrapper turn a request into a question', () => {
    expect(routeMessage('Can you start Phase 1?', true)).toBe('work');
    expect(routeMessage('please add a dark mode', false)).toBe('steer');
    expect(routeMessage('Could you please fix the login bug?', true)).toBe('work');
    expect(routeMessage("I'd like you to skip the settings screen", false)).toBe('steer');
  });

  it('reads "can we begin" and "shall we start" as requests, since they ask the crew to go ahead', () => {
    expect(routeMessage('can we begin Phase 1?', true)).toBe('work');
    expect(routeMessage('Shall we start the next phase', true)).toBe('work');
    expect(routeMessage('can we see the plan?', true)).toBe('ask');
  });

  it('still treats a polite question as a question', () => {
    expect(routeMessage("can you tell me what's done?", true)).toBe('ask');
    expect(routeMessage('would the next phase need approval?', true)).toBe('ask');
  });

  it('treats a statement as a request, and an empty box as a question', () => {
    expect(routeMessage('The login must use the existing session', false)).toBe('steer');
    expect(routeMessage('   ', true)).toBe('ask');
  });
});

describe('what a Lead reading means', () => {
  const reading = (intent: ArchitectMessageReading['intent']): ArchitectMessageReading =>
    intent === 'question' ? { intent, reply: 'Two tasks are left.' } : intent === 'answer' ? { intent, carryOn: true } : { intent };

  it('answers a question and changes nothing, working or finished', () => {
    expect(crewKindFromReading(reading('question'), false)).toBe('ask');
    expect(crewKindFromReading(reading('question'), true)).toBe('ask');
  });

  it('stops the run, whether it is working or has already finished', () => {
    expect(crewKindFromReading(reading('stop'), false)).toBe('stop');
    expect(crewKindFromReading(reading('stop'), true)).toBe('stop');
  });

  it('steers an answer, a correction, new work or a delivery while it is working, and takes them as work once it has settled', () => {
    for (const intent of ['answer', 'correction', 'new-work', 'delivery'] as const) {
      expect(crewKindFromReading(reading(intent), false), intent).toBe('steer');
      expect(crewKindFromReading(reading(intent), true), intent).toBe('work');
    }
  });

  it('says none for a reading that could not be made, so the caller changes nothing', () => {
    expect(crewKindFromReading(null, false)).toBe('none');
    expect(crewKindFromReading(null, true)).toBe('none');
  });
});
