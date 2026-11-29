import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectReport } from '@kai/contracts';
import { ProjectReportView } from '../apps/desktop/src/renderer/src/components/ProjectReport';
import { projectReportHeadline, projectReportMinutes, projectReportMoney } from '../apps/desktop/src/renderer/src/components/project-report';

const report = (patch: Partial<ProjectReport> = {}): ProjectReport => ({
  projectId: 'p1', runId: 'run1', startedAt: 'now', finishedAt: 'later', stopReason: 'budget',
  features: [{ id: 'feature-one', title: 'Sign in', state: 'done', commits: [{ hash: '1234567890', message: 'Add sign in' }], costUsd: 0.25, minutes: 90, note: 'Check the form.' }],
  questions: [], spentUsd: 1.25, limitUsd: 2, next: ['Try the sign-in page.'], ...patch,
});

describe('project report', () => {
  it('shows run progress, spending, features and next steps', () => {
    const html = renderToStaticMarkup(createElement(ProjectReportView, { report: report(), renderQuestions: () => null }));
    expect(html).toContain('1 of 1 features done. It stopped because it reached the spending limit.');
    expect(html).toContain('$1.25 spent of $2.00 limit.');
    expect(html).toContain('1234567');
    expect(html).toContain('1 hr 30 min');
    expect(html).toContain('Try the sign-in page.');
  });

  it('covers no run, no completed work, unknown costs, and no limit', () => {
    const empty = report({ runId: null, features: [], stopReason: null, spentUsd: 0, limitUsd: null });
    const html = renderToStaticMarkup(createElement(ProjectReportView, { report: empty, renderQuestions: () => null }));
    expect(html).toContain('No run yet.');
    expect(html).toContain('Nothing was done yet.');
    expect(html).toContain('No limit.');
    expect(projectReportHeadline(report({ runId: 'r', features: [], stopReason: 'stopped' }))).toContain('No features were done.');
    expect(projectReportMoney(3, null)).toBe('$3.00 spent. No limit.');
    expect(projectReportMinutes(null)).toBe('Time not known');
  });
});
