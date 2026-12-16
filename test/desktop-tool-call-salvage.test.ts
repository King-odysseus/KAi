import { describe, expect, it } from 'vitest';
import { salvageToolCallsFromText } from '../apps/desktop/src/main/tool-call-salvage';

const tools = new Set(['read_file', 'list_files']);
const readCall = { name: 'read_file', arguments: '{"path":"README.md"}' };

describe('salvageToolCallsFromText', () => {
  it('recovers tool_call JSON with arguments', () => {
    expect(salvageToolCallsFromText('Next: <tool_call>{"name":"read_file","arguments":{"path":"README.md"}}</tool_call>', tools))
      .toEqual([readCall]);
  });

  it('recovers function wrappers using the inner arguments object', () => {
    expect(salvageToolCallsFromText('<function=read_file>{"path":"README.md"}</function>', tools))
      .toEqual([readCall]);
  });

  it.each(['json', 'tool_code'])('recovers a fenced %s call with parameters', (language) => {
    expect(salvageToolCallsFromText('```' + language + '\n{"name":"read_file","parameters":{"path":"README.md"}}\n```', tools))
      .toEqual([readCall]);
  });

  it('ignores unknown tool names in every wrapper', () => {
    expect(salvageToolCallsFromText([
      '<tool_call>{"name":"unknown","arguments":{}}</tool_call>',
      '<function=unknown>{}</function>',
      '```json\n{"name":"unknown","arguments":{}}\n```',
    ].join('\n'), tools)).toEqual([]);
  });

  it('ignores malformed JSON and partial blocks', () => {
    expect(salvageToolCallsFromText([
      '<tool_call>{"name":"read_file","arguments":{oops}}</tool_call>',
      '<function=read_file>{oops}</function>',
      '```json\n{oops}\n```',
      '<tool_call>{"name":"read_file","arguments":{}}',
    ].join('\n'), tools)).toEqual([]);
  });

  it('ignores prose and unwrapped JSON', () => {
    expect(salvageToolCallsFromText('I will read_file next. {"name":"read_file","arguments":{}}', tools)).toEqual([]);
  });

  it('returns two different wrappers in document order', () => {
    expect(salvageToolCallsFromText([
      '```json\n{"name":"list_files","arguments":{}}\n```',
      '<tool_call>{"name":"read_file","arguments":{"path":"README.md"}}</tool_call>',
    ].join('\n'), tools)).toEqual([{ name: 'list_files', arguments: '{}' }, readCall]);
  });

  it.each([null, [], 'text', 42])('rejects non-object arguments: %j', (argumentsValue) => {
    expect(salvageToolCallsFromText(`<tool_call>${JSON.stringify({ name: 'read_file', arguments: argumentsValue })}</tool_call>`, tools)).toEqual([]);
  });

  it('requires an argument object and a string name', () => {
    expect(salvageToolCallsFromText([
      '<tool_call>{"name":"read_file"}</tool_call>',
      '<tool_call>{"name":42,"arguments":{}}</tool_call>',
      '<function=read_file>[]</function>',
      '```json\n[{"name":"read_file","arguments":{}}]\n```',
    ].join('\n'), tools)).toEqual([]);
  });
});
