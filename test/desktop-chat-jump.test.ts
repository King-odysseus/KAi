import { describe, expect, it } from 'vitest';
import { isAwayFromBottom, noticeHead } from '../apps/desktop/src/renderer/src/components/chat-helpers';

describe('isAwayFromBottom', () => {
  it('is false near the newest message and true once scrolled up', () => {
    expect(isAwayFromBottom({ scrollHeight: 2000, scrollTop: 1350, clientHeight: 600 })).toBe(false);
    expect(isAwayFromBottom({ scrollHeight: 2000, scrollTop: 200, clientHeight: 600 })).toBe(true);
  });
});

describe('noticeHead', () => {
  it('leaves a short notice whole', () => {
    expect(noticeHead('This run: 3 steps')).toEqual({ head: 'This run: 3 steps', rest: '' });
  });
  it('cuts a long one at a sentence end, losing nothing', () => {
    const text = `Cloud supervision look 1 after three tool rounds without a plan; ${'it said continue and more words follow. '.repeat(6)}`.trim();
    const { head, rest } = noticeHead(text);
    expect(head.endsWith(';')).toBe(true);
    expect(`${head} ${rest}`).toBe(text);
  });
  it('cuts at a space when there is no sentence end', () => {
    const { head } = noticeHead('word '.repeat(60).trim());
    expect(head.length).toBeLessThanOrEqual(160);
    expect(head.endsWith('word')).toBe(true);
  });
});
