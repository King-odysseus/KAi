import { describe, expect, it } from 'vitest';
import { ARCHITECT_VERDICT_SENTINEL, type ArchitectBrief, type ArchitectVerdict } from '@kai/contracts';
import { dropDoneSteps, onItsOwnAnswer, parseVerdict, settleVerdict, stepReviewNote, verdictRetryPrompt } from '../apps/desktop/src/main/architect-loop';

const revise = (patch: Partial<ArchitectVerdict> = {}): ArchitectVerdict => ({ verdict: 'revise', summary: 'Not yet.', corrections: [], ...patch });
const brief: ArchitectBrief = {
  goal: 'Make Home match the mockup', files: [], avoid: [], doneChecks: ['it builds'],
  steps: ['Port mockup/charts.jsx into components/charts.jsx', 'Remove the extra table card from Dashboard.jsx'],
};

describe('settleVerdict', () => {
  it('approves a revise whose every item is met and that asks for nothing', () => {
    const input = revise({ checklist: [{ item: 'it builds', met: true, evidence: 'exit 0' }] });
    expect(settleVerdict(input, false).verdict).toBe('approve');
    expect(input.verdict).toBe('revise');
  });
  it('turns unmet items into corrections', () => {
    const out = settleVerdict(revise({ checklist: [{ item: 'no extra card', met: false, evidence: 'line 276' }] }), false);
    expect(out.verdict).toBe('revise');
    expect(out.corrections).toEqual(['Not met: no extra card (line 276)']);
  });
  it('passes a step whose only problems belong to later work', () => {
    const input = revise({ laterIssues: ['stale screenshots'] });
    expect(settleVerdict(input, true).verdict).toBe('approve');
    expect(settleVerdict(input, false).verdict).toBe('revise');
  });
  it('leaves a revise with corrections, an approve and a replan alone', () => {
    const fix = revise({ corrections: ['rename it'], checklist: [{ item: 'a', met: true, evidence: '' }] });
    expect(settleVerdict(fix, true)).toBe(fix);
    const replan = revise({ verdict: 'replan' });
    expect(settleVerdict(replan, true)).toBe(replan);
  });
});

describe('onItsOwnAnswer', () => {
  const facts = { kind: 'rounds' as const, rounds: 6, unchangedTurns: 0, stuckReason: null, planAllDone: false, builderSaysDone: true, hasCorrections: true, lastVerdict: { verdict: 'revise', summary: 's', label: 'A' } };
  it('finishes only on a done plan with nothing changing and no failed check', () => {
    const still = { ...facts, unchangedTurns: 3, planAllDone: true };
    expect(onItsOwnAnswer(still, false, 0)).toBe('finish');
    expect(onItsOwnAnswer(still, true, 0)).toBeNull();
    expect(onItsOwnAnswer({ ...still, planAllDone: false }, false, 0)).toBeNull();
  });
  it('carries on twice while work is moving, then asks', () => {
    expect(onItsOwnAnswer(facts, false, 0)).toBe('continue');
    expect(onItsOwnAnswer(facts, false, 2)).toBeNull();
  });
});

describe('parseVerdict', () => {
  it('reads a checklist and later issues', () => {
    const line = `${ARCHITECT_VERDICT_SENTINEL} {"verdict":"revise","summary":"s","corrections":[],"checklist":[{"item":"a","met":true,"evidence":"e"}],"laterIssues":["x"]}`;
    expect(parseVerdict(line)).toMatchObject({ checklist: [{ item: 'a', met: true }], laterIssues: ['x'] });
  });
});

describe('dropDoneSteps', () => {
  it('drops an approved step, even reworded around the same words', () => {
    expect(dropDoneSteps(brief, [brief.steps![0]!]).steps).toEqual([brief.steps![1]]);
    expect(dropDoneSteps(brief, ['port mockup/charts.jsx into components/charts.jsx.']).steps).toEqual([brief.steps![1]]);
  });
  it('keeps the brief when nothing matches', () => {
    expect(dropDoneSteps(brief, ['Something else entirely, unrelated'])).toBe(brief);
  });
});

describe('prompts', () => {
  it('lets a step pass on work already in place', () => {
    const note = stepReviewNote(brief, { index: 0, of: 2 });
    expect(note).toContain('earlier round');
    expect(note).toContain('laterIssues');
  });
  it('asks for the verdict line again with the tail of the review', () => {
    const prompt = verdictRetryPrompt('A', 'long review ending here', false);
    expect(prompt).toContain(ARCHITECT_VERDICT_SENTINEL);
    expect(prompt).toContain('ending here');
  });
});
