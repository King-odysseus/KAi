import { describe, expect, it } from 'vitest';
import { changeConcerns, isGeneratedFile } from '../apps/desktop/src/main/change-concerns';
import { JOB_CONTEXT_IDLE_MS, JOB_CONTEXT_MAX_AGE_MS, JobCache, JobContextCache } from '../apps/desktop/src/main/job-context-cache';

describe('a job keeps one prompt and one tool list', () => {
  it('returns the first thing built for the whole job, byte for byte, however often it is asked', () => {
    const cache = new JobCache<{ tools: string[] }>(() => 0);
    const first = cache.stable('project|full', () => ({ tools: ['read_file', 'write_file', 'mcp_kai-terminal_terminal_run'] }));
    for (let step = 0; step < 50; step += 1) {
      const again = cache.stable('project|full', () => ({ tools: ['read_file', 'write_file'] }));
      expect(again).toBe(first);
      expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    }
  });

  it('starts a new job once this one has been quiet for twenty minutes, and keeps other kinds of run apart', () => {
    let clock = 0;
    const cache = new JobContextCache(() => clock);
    expect(cache.stable('a', () => 'one')).toBe('one');
    expect(cache.stable('b', () => 'other')).toBe('other');
    clock += 4 * 60_000;
    expect(cache.stable('a', () => 'two')).toBe('one');
    clock += JOB_CONTEXT_IDLE_MS + 1;
    expect(cache.stable('a', () => 'four')).toBe('four');
  });

  it('does not rebuild a busy chain of jobs every ten minutes (07:39 and 07:49 on 7 December), only after hours', () => {
    let clock = 0;
    const cache = new JobContextCache(() => clock);
    expect(cache.stable('a', () => 'one')).toBe('one');
    for (let minute = 1; minute <= 120; minute += 1) { clock = minute * 60_000; expect(cache.stable('a', () => 'later')).toBe('one'); }
    expect(JOB_CONTEXT_MAX_AGE_MS).toBeGreaterThan(60 * 60_000);
    clock = JOB_CONTEXT_MAX_AGE_MS + 1;
    expect(cache.stable('a', () => 'fresh')).toBe('fresh');
  });

  it('grows a held list with what is new and never replaces it, keeping the very same object when nothing is new', () => {
    const cache = new JobCache<string[]>(() => 0);
    const merge = (held: string[], fresh: string[]): string[] => {
      const added = fresh.filter((name) => !held.includes(name));
      return added.length === 0 ? held : [...held, ...added];
    };
    const first = cache.stableGrowing('p', ['read_file', 'grep', 'terminal'], merge);
    expect(cache.stableGrowing('p', ['read_file', 'grep'], merge)).toBe(first);
    expect(cache.stableGrowing('p', [], merge)).toBe(first);
    expect(cache.stableGrowing('p', ['terminal', 'grep', 'read_file'], merge)).toBe(first);
    expect(cache.stableGrowing('p', ['read_file', 'browser_navigate'], merge)).toEqual(['read_file', 'grep', 'terminal', 'browser_navigate']);
  });

  it('keeps the held tool list while the tools are the same, and takes the new one when a server has joined', () => {
    const cache = new JobCache<string[]>(() => 0);
    const same = (held: string[], now: string[]): boolean => held.join('|') === now.join('|');
    const first = cache.stableUnless('p', ['read_file', 'grep'], same);
    expect(cache.stableUnless('p', ['read_file', 'grep'], same)).toBe(first);
    const joined = cache.stableUnless('p', ['read_file', 'grep', 'mcp_late_tool'], same);
    expect(joined).toEqual(['read_file', 'grep', 'mcp_late_tool']);
    expect(cache.stableUnless('p', ['read_file', 'grep', 'mcp_late_tool'], same)).toBe(joined);
  });
});

describe('files a tool writes by itself', () => {
  it('are recognised, and are not read as the task\'s work', () => {
    expect(isGeneratedFile('app/tsconfig.tsbuildinfo')).toBe(true);
    expect(isGeneratedFile('app/.next/cache/x.js')).toBe(true);
    expect(isGeneratedFile('app/components/AppNavigation.tsx')).toBe(false);
    expect(isGeneratedFile('package-lock.json')).toBe(false);
    const diff = [
      '--- a/app/tsconfig.tsbuildinfo',
      '+++ b/app/tsconfig.tsbuildinfo',
      '@@ -1,3 +1,1 @@',
      '-{"fileNames":["./node_modules/typescript/lib/lib.d.ts"],"private":true,"token":"abcdefgh12345678"}',
      '-never validate this',
      '+{}',
    ].join('\n');
    const concerns = changeConcerns({ task: { title: 'Add icons', instructions: 'Add icons to the sidebar.' }, diff: [{ path: 'app/tsconfig.tsbuildinfo', diff } as never] });
    expect(concerns.filter((concern) => concern.kind !== 'unread')).toEqual([]);
  });
});
