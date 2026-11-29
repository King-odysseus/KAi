import { describe, expect, it } from 'vitest';
import { parseIpcInput } from '@kai/contracts';
import { FullAccessGrants } from '../apps/desktop/src/main/full-access';

describe('full access given during a run', () => {
  it('answers that conversation’s permission requests, and no one else’s', () => {
    const grants = new FullAccessGrants();
    expect(grants.answers('a', {})).toBe(false);
    grants.set('a', true);
    expect(grants.answers('a', {})).toBe(true);
    expect(grants.answers('b', {})).toBe(false);
    grants.set('a', false);
    expect(grants.answers('a', {})).toBe(false);
  });

  it('never answers a question meant for the person', () => {
    const grants = new FullAccessGrants();
    grants.set('a', true);
    expect(grants.answers('a', { runQuestion: { continueLabel: 'Continue' } })).toBe(false);
    expect(grants.answers('a', { options: ['one', 'two'] })).toBe(false);
  });

  it('is sent with the approval', () => {
    expect(() => parseIpcInput('agents:approval-response', { conversationId: 'a', requestId: 'r', approved: true, fullAccess: true })).not.toThrow();
  });
});
