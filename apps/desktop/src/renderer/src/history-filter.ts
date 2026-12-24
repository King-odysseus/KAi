/**
 * Which conversations the History page shows (U3): a search over the title, the agent, the project and the first thing
 * asked, and one filter chip at a time. Kept apart from the page so it can be tested without a DOM.
 */

export type HistoryFilter = 'all' | 'running' | 'needs-you' | 'recent';

export const RECENT_DAYS = 7;

export interface HistoryItem {
  id: string;
  title: string;
  activeAgent?: string | null;
  projectId?: string | null;
  updatedAt: string;
  archived?: boolean;
  turns?: ReadonlyArray<{ role: string; text: string }>;
}

export interface HistoryContext {
  projectName: (projectId: string | null | undefined) => string;
  running: ReadonlySet<string>;
  needsYou: ReadonlySet<string>;
  now?: number;
}

export function firstAsk(item: HistoryItem): string {
  return item.turns?.find((turn) => turn.role === 'user')?.text ?? '';
}

export function historyMatches(item: HistoryItem, query: string, filter: HistoryFilter, showArchived: boolean, context: HistoryContext): boolean {
  if (!showArchived && item.archived) return false;
  if (filter === 'running' && !context.running.has(item.id)) return false;
  if (filter === 'needs-you' && !context.needsYou.has(item.id)) return false;
  if (filter === 'recent' && (context.now ?? Date.now()) - Date.parse(item.updatedAt) > RECENT_DAYS * 24 * 60 * 60 * 1000) return false;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${item.title} ${item.activeAgent ?? ''} ${context.projectName(item.projectId)} ${firstAsk(item).slice(0, 2_000)}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}
