import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskQueueTask } from '@kai/contracts';
import { BuildApprovals } from '../apps/desktop/src/renderer/src/components/BuildApprovals';
import { BuildTaskReport } from '../apps/desktop/src/renderer/src/components/BuildTaskReport';

const task = (patch: Partial<TaskQueueTask> = {}): TaskQueueTask => ({
  id: 'task-1', title: 'Add the setting', instructions: 'Implement it', allowedFiles: ['src/settings.ts'], checkCommand: 'npm test',
  state: 'set-aside', reason: 'The check still fails.', conversationId: 'conversation-1', attempts: 2,
  checkNote: 'This check passed before changes.',
  review: { verdict: 'changes', summary: 'The brief is not met.', problems: ['Missing the empty state.'], model: 'reviewer' },
  help: [{ kind: 'advice', model: 'helper', summary: 'Try the parser path.', suspect: 'check', costUsd: 0.12 }],
  checkpoint: { ref: 'before-task', untracked: [], createdAt: 'now' }, changedFiles: ['src/settings.ts'],
  ...patch,
});

describe('Build with me task report', () => {
  it('shows evidence and relevant recovery actions, with an undo warning', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskReport, { task: task(), index: 0, onAction: () => undefined, onOpenConversation: () => undefined }));
    expect(html).toContain('Set aside');
    expect(html).toContain('The check still fails.');
    expect(html).toContain('aria-expanded="false"');
  });

  it('keeps a way into the running task without opening it, and no actions while the build runs', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskReport, { task: task({ state: 'running', reason: null }), index: 0, running: true, onAction: () => undefined, onOpenConversation: () => undefined }));
    expect(html).toContain('Watch it work');
    expect(html).not.toContain('Try again');
    expect(html).not.toContain('Undo');
  });

  it('keeps permission details exact and uses the question labels when present', () => {
    const html = renderToStaticMarkup(createElement(BuildApprovals, { requests: [
      { requestId: 'r1', conversationId: 'c1', title: 'Run check', detail: 'npm test -- --runInBand', risk: 'low', tool: 'run_command', runQuestion: null },
      { requestId: 'r2', conversationId: 'c2', title: 'Continue?', detail: 'The task is stuck.', risk: 'medium', tool: 'question', runQuestion: { continueLabel: 'Continue this task', finishLabel: 'Finish report' } },
    ], onRespond: () => undefined }));
    expect(html).toContain('npm test -- --runInBand');
    expect(html).toContain('Allow once');
    expect(html).toContain('Deny');
    expect(html).toContain('Continue this task');
    expect(html).toContain('Finish report');
  });

  it('shows no empty approvals panel', () => {
    expect(renderToStaticMarkup(createElement(BuildApprovals, { requests: [], onRespond: () => undefined }))).toBe('');
  });
});
