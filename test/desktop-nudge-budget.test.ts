import { describe, expect, it } from 'vitest';
import { nextUnfinishedNudge, nudgeLimitFor } from '../apps/desktop/src/main/direct-provider-runtime';
import { profileFor } from '../apps/desktop/src/main/model-tier';

describe('the stall nudge budget', () => {
  it('counts up while there is budget and never asks', async () => {
    let asked = 0;
    expect(await nextUnfinishedNudge(0, 4, async () => { asked += 1; return 'continue'; })).toBe(1);
    expect(await nextUnfinishedNudge(3, 4, async () => { asked += 1; return 'continue'; })).toBe(4);
    expect(asked).toBe(0);
  });

  it('asks the person once the budget is spent, and Continue starts a fresh stretch', async () => {
    expect(await nextUnfinishedNudge(4, 4, async () => 'continue')).toBe(1);
  });

  it('stops when the person chooses to finish', async () => {
    expect(await nextUnfinishedNudge(4, 4, async () => 'finish')).toBeNull();
  });

  it('gives strong models one nudge, capable two and weak four', () => {
    expect(nudgeLimitFor(profileFor('strong'))).toBe(1);
    expect(nudgeLimitFor(profileFor('capable'))).toBe(2);
    expect(nudgeLimitFor(profileFor('weak'))).toBe(4);
  });

  it('gives every tier at least one nudge', () => {
    for (const tier of ['strong', 'capable', 'weak'] as const) expect(nudgeLimitFor(profileFor(tier))).toBeGreaterThanOrEqual(1);
  });
});
