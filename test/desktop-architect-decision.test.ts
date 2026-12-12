import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ArchitectStatus } from '@kai/contracts';
import { decisionCopy } from '../apps/desktop/src/renderer/src/components/architect-decision';
import { ArchitectDecisionCard } from '../apps/desktop/src/renderer/src/components/ArchitectDecisionCard';

/** A waiting-for-you run with the facts we want to test, over a minimal valid status. */
const status = (patch: Partial<ArchitectStatus> = {}): ArchitectStatus => ({
  conversationId: 'c1', projectId: 'p1', phase: 'waiting-for-you', role: null, label: '', message: 'waiting for you',
  round: 6, fallbackUsed: false, architectLabel: 'Architect', implementerLabel: 'Implementer',
  architectCostUsd: 0, implementerCostUsd: 0, startedAt: null, updatedAt: '2026-12-12T00:00:00Z', log: [],
  ...patch,
});

describe('decisionCopy', () => {
  it('says how many tries happened for the rounds question', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.whatHappened).toBe('KAI has tried 6 times and the reviewer (the Architect) has not signed off yet.');
  });

  it('says the builder keeps hitting the same problem for the stuck question', () => {
    const copy = decisionCopy(status({ ask: { kind: 'stuck', rounds: 4, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.whatHappened).toBe('The builder (the Implementer) keeps hitting the same problem.');
  });

  it('says the Architect already stepped in for the stepped-in question', () => {
    const copy = decisionCopy(status({ ask: { kind: 'stepped-in', rounds: 5, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.whatHappened).toBe('The Architect already stepped in and the work is still not right.');
  });

  it('adds the reviewer last note when there is a last verdict', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 3, lastVerdict: { verdict: 'revise', summary: 'The login form lacks validation.', label: 'Claude' }, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.why).toContain("The reviewer's last note: The login form lacks validation.");
  });

  it('omits the reviewer note when there is no last verdict', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 3, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.why.every((line) => !line.includes('reviewer'))).toBe(true);
  });

  it('says the work may be done when recent turns changed no files', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 3, stuckReason: null, suggestion: null } }));
    expect(copy.why).toContain('The last 3 attempts changed no files, so the work may already be done.');
  });

  it('does not add the unchanged-files line for a single unchanged turn', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 1, stuckReason: null, suggestion: null } }));
    expect(copy.why.every((line) => !line.includes('changed no files'))).toBe(true);
  });

  it('passes the stuck reason through when it is present', () => {
    const copy = decisionCopy(status({ ask: { kind: 'stuck', rounds: 4, lastVerdict: null, unchangedTurns: 0, stuckReason: 'The database will not start.', suggestion: null } }));
    expect(copy.why).toContain('The database will not start.');
  });

  it('suggests finishing and makes Finish the primary choice', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 2, stuckReason: null, suggestion: 'finish' } }));
    expect(copy.suggestion).toBe('Suggestion: this looks finished. Choose Finish here.');
    expect(copy.primary).toBe('finish');
  });

  it('suggests continuing and makes Continue the primary choice', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: 'continue' } }));
    expect(copy.suggestion).toBe('Suggestion: the fix looks small. Choose Continue.');
    expect(copy.primary).toBe('continue');
  });

  it('has no suggestion or primary choice when KAI has no preference', () => {
    const copy = decisionCopy(status({ ask: { kind: 'rounds', rounds: 6, lastVerdict: null, unchangedTurns: 0, stuckReason: null, suggestion: null } }));
    expect(copy.suggestion).toBeNull();
    expect(copy.primary).toBeNull();
  });

  it('falls back to the status message when an older run carries no ask', () => {
    const copy = decisionCopy(status({ message: 'The Architect is not sure the work is done.', ask: null }));
    expect(copy.whatHappened).toBe('');
    expect(copy.why).toEqual(['The Architect is not sure the work is done.']);
    expect(copy.suggestion).toBeNull();
    expect(copy.primary).toBeNull();
  });
});

describe('ArchitectDecisionCard', () => {
  it('renders nothing when the run is not waiting for a decision', () => {
    expect(renderToStaticMarkup(createElement(ArchitectDecisionCard, { status: status({ phase: 'implementing' }) }))).toBe('');
    expect(renderToStaticMarkup(createElement(ArchitectDecisionCard, { status: null }))).toBe('');
  });

  it('shows the title, what happened, the buttons and the folded log', () => {
    const html = renderToStaticMarkup(createElement(ArchitectDecisionCard, {
      status: status({
        ask: { kind: 'rounds', rounds: 6, lastVerdict: { verdict: 'revise', summary: 'Needs a test.', label: 'Claude' }, unchangedTurns: 0, stuckReason: null, suggestion: 'continue' },
        offer: { label: 'Run the setup step' },
        log: [{ at: '2026-12-12T00:00:00Z', role: 'architect', text: 'Add the guard clause.' }],
      }),
    }));
    expect(html).toContain('KAI needs your decision');
    expect(html).toContain('KAI has tried 6 times');
    expect(html).toContain('The reviewer&#x27;s last note: Needs a test.');
    expect(html).toContain('Let KAI try another round.');
    expect(html).toContain('Stop now and keep what is done so far.');
    expect(html).toContain('Run the setup step');
    expect(html).toContain('Clears what is blocking the builder.');
    expect(html).toContain('What each side said');
    expect(html).toContain('Add the guard clause.');
  });
});