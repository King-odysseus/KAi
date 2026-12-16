import { describe, expect, it } from 'vitest';
import { escalationNotice, shouldEscalateOnStall } from '../apps/desktop/src/main/escalation';
import { profileFor } from '../apps/desktop/src/main/model-tier';

describe('shouldEscalateOnStall', () => {
  it('recommends escalation only for the weak profile', () => {
    expect(shouldEscalateOnStall(profileFor('weak'))).toBe(true);
    expect(shouldEscalateOnStall(profileFor('strong'))).toBe(false);
    expect(shouldEscalateOnStall(profileFor('capable'))).toBe(false);
  });
});

describe('escalationNotice', () => {
  it('names the model and actionable handoff options without blame', () => {
    const notice = escalationNotice('Qwen 7B');
    expect(notice).toContain('Qwen 7B');
    expect(notice).toContain('stronger');
    expect(notice).toContain('Architect');
    expect(notice).not.toMatch(/failed|stupid|incapable|gave up/i);
  });

  it('falls back to This model for an empty name', () => {
    expect(escalationNotice('')).toContain('This model');
  });
});
