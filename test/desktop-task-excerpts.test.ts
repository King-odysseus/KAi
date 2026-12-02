import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TaskQueue } from '@kai/contracts';
import { workerPrompt } from '../apps/desktop/src/main/build-helper';
import { DesktopTaskQueue } from '../apps/desktop/src/main/task-queue';

const task = { title: 'Update the greeting', instructions: 'Change the greeting text.', allowedFiles: ['src/greeting.ts'] };

describe('Build with me file excerpts', () => {
  it('places numbered current excerpts after task text and before allowed files', () => {
    const prompt = workerPrompt(task, [{ path: 'src/greeting.ts', text: 'const greeting = "Hi";\nexport default greeting;', cut: false }]);
    expect(prompt.indexOf('Change the greeting text.')).toBeLessThan(prompt.indexOf('Code this card names'));
    expect(prompt.indexOf('Code this card names')).toBeLessThan(prompt.indexOf('You may change only these files'));
    expect(prompt).toContain('1: const greeting = "Hi";\n2: export default greeting;');
    expect(prompt).toContain('This text is as of now');
    expect(prompt).toContain('read_file');
  });

  it('does not include an excerpt when there are no allowed or readable files', () => {
    expect(workerPrompt({ ...task, allowedFiles: [] }, [])).not.toContain('Code this card names');
    expect(workerPrompt(task, [])).not.toContain('Code this card names');
  });

  it('shrinks excerpts to fit without cutting task text', () => {
    const long = 'x'.repeat(2_000);
    const prompt = workerPrompt({ ...task, instructions: 'Keep this complete task instruction.' }, [{ path: 'src/greeting.ts', text: long, cut: true }], '', 500);
    expect(prompt).toContain('Keep this complete task instruction.');
    expect(prompt.length).toBeLessThanOrEqual(500);
    expect(prompt).toContain('1:');
  });

  it('catches a failed excerpt read and still runs the task', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kai-task-excerpt-'));
    const taskQueue = { id: 't1', title: task.title, instructions: task.instructions, allowedFiles: task.allowedFiles, checkCommand: 'npm test', state: 'pending' as const, reason: null, conversationId: null };
    const queue: TaskQueue = {
      schemaVersion: 1, id: 'excerpt-q', projectId: 'p1', sourceConversationId: 'source', state: 'draft',
      settings: { agent: 'claude', execution: 'cli', route: 'direct', autonomy: 'autoEdit' }, tasks: [taskQueue], currentTaskId: null, updatedAt: new Date().toISOString(),
    };
    const auto = {
      start: vi.fn(async () => undefined), isRunning: vi.fn(() => false),
      status: vi.fn(() => ({ phase: 'finished', checkStatus: 'passing', message: 'Finished', waitDetail: null })), stop: vi.fn(async () => null),
    };
    try {
      const service = new DesktopTaskQueue(directory, {
        auto: auto as never,
        createConversation: async () => ({ id: 'worker-conv' }),
        excerpts: async () => { throw new Error('read failed'); },
      });
      await service.save(queue);
      await service.approve(queue.id, 1);
      await vi.waitFor(async () => expect((await service.read(queue.projectId, queue.sourceConversationId))?.state).toBe('finished'));
      expect(auto.start).toHaveBeenCalledTimes(1);
      expect((auto.start.mock.calls[0]![0] as { prompt: string }).prompt).not.toContain('Code this card names');
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
