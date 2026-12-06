import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultCrewConfig, crewConfigSchema, crewRunSchema } from '@kai/contracts';
import { NodeFileSystem } from '@kai/runtime';
import { CrewRunStore } from '../apps/desktop/src/main/crew-store';

describe('saving a crew run', () => {
  it('keeps the newest 400 activity entries instead of failing the save when a path forgot to trim', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kai-crew-store-'));
    try {
      const config = crewConfigSchema.parse(createDefaultCrewConfig('claude', 'codex'));
      const run = crewRunSchema.parse({ schemaVersion: 1, id: 'run_1', projectId: 'p1', goal: 'Build it', status: 'running', config, tasks: [], feed: [], startedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' });
      const feed = Array.from({ length: 401 }, (_, index) => ({ id: `feed_${index}`, at: '2026-11-01T10:00:00.000Z', who: 'crew' as const, kind: 'info' as const, text: `Entry ${index}` }));
      const store = new CrewRunStore(path.join(dir, 'crew.json'), new NodeFileSystem());
      await store.save({ ...run, feed });
      const saved = await store.get('run_1');
      expect(saved?.feed).toHaveLength(400);
      expect(saved?.feed[0]?.id).toBe('feed_1');
      expect(saved?.feed.at(-1)?.id).toBe('feed_400');
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
