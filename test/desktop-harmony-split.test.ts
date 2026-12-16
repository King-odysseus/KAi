import { describe, expect, it } from 'vitest';
import { HarmonyStreamSplitter } from '../apps/desktop/src/main/direct-provider-runtime';

function split(chunks: string[]) {
  const splitter = new HarmonyStreamSplitter();
  const parts = chunks.map((chunk) => splitter.feed(chunk));
  parts.push(splitter.finish());
  return {
    visible: parts.map((part) => part.visible).join(''),
    reasoning: parts.map((part) => part.reasoning).join(''),
  };
}

describe('HarmonyStreamSplitter', () => {
  it('routes think blocks to reasoning and strips their tags', () => {
    expect(split(['<think>Reasoning</think>Answer']))
      .toEqual({ visible: 'Answer', reasoning: 'Reasoning' });
  });

  it('buffers think tags across every chunk boundary', () => {
    const splitter = new HarmonyStreamSplitter();
    expect(splitter.feed('<thi')).toEqual({ visible: '', reasoning: '' });
    expect(splitter.feed('nk>Reasoning</thi')).toEqual({ visible: '', reasoning: 'Reasoning' });
    expect(splitter.feed('nk>Answer')).toEqual({ visible: 'Answer', reasoning: '' });
    const text = '<think>Reasoning</think>Answer';
    for (let index = 0; index <= text.length; index += 1) {
      expect(split([text.slice(0, index), text.slice(index)]))
        .toEqual({ visible: 'Answer', reasoning: 'Reasoning' });
    }
    expect(split([...text])).toEqual({ visible: 'Answer', reasoning: 'Reasoning' });
  });

  it('preserves visible text before and after a think block', () => {
    expect(split(['Preface', '<think>', 'Reasoning', '</think>', 'Answer']))
      .toEqual({ visible: 'PrefaceAnswer', reasoning: 'Reasoning' });
  });

  it('drops buffered reasoning when a think block is unterminated', () => {
    const splitter = new HarmonyStreamSplitter();
    expect(splitter.feed('Preface<think>Reasoning</thi'))
      .toEqual({ visible: 'Preface', reasoning: 'Reasoning' });
    expect(splitter.finish()).toEqual({ visible: '', reasoning: '' });
    expect(split(['<think>Reasoning'])).toEqual({ visible: '', reasoning: 'Reasoning' });
  });

  it('preserves ordinary prose with think tag lookalikes and unfinished prefixes', () => {
    const text = 'Compare < values, <thing> and <thinkX>; trailing <t';
    expect(split([...text])).toEqual({ visible: text, reasoning: '' });
    expect(split(['A stray <'])).toEqual({ visible: 'A stray <', reasoning: '' });
  });

  it('keeps think framing independent of Harmony activation', () => {
    expect(split(['<think><|channel|>analysis<|message|>Reasoning</think><|end|>Answer']))
      .toEqual({ visible: '<|end|>Answer', reasoning: '<|channel|>analysis<|message|>Reasoning' });
    expect(split(['<|channel|>analysis<|message|>First<|end|>',
      '<|channel|>final<|message|>Before<think>Second</think>After<|return|>']))
      .toEqual({ visible: 'BeforeAfter', reasoning: 'FirstSecond' });
  });

  it('preserves non-Harmony text, including token lookalikes and an unfinished prefix', () => {
    const text = 'Hello <|end|> <channel|> <|channelX|> <|chan';
    expect(split([text])).toEqual({ visible: text, reasoning: '' });
    expect(split(['Hello ', 'world!'])).toEqual({ visible: 'Hello world!', reasoning: '' });
  });

  it('keeps the plain prefix and splits analysis from the final answer', () => {
    expect(split(['Preface<|channel|>analysis<|message|>Thinking<|end|>',
      '<|channel|>final<|message|>Answer<|return|>']))
      .toEqual({ visible: 'PrefaceAnswer', reasoning: 'Thinking' });
  });

  it('buffers a channel marker split across two chunks', () => {
    const splitter = new HarmonyStreamSplitter();
    expect(splitter.feed('Hello<|chan')).toEqual({ visible: 'Hello', reasoning: '' });
    expect(splitter.feed('nel|>analysis<|message|>Think'))
      .toEqual({ visible: '', reasoning: 'Think' });
  });

  it.each(['thought', 'commentary'])('routes %s to reasoning', (channel) => {
    expect(split([`<|channel|>${channel}<|message|>Private<|end|>`,
      '<|channel|>final<|message|>Public<|return|>']))
      .toEqual({ visible: 'Public', reasoning: 'Private' });
  });

  it('handles every chunk boundary, role headers, and all control tokens', () => {
    const text = '<|start|>assistant<|channel|>analysis<|message|>Think<|constrain|> more<|end|>'
      + '<|start|>assistant<|channel|>final<|message|>Answer<|return|>';
    for (let index = 0; index <= text.length; index += 1) {
      expect(split([text.slice(0, index), text.slice(index)]))
        .toEqual({ visible: 'Answer', reasoning: 'Think more' });
    }
    expect(split([...text])).toEqual({ visible: 'Answer', reasoning: 'Think more' });
  });

  it('drops an unfinished control token once Harmony is active', () => {
    expect(split(['<|channel|>final<|message|>Answer<|ret']))
      .toEqual({ visible: 'Answer', reasoning: '' });
  });
});
