import { describe, expect, it } from 'vitest';
import { matchEdit } from '../apps/desktop/src/main/edit-match';
import { planStateWord } from '../apps/desktop/src/main/plan-state';

describe('edit matching', () => {
  it('keeps an exact match first', () => {
    expect(matchEdit('one  \ntwo', 'one  \ntwo', 'x')).toMatchObject({ oldText: 'one  \ntwo', repaired: false, spacingAdjusted: false });
  });
  it('matches trailing whitespace and whitespace-only lines', () => {
    expect(matchEdit('one   \n   \ntwo\t', 'one\n\ntwo', 'x')).toMatchObject({ oldText: 'one   \n   \ntwo', spacingAdjusted: true });
  });
  it('rejects changed text, ambiguity, and indentation changes', () => {
    expect(matchEdit('one\ntwo', 'one\ntwo!', 'x').spacingAdjusted).toBe(false);
    expect(matchEdit('one\ntwo\none\ntwo', 'one\ntwo', 'x').spacingAdjusted).toBe(false);
    expect(matchEdit('  one', 'one', 'x').spacingAdjusted).toBe(false);
  });
  it('tries escape repair before spacing repair', () => {
    expect(matchEdit("say 'it\\'s'", "say 'it\\\\'s'", 'x')).toMatchObject({ repaired: true, spacingAdjusted: false });
  });
  it('ignores blank lines at the old text boundaries', () => {
    expect(matchEdit('one\n', '\none\n', 'x').spacingAdjusted).toBe(true);
  });
});

describe('plan state words', () => {
  it.each([
    ['in_progress', 'active'], ['in-progress', 'active'], ['In Progress', 'active'], ['doing', 'active'], ['started', 'active'], ['current', 'active'],
    ['done', 'done'], ['complete', 'done'], ['completed', 'done'], ['finished', 'done'],
    ['todo', 'pending'], ['not started', 'pending'], ['open', 'pending'], ['queued', 'pending'],
  ])('%s maps to %s', (input, expected) => expect(planStateWord(input)).toBe(expected));
  it('leaves unknown states invalid', () => expect(planStateWord('invented')).toBe('invented'));
});
