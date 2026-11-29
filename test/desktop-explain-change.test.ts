import { describe, expect, it } from 'vitest';
import { buildExplainChangeRequest, EXPLAIN_CHANGE_DIFF_LIMIT, shouldOfferExplainChange } from '../apps/desktop/src/renderer/src/components/explain-change';
import type { LearningReadiness } from '../packages/contracts/src/learning';

const ready = (host: LearningReadiness['host']): LearningReadiness => ({
  enabled: true, supported: true, ready: true, provider: 'openai-compatible', displayName: 'Tutor', model: 'model',
  protocol: 'chat-completions', credentialStored: true, host, reason: null, recovery: null,
});
const diffs = [{ path: 'src/a.ts', diff: '--- a/src/a.ts\n+++ b/src/a.ts\n+const value = 1;' }];

describe('Explain this change', () => {
  it.each(['guided-build', 'auto'] as const)('offers for a passing changed %s run on own hardware', (source) => {
    expect(shouldOfferExplainChange({ source, checkPassed: true, diffs, readiness: ready('own-hardware') })).toBe(true);
  });
  it('offers on this computer, but never when tutor is cloud routed', () => {
    expect(shouldOfferExplainChange({ source: 'auto', checkPassed: true, diffs, readiness: ready('this-computer') })).toBe(true);
    expect(shouldOfferExplainChange({ source: 'auto', checkPassed: true, diffs, readiness: ready('cloud') })).toBe(false);
  });
  it('does not offer before a passing check, without changed files, or when tutor is not ready', () => {
    expect(shouldOfferExplainChange({ source: 'guided-build', checkPassed: false, diffs, readiness: ready('own-hardware') })).toBe(false);
    expect(shouldOfferExplainChange({ source: 'auto', checkPassed: true, diffs: [], readiness: ready('own-hardware') })).toBe(false);
    expect(shouldOfferExplainChange({ source: 'auto', checkPassed: true, diffs, readiness: { ...ready('own-hardware'), ready: false } })).toBe(false);
  });
  it('cuts the diff to a bounded request and tells the tutor when it was cut', () => {
    const { request, cut } = buildExplainChangeRequest({ projectId: 'p', diffs: [{ path: 'a.ts', diff: '+'.repeat(EXPLAIN_CHANGE_DIFF_LIMIT + 50) }] });
    expect(cut).toBe(true);
    expect(request.code.length).toBeLessThanOrEqual(EXPLAIN_CHANGE_DIFF_LIMIT);
    expect(request.conversationContext).toContain('shortened');
  });
  it('asks as a lesson about the change, never as a code completion', () => {
    const { request } = buildExplainChangeRequest({ projectId: 'p', diffs });
    expect(request).toMatchObject({ action: 'explain-change', scope: 'active-file', filePath: 'src/a.ts' });
    expect(request.completionContext).toBeUndefined();
    expect(request.code).toContain('+const value = 1;');
  });
});
