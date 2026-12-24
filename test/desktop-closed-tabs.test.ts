import { describe, expect, it } from 'vitest';
import { CLOSED_TAB_DAYS, readClosedTabs, rememberClosedTab, takeClosedTab } from '../apps/desktop/src/renderer/src/closed-tabs';

function memory() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); } };
}

describe('reopening closed conversation tabs', () => {
  it('brings back the last closed tab first, then the one before', () => {
    const storage = memory();
    rememberClosedTab(storage, 'a', 1);
    rememberClosedTab(storage, 'b', 2);
    const live = new Set(['a', 'b']);
    expect(takeClosedTab(storage, live, new Set(), 3)).toBe('b');
    expect(takeClosedTab(storage, live, new Set(), 3)).toBe('a');
    expect(takeClosedTab(storage, live, new Set(), 3)).toBeNull();
  });

  it('skips ones that are open again or no longer exist, and lists a re-closed tab once', () => {
    const storage = memory();
    rememberClosedTab(storage, 'gone', 1);
    rememberClosedTab(storage, 'a', 2);
    rememberClosedTab(storage, 'open', 3);
    rememberClosedTab(storage, 'a', 4);
    expect(readClosedTabs(storage, 5).map((tab) => tab.id)).toEqual(['gone', 'open', 'a']);
    expect(takeClosedTab(storage, new Set(['a', 'open']), new Set(['a']), 5)).toBe('open');
  });

  it('forgets tabs closed more than seven days ago, and survives a broken store', () => {
    const storage = memory();
    rememberClosedTab(storage, 'old', 0);
    const later = CLOSED_TAB_DAYS * 24 * 60 * 60 * 1000 + 1;
    expect(readClosedTabs(storage, later)).toEqual([]);
    storage.setItem('kai.closedConversationTabs', '{broken');
    expect(readClosedTabs(storage)).toEqual([]);
  });
});
