import { describe, expect, it } from 'vitest';
import { historyMatches, type HistoryItem } from '../apps/desktop/src/renderer/src/history-filter';

const now = Date.parse('2026-12-24T12:00:00Z');
const items: HistoryItem[] = [
  { id: 'a', title: 'Fix login', projectId: 'p1', updatedAt: '2026-12-23T00:00:00Z', turns: [{ role: 'user', text: 'The password reset email never arrives' }] },
  { id: 'b', title: 'Untitled', activeAgent: 'Reviewer', projectId: 'p2', updatedAt: '2026-11-01T00:00:00Z' },
  { id: 'c', title: 'Old idea', updatedAt: '2026-12-20T00:00:00Z', archived: true },
];
const context = { projectName: (id: string | null | undefined) => (id === 'p1' ? 'Shop' : id === 'p2' ? 'Zuri' : ''), running: new Set(['b']), needsYou: new Set(['a']), now };
const ids = (query: string, filter: Parameters<typeof historyMatches>[2] = 'all', archived = false) => items.filter((item) => historyMatches(item, query, filter, archived, context)).map((item) => item.id);

describe('history search and filters', () => {
  it('finds a conversation by its first message, project or agent', () => {
    expect(ids('reset email')).toEqual(['a']);
    expect(ids('zuri')).toEqual(['b']);
    expect(ids('reviewer')).toEqual(['b']);
    expect(ids('shop password')).toEqual(['a']);
  });
  it('filters by running, needs you and recent', () => {
    expect(ids('', 'running')).toEqual(['b']);
    expect(ids('', 'needs-you')).toEqual(['a']);
    expect(ids('', 'recent', true)).toEqual(['a', 'c']);
  });
  it('hides archived ones unless asked', () => {
    expect(ids('old')).toEqual([]);
    expect(ids('old', 'all', true)).toEqual(['c']);
  });
});
