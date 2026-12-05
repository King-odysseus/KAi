import { describe, expect, it } from 'vitest';
import { tabLoads } from '../apps/desktop/src/renderer/src/components/c1-tab-loads';

// Opening a tab must never change the brain.
const READS = new Set(['brain-drafts', 'urgent-list', 'overwatch-status', 'overwatch-insights', 'metrics', 'recover', 'recap-check', 'status', 'skills', 'handoffs', 'tasks', 'reviews', 'regressions', 'git-status', 'integration-status']);

describe('what a C1 tab fetches by being opened', () => {
  it('only reads', () => {
    for (const [tab, operations] of Object.entries(tabLoads)) {
      expect(operations.filter((operation) => !READS.has(operation)), tab).toEqual([]);
    }
  });
});
