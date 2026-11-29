import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExplainChangeOffer } from '../apps/desktop/src/renderer/src/components/ExplainChangeOffer';
import type { LearningReadiness } from '../packages/contracts/src/learning';

const readiness = (host: LearningReadiness['host']): LearningReadiness => ({ enabled: true, supported: true, ready: true, provider: 'openai-compatible', displayName: 'Tutor', model: 'model', protocol: 'chat-completions', credentialStored: true, host, reason: null, recovery: null });

describe('ExplainChangeOffer UI', () => {
  it('shows a quiet offer without sending or saving anything on render', () => {
    const html = renderToStaticMarkup(createElement(ExplainChangeOffer, { source: 'guided-build', checkPassed: true, diffs: [{ path: 'a.ts', diff: '+const a = 1;' }], projectId: 'p', readiness: readiness('this-computer') }));
    expect(html).toContain('Explain this change');
    expect(html).not.toContain('Keep this lesson');
    expect(html).not.toContain('Asking the Learning Tutor');
  });
  it('hides the offer for a cloud tutor', () => {
    const html = renderToStaticMarkup(createElement(ExplainChangeOffer, { source: 'auto', checkPassed: true, diffs: [{ path: 'a.ts', diff: '+const a = 1;' }], projectId: 'p', readiness: readiness('cloud') }));
    expect(html).toBe('');
  });
});
