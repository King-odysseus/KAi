import { describe, expect, it } from 'vitest';
import { escalationTarget, handoffNotice, handoffPrompt } from '../apps/desktop/src/main/escalation';

describe('handing a stuck model\'s work to a stronger one', () => {
  const stall = { model: 'gateway/small', displayName: 'gateway/small', ownGateway: true };

  it('hands over on the own gateway to the model named in Settings', () => {
    expect(escalationTarget({ escalationModel: 'gateway/coding', escalationAllowPaid: false }, stall)).toBe('gateway/coding');
  });

  it('does nothing without a named model, or to the model that stalled', () => {
    expect(escalationTarget({ escalationModel: null, escalationAllowPaid: true }, stall)).toBeNull();
    expect(escalationTarget({ escalationModel: '  ', escalationAllowPaid: true }, stall)).toBeNull();
    expect(escalationTarget({ escalationModel: 'GATEWAY/SMALL', escalationAllowPaid: true }, stall)).toBeNull();
  });

  it('never hands over to a paid model unless that is allowed', () => {
    const cloud = { ...stall, ownGateway: false };
    expect(escalationTarget({ escalationModel: 'big', escalationAllowPaid: false }, cloud)).toBeNull();
    expect(escalationTarget({ escalationModel: 'big', escalationAllowPaid: true }, cloud)).toBe('big');
  });

  it('carries the task and what the first model last said, and says how to go back', () => {
    const prompt = handoffPrompt('Add a login page.', 'I will now create login.tsx.', 'gateway/small');
    expect(prompt).toContain('Add a login page.');
    expect(prompt).toContain('I will now create login.tsx.');
    expect(prompt).toContain('Do not start again from scratch');
    expect(handoffNotice('gateway/coding', 'gateway/small')).toBe('Handed to gateway/coding: gateway/small stalled twice. To go back, choose gateway/small in the model menu before your next message.');
  });
});
