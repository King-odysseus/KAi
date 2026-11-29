import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectQuestion } from '@kai/contracts';
import { QuestionCard, QuestionList } from '../apps/desktop/src/renderer/src/components/QuestionCard';

const question = (patch: Partial<ProjectQuestion> = {}): ProjectQuestion => ({
  id: 'q1', projectId: 'p1', source: 'build', question: 'Which screen should come first?', detail: 'This changes the first feature.',
  choices: [
    { id: 'home', label: 'Home screen', description: 'Start with the main page.' },
    { id: 'settings', label: 'Settings', description: 'Start with saved options.' },
  ],
  holds: { kind: 'feature', id: 'feature_home', title: 'Build the home screen' }, askedAt: '2026-01-01T00:00:00Z', answer: null,
  ...patch,
});

describe('project question cards', () => {
  it('shows the question, context, what waits, choices and free answer', () => {
    const html = renderToStaticMarkup(createElement(QuestionCard, { question: question(), busy: false, onAnswer: () => undefined }));
    expect(html).toContain('Which screen should come first?');
    expect(html).toContain('This changes the first feature.');
    expect(html).toContain('Waiting for your answer to continue feature: Build the home screen');
    expect(html).toContain('Start with the main page.');
    expect(html).toContain('Or say it your way');
    expect(html).toContain('Send');
  });

  it('shows the saved answer and who gave it without answer controls', () => {
    const html = renderToStaticMarkup(createElement(QuestionCard, { question: question({ answer: { choiceId: 'home', text: null, by: 'person', at: 'later' } }), busy: false, onAnswer: () => undefined }));
    expect(html).toContain('Answer: Home screen');
    expect(html).toContain('Answered by you');
    expect(html).not.toContain('Send');
    expect(html).not.toContain('Settings');
  });

  it('puts older unanswered questions first and folds answered questions away', () => {
    const old = question({ id: 'old', question: 'Older question?', askedAt: '2026-01-01' });
    const newer = question({ id: 'new', question: 'Newer question?', askedAt: '2026-01-02' });
    const done = question({ id: 'done', question: 'Already answered?', askedAt: '2025-12-01', answer: { choiceId: null, text: 'Keep it simple', by: 'lead', at: 'later' } });
    const html = renderToStaticMarkup(createElement(QuestionList, { questions: [newer, done, old], busy: false, onAnswer: () => undefined }));
    expect(html.indexOf('Older question?')).toBeLessThan(html.indexOf('Newer question?'));
    expect(html.indexOf('Newer question?')).toBeLessThan(html.indexOf('<details'));
    expect(html).toContain('Answered questions (1)');
    expect(html).toContain('Already answered?');
  });

  it('says when no questions are waiting', () => {
    const html = renderToStaticMarkup(createElement(QuestionList, { questions: [], busy: false, onAnswer: () => undefined }));
    expect(html).toContain('Nothing is waiting for an answer.');
  });
});
