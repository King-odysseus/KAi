import { describe, expect, it } from 'vitest';
import { arrangeModelOptions, noteRecent, readModelPicks, toggleFavorite } from '../apps/desktop/src/renderer/src/model-picks';

const options = [
  { value: '', label: 'Default' },
  { value: 'a', label: 'A', group: 'Cloud' },
  { value: 'b', label: 'B', group: 'Cloud' },
  { value: 'c', label: 'C', group: 'Local' },
  { value: '__custom__', label: 'Other model…' },
];
const isModel = (value: string) => value !== '' && value !== '__custom__';

describe('model picker ordering', () => {
  it('puts favourites, then recent, then the rest, keeping the default and Other at the ends', () => {
    const arranged = arrangeModelOptions(options, { favorites: ['c'], recent: ['c', 'b'] }, new Map([['a', 'weak' as const]]), isModel);
    expect(arranged.map((option) => `${option.value}:${option.group ?? ''}`)).toEqual([':', 'c:Favorites', 'b:Recent', 'a:Cloud', '__custom__:']);
    expect(arranged.find((option) => option.value === 'a')?.meta).toBe('light');
  });
  it('leaves the list alone with nothing starred or used', () => {
    expect(arrangeModelOptions(options, { favorites: [], recent: [] }, new Map(), isModel).map((option) => option.value)).toEqual(['', 'a', 'b', 'c', '__custom__']);
  });
  it('keeps five recent models, newest first, and toggles stars', () => {
    let picks = { favorites: [] as string[], recent: [] as string[] };
    for (const model of ['1', '2', '3', '4', '5', '6', '2']) picks = noteRecent(picks, model);
    expect(picks.recent).toEqual(['2', '6', '5', '4', '3']);
    picks = toggleFavorite(toggleFavorite(picks, 'x'), 'y');
    expect(toggleFavorite(picks, 'x').favorites).toEqual(['y']);
  });
  it('reads a damaged store as empty', () => {
    expect(readModelPicks({ getItem: () => '{oops' })).toEqual({ favorites: [], recent: [] });
  });
});
