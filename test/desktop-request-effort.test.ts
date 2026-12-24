import { afterEach, describe, expect, it } from 'vitest';
import {
  chatEffortFields,
  forgetEffortRefusals,
  isEffortRefusal,
  rememberEffortRefused,
  responsesEffortField,
  tierEffort,
} from '../apps/desktop/src/main/request-effort';

afterEach(() => forgetEffortRefusals());

describe('effort for a model level', () => {
  it('asks strong and capable models for medium and weak ones for low', () => {
    expect(tierEffort('strong')).toBe('medium');
    expect(tierEffort('capable')).toBe('medium');
    expect(tierEffort('weak')).toBe('low');
  });

  it('sends the gateway its own field, never reasoning_effort', () => {
    expect(chatEffortFields({ provider: 'openai-compatible', model: 'gateway/coding', tier: 'weak', ownGateway: true, chosen: 'high', routine: 'none' }))
      .toEqual({ gateway_effort: 'low' });
  });

  it('lets a routine round and then the person\'s choice win over the level elsewhere', () => {
    const base = { provider: 'deepseek', model: 'deepseek-chat', tier: 'capable' as const, ownGateway: false };
    expect(chatEffortFields(base)).toEqual({ reasoning_effort: 'medium' });
    expect(chatEffortFields({ ...base, chosen: 'high' })).toEqual({ reasoning_effort: 'high' });
    expect(chatEffortFields({ ...base, chosen: 'high', routine: 'low' })).toEqual({ reasoning_effort: 'low' });
  });

  it('gives a model on this computer only an effort somebody chose', () => {
    const base = { provider: 'ollama', model: 'qwen3:8b', tier: 'weak' as const, ownGateway: false };
    expect(chatEffortFields(base)).toEqual({});
    expect(chatEffortFields({ ...base, chosen: 'high' })).toEqual({ reasoning_effort: 'high' });
  });

  it('never sends it to a provider that refuses it, or to a model that already did', () => {
    expect(chatEffortFields({ provider: 'mistral', model: 'mistral-large', tier: 'strong', ownGateway: false })).toEqual({});
    rememberEffortRefused('groq', 'llama-3.3');
    expect(chatEffortFields({ provider: 'groq', model: 'llama-3.3', tier: 'capable', ownGateway: false })).toEqual({});
    expect(responsesEffortField({ provider: 'groq', model: 'llama-3.3', tier: 'capable' })).toEqual({});
  });

  it('sends the Responses API a reasoning object, with max read as high', () => {
    expect(responsesEffortField({ provider: 'openai', model: 'gpt-5.5', tier: 'strong' })).toEqual({ reasoning: { effort: 'medium' } });
    expect(responsesEffortField({ provider: 'openai', model: 'gpt-5.5', tier: 'strong', chosen: 'max' })).toEqual({ reasoning: { effort: 'high' } });
  });

  it('knows a refusal of the field from any other bad request', () => {
    expect(isEffortRefusal(400, '{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}')).toBe(true);
    expect(isEffortRefusal(400, "Unsupported parameter: 'reasoning.effort' is not supported with this model.")).toBe(true);
    expect(isEffortRefusal(422, 'extra_forbidden: thinking')).toBe(true);
    expect(isEffortRefusal(400, 'messages: field required')).toBe(false);
    expect(isEffortRefusal(500, 'reasoning_effort')).toBe(false);
  });
});
