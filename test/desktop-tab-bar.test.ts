import { describe, expect, it } from 'vitest';
import { visibleTabIds } from '../apps/desktop/src/renderer/src/components/ui/TabBar';

describe('the tab strip', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];

  it('shows every tab when there are only a few', () => {
    expect(visibleTabIds(['a', 'b', 'c'], 'a')).toEqual({ shown: ['a', 'b', 'c'], more: [] });
  });

  it('never hides a single tab behind More', () => {
    expect(visibleTabIds(ids.slice(0, 7), 'a').more).toEqual([]);
  });

  it('keeps the first six on the strip and moves the rest into More', () => {
    expect(visibleTabIds(ids, 'b')).toEqual({ shown: ['a', 'b', 'c', 'd', 'e', 'f'], more: ['g', 'h', 'i'] });
  });

  it('swaps the selected tab onto the strip when it would be hidden', () => {
    const { shown, more } = visibleTabIds(ids, 'h');
    expect(shown).toContain('h');
    expect(more).not.toContain('h');
    expect(shown).toHaveLength(6);
  });
});
