import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_MAX, followUpInstruction, parseFollowUps } from '../apps/desktop/src/main/follow-up';

describe('follow-up suggestions', () => {
  it('parses a single FOLLOW_UP line into a title and a prompt', () => {
    expect(parseFollowUps('Done.\nFOLLOW_UP: Title :: do the thing')).toEqual([
      { title: 'Title', prompt: 'do the thing' },
    ]);
  });

  it('parses several suggestions and preserves their order', () => {
    const output = [
      'FOLLOW_UP: First :: the first run does this',
      'FOLLOW_UP: Second :: the second run does this',
      'FOLLOW_UP: Third :: the third run does this',
    ].join('\n');
    expect(parseFollowUps(output).map((s) => s.title)).toEqual(['First', 'Second', 'Third']);
  });

  it('tolerates leading markdown noise on the marker', () => {
    expect(parseFollowUps('- FOLLOW_UP: Bullet :: a prompt')).toEqual([{ title: 'Bullet', prompt: 'a prompt' }]);
    expect(parseFollowUps('> **FOLLOW_UP: Quoted :: a prompt**')).toEqual([{ title: 'Quoted', prompt: 'a prompt' }]);
    expect(parseFollowUps('* `FOLLOW_UP: Backticked :: a prompt`')).toEqual([
      { title: 'Backticked', prompt: 'a prompt' },
    ]);
  });

  it('sets prompt equal to title when there is no :: separator', () => {
    expect(parseFollowUps('FOLLOW_UP: Just a title')).toEqual([{ title: 'Just a title', prompt: 'Just a title' }]);
  });

  it('de-duplicates by title ignoring case and whitespace, keeping the first wording', () => {
    const output = ['FOLLOW_UP: Fix Login :: first wording', 'FOLLOW_UP: fix   login :: second wording'].join('\n');
    expect(parseFollowUps(output)).toEqual([{ title: 'Fix Login', prompt: 'first wording' }]);
  });

  it('caps the list at FOLLOW_UP_MAX even when more are present', () => {
    const output = Array.from({ length: FOLLOW_UP_MAX + 2 }, (_, i) => `FOLLOW_UP: Item ${i} :: prompt ${i}`).join('\n');
    const parsed = parseFollowUps(output);
    expect(parsed).toHaveLength(FOLLOW_UP_MAX);
    expect(parsed.map((s) => s.title)).toEqual(['Item 0', 'Item 1', 'Item 2']);
  });

  it('caps an over-long title to 120 chars and prompt to 1000 chars', () => {
    const longTitle = 'T'.repeat(200);
    const longPrompt = 'P'.repeat(2000);
    const [suggestion] = parseFollowUps(`FOLLOW_UP: ${longTitle} :: ${longPrompt}`);
    expect(suggestion.title).toHaveLength(120);
    expect(suggestion.prompt).toHaveLength(1000);
  });

  it('returns an empty list when there is no FOLLOW_UP line', () => {
    expect(parseFollowUps('Just some ordinary output.\nNo marker here.')).toEqual([]);
  });

  it('skips a line whose title is empty', () => {
    expect(parseFollowUps('FOLLOW_UP: :: an orphan prompt')).toEqual([]);
  });

  it('describes the marker and the maximum count in its instruction', () => {
    const instruction = followUpInstruction();
    expect(instruction).toContain('FOLLOW_UP:');
    expect(instruction).toContain(String(FOLLOW_UP_MAX));
  });
});