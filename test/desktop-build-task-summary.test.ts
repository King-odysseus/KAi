import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@kai/contracts';
import { BuildTaskSummary, summariseTask } from '../apps/desktop/src/renderer/src/components/BuildTaskSummary';

const record = (turns: unknown[]) => ({ turns } as ConversationRecord);

describe('Build task summary', () => {
  it('deduplicates files with the last change winning and keeps last-occurrence order', () => {
    const summary = summariseTask(record([
      { role: 'assistant', text: 'first', fileChanges: [{ path: 'a.ts', added: 1, removed: 0 }, { path: 'b.ts', added: 2, removed: 1 }] },
      { role: 'user', text: 'again', fileChanges: [{ path: 'a.ts', added: 4, removed: 3 }] },
    ]));
    expect(summary.files).toEqual([
      { path: 'b.ts', added: 2, removed: 1 },
      { path: 'a.ts', added: 4, removed: 3 },
    ]);
  });

  it('keeps the latest 12 trimmed digest lines and truncates the final assistant text', () => {
    const lines = Array.from({ length: 8 }, (_, index) => ` first ${index} `);
    const summary = summariseTask(record([
      { role: 'assistant', text: 'earlier', toolDigest: lines.join('\n') },
      { role: 'user', text: 'question', toolDigest: 'ignored' },
      { role: 'assistant', text: 'x'.repeat(450), toolDigest: ' last 0 \n last 1 \n last 2 \n last 3 \n last 4 ' },
    ]));
    expect(summary.digest).toEqual([...lines.slice(1).map((line) => line.trim()), 'last 0', 'last 1', 'last 2', 'last 3', 'last 4']);
    expect(summary.finalText).toBe('x'.repeat(400));
  });

  it('renders nothing when there are no file changes or digest', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskSummary, { record: record([{ role: 'assistant', text: 'Done.' }]) }));
    expect(html).toBe('');
  });
});
