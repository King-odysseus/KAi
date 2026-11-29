import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskQueueTask } from '@kai/contracts';
import { BuildTaskReport } from '../apps/desktop/src/renderer/src/components/BuildTaskReport';
import { takeBuildLearning } from '../apps/desktop/src/renderer/src/components/build-learn';

function memoryStorage(seed: Record<string, string>) {
  const values = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => { values.delete(key); },
    has: (key: string) => values.has(key),
  };
}

const task = (reason: string | null = null): TaskQueueTask => ({
  id: 'task-1', title: 'Add a button', instructions: 'Add it.', allowedFiles: ['src/App.tsx'], checkCommand: 'npm test',
  state: 'pending', reason, conversationId: null,
});

describe('Build with me learning', () => {
  it('takes the saved draft and teaching choice once, then removes both', () => {
    const storage = memoryStorage({ 'kai.buildDraft': 'Add a settings page', 'kai.buildTeach': '1' });
    expect(takeBuildLearning(storage)).toEqual({ draft: 'Add a settings page', teach: true });
    expect(storage.has('kai.buildDraft')).toBe(false);
    expect(storage.has('kai.buildTeach')).toBe(false);
    expect(takeBuildLearning(storage)).toEqual({ draft: null, teach: false });
  });

  it('offers to explain and claim a task when the build is stopped', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskReport, {
      task: task(), index: 0, onAction: () => undefined, onOpenConversation: () => undefined,
      onExplain: async () => 'This adds the settings button.',
    }));
    expect(html).toContain('Explain this');
    expect(html).toContain('I’ll write this one');
  });

  it('offers to check work KAI has not accepted yet', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskReport, {
      task: task('Not there yet. The check does not pass.'), index: 0, onAction: () => undefined, onOpenConversation: () => undefined,
    }));
    expect(html).toContain('Check my work');
  });

  it('does not offer explanation while the task runs', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskReport, {
      task: { ...task(), state: 'running' }, index: 0, running: true, onAction: () => undefined, onOpenConversation: () => undefined,
      onExplain: async () => 'Explanation',
    }));
    expect(html).not.toContain('Explain this');
  });
});
