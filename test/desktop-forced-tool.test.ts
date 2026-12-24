import { afterEach, describe, expect, it } from 'vitest';
import { forcesToolNext, forgetToolChoiceRefusals, isToolChoiceRefusal, rememberToolChoiceRefused, toolChoiceRefused } from '../apps/desktop/src/main/forced-tool';

afterEach(() => forgetToolChoiceRefusals());

describe('forcing a tool call after a reply that only talked', () => {
  const base = { tier: 'weak' as const, announcedWork: true, lead: false, wrapUp: false };

  it('forces one for a weak or capable model that announced work', () => {
    expect(forcesToolNext(base)).toBe(true);
    expect(forcesToolNext({ ...base, tier: 'capable' })).toBe(true);
  });

  it('never for a strong model, the Lead, a wrap-up, or a reply that did not announce work', () => {
    expect(forcesToolNext({ ...base, tier: 'strong' })).toBe(false);
    expect(forcesToolNext({ ...base, lead: true })).toBe(false);
    expect(forcesToolNext({ ...base, wrapUp: true })).toBe(false);
    expect(forcesToolNext({ ...base, announcedWork: false })).toBe(false);
  });

  it('knows a refusal of the setting, and remembers it per model', () => {
    expect(isToolChoiceRefusal(400, "Invalid value for 'tool_choice': 'required' is not supported")).toBe(true);
    expect(isToolChoiceRefusal(422, 'functionCallingConfig mode ANY not supported')).toBe(true);
    expect(isToolChoiceRefusal(400, 'messages: field required')).toBe(false);
    expect(toolChoiceRefused('vllm', 'm')).toBe(false);
    rememberToolChoiceRefused('vllm', 'M');
    expect(toolChoiceRefused('vllm', 'm')).toBe(true);
  });
});
