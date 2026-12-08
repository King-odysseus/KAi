import { describe, expect, it } from 'vitest';
import { partialJsonString, readChatCompletionStream } from '../apps/desktop/src/main/model-stream';
import { speakerOf } from '../apps/desktop/src/renderer/src/components/speaker';

describe('partialJsonString', () => {
  it('reads a field that is still being written', () => {
    expect(partialJsonString('{"reply":"Hello\nWor', 'reply')).toBe('Hello\nWor');
    expect(partialJsonString('{"actions":[],"reply":"A \\"quoted\\" \u0041', 'reply')).toBe('A "quoted" A');
  });
  it('is empty until the field starts, and stops at its closing quote', () => {
    expect(partialJsonString('{"rep', 'reply')).toBe('');
    expect(partialJsonString('{"reply":"done","actions":[]}', 'reply')).toBe('done');
  });
});

describe('readChatCompletionStream', () => {
  it('collects content and reasoning and reports each piece', async () => {
    const lines = [
      'data: {"choices":[{"delta":{"reasoning_content":"think "}}]}',
      'data: {"choices":[{"delta":{"content":"{\\"reply\\":\\"Hi"}}]}',
      'data: {"choices":[{"delta":{"content":" there\\"}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3}}',
      'data: [DONE]',
    ].join('\n\n');
    const seen: string[] = [];
    const thinking: string[] = [];
    const result = await readChatCompletionStream(new Response(lines), { replyField: 'reply', text: (t) => seen.push(t), thinking: (t) => thinking.push(t), reset: () => undefined }, 'reply');
    expect(result.content).toBe('{"reply":"Hi there"}');
    expect(thinking.join('')).toBe('think ');
    expect(seen.at(-1)).toBe('Hi there');
    expect(result.usage).toEqual({ prompt_tokens: 3 });
  });
});

describe('speakerOf', () => {
  it('names the split role and model from a request header', () => {
    expect(speakerOf('[Architect · deepseek-v4-pro]\nYou are the Architect')).toBe('Architect · deepseek-v4-pro');
    expect(speakerOf('[Implementer · qwen · step 2 of 5]\nDo this')).toBe('Implementer · qwen');
    expect(speakerOf('Fix the login bug')).toBeUndefined();
  });
});
