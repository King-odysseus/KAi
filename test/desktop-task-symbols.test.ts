import { describe, expect, it, vi } from 'vitest';
import { workerPrompt } from '../apps/desktop/src/main/build-helper';
import { renderTaskSymbols, taskSymbolNames } from '../apps/desktop/src/main/task-symbols';
import { DesktopTaskQueue } from '../apps/desktop/src/main/task-queue';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TaskQueue } from '@kai/contracts';

describe('Build with me task symbols', () => {
  it('extracts names in mention order and skips prose, keywords and file paths', () => {
    expect(taskSymbolNames('Update `Foo.bar`', 'Call `loadConfig`, refresh_cache(), and update the files in src/myFile.ts.')).toEqual([
      'Foo', 'bar', 'loadConfig', 'refresh_cache',
    ]);
  });

  it('caps extracted names at eight, preserving first mention order', () => {
    expect(taskSymbolNames('', 'Use alphaThing betaThing gammaThing deltaThing epsilonThing zetaThing etaThing thetaThing iotaThing.')).toEqual([
      'alphaThing', 'betaThing', 'gammaThing', 'deltaThing', 'epsilonThing', 'zetaThing', 'etaThing', 'thetaThing',
    ]);
  });

  it('renders at most twelve trimmed, short definition lines and an empty result as empty', () => {
    const results = Array.from({ length: 13 }, (_, index) => ({ matches: [{ path: `src/${index}.ts`, line: index + 1, kind: 'definition' as const, text: `  ${'x'.repeat(150)}  ` }] }));
    const rendered = renderTaskSymbols(results);
    expect(rendered.split('\n')).toHaveLength(13);
    expect(rendered).toContain('src/0.ts:1: ' + 'x'.repeat(140));
    expect(rendered).not.toContain('src/12.ts');
    expect(renderTaskSymbols([])).toBe('');
  });

  it('places symbols between task/excerpts and allowed files, shrinking symbols before excerpts', () => {
    const task = { title: 'Update greetingText', instructions: 'Keep this entire task instruction.', allowedFiles: ['src/greeting.ts'] };
    const prompt = workerPrompt(task, [{ path: 'src/greeting.ts', text: 'excerpt '.repeat(120), cut: true }], '', 700, 'Where the names in this task are defined (path:line):\nsrc/greeting.ts:42: ' + 'symbol '.repeat(120));
    expect(prompt.indexOf('Keep this entire task instruction.')).toBeLessThan(prompt.indexOf('Code this card names'));
    expect(prompt.indexOf('Code this card names')).toBeLessThan(prompt.indexOf('Where the names'));
    expect(prompt.indexOf('Where the names')).toBeLessThan(prompt.indexOf('You may change only these files'));
    expect(prompt).toContain('Keep this entire task instruction.');
    expect(prompt.length).toBeLessThanOrEqual(700);
  });

  it('still runs when definition lookup throws', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-task-symbol-'));
    const task = { title: 'Update greetingText', instructions: 'Change greetingText.', allowedFiles: ['src/greeting.ts'] };
    const queue: TaskQueue = {
      schemaVersion: 1, id: 'symbols-q', projectId: 'p1', sourceConversationId: 'source', state: 'draft',
      settings: { agent: 'claude', execution: 'cli', route: 'direct', autonomy: 'autoEdit' },
      tasks: [{ id: 't1', ...task, checkCommand: 'npm test', state: 'pending', reason: null, conversationId: null }],
      currentTaskId: null, updatedAt: new Date().toISOString(),
    };
    const auto = {
      start: vi.fn(async () => undefined), isRunning: vi.fn(() => false),
      status: vi.fn(() => ({ phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null })), stop: vi.fn(async () => null),
    };
    try {
      const service = new DesktopTaskQueue(directory, {
        auto: auto as never,
        createConversation: async () => ({ id: 'worker-conv' }),
        symbols: async () => { throw new Error('lookup failed'); },
      });
      await service.save(queue);
      await service.approve(queue.id, 1);
      await vi.waitFor(async () => expect((await service.read(queue.projectId, queue.sourceConversationId))?.state).toBe('finished'));
      expect(auto.start).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
