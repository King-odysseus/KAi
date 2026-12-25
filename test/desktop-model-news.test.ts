import { describe, expect, it } from 'vitest';
import { checkedFinds, namedIn } from '../apps/desktop/src/main/model-news';

const pages = [{ agent: 'claude' as const, title: 'Introducing Claude Opus 9.1', url: 'https://example.com/a', snippet: 'Available today.' }];

describe('new model finds', () => {
  it('reads a spoken name as its id, and not as a shorter version of a longer one', () => {
    expect(namedIn('claude-opus-9-1', 'Claude Opus 9.1 is out')).toBe(true);
    expect(namedIn('claude-opus-9', 'Claude Opus 9.1 is out')).toBe(false);
  });
  it('keeps only names a page carries that KAI does not already have', () => {
    const reply = 'Here: [{"model":"claude-opus-9-1"},{"model":"claude-made-up-7"},{"model":"claude-opus-5-6"}]';
    expect(checkedFinds(reply, pages, {}).map((find) => find.model)).toEqual(['claude-opus-9-1']);
    expect(checkedFinds(reply, pages, { claude: ['claude-opus-9-1'] })).toEqual([]);
    expect(checkedFinds('no list here', pages, {})).toEqual([]);
  });
});
