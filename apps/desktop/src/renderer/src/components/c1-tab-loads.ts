import type { Cognitive1Operation } from '@kai/contracts';

export type Cognitive1Tab = 'home' | 'review' | 'memory' | 'conventions' | 'learning' | 'maintenance';

/**
 * What each tab fetches just by being opened. Only operations that read belong here: running a cycle, resolving the
 * queue, distilling or pruning changes the brain, and happens when the person presses its button.
 */
export const tabLoads: Record<Cognitive1Tab, Cognitive1Operation[]> = {
  home: ['brain-drafts', 'urgent-list', 'overwatch-status', 'metrics'],
  review: ['brain-drafts', 'urgent-list', 'overwatch-status', 'overwatch-insights'],
  memory: [],
  // Conventions are KAI's own list, read from its own service, so this tab loads nothing from C1.
  conventions: [],
  learning: [],
  maintenance: ['overwatch-status', 'overwatch-insights', 'recover', 'recap-check', 'status', 'skills', 'handoffs', 'tasks', 'reviews', 'regressions', 'git-status', 'integration-status'],
};
