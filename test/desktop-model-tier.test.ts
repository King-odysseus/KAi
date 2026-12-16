import { describe, expect, it } from 'vitest';
import {
  classifyModelTier,
  profileFor,
  profileForModel,
  type ModelProfile,
  type ModelTier,
} from '../apps/desktop/src/main/model-tier';

const EXPECTED_PROFILES: Record<ModelTier, ModelProfile> = {
  strong: {
    tier: 'strong',
    trustNaturalStop: true,
    planAuthoritative: false,
    nudgeUnfinished: false,
    maxNudges: 0,
    verifyBeforeDone: false,
    salvageToolCalls: false,
    cleanInlineReasoning: true,
    escalateWhenStuck: false,
  },
  capable: {
    tier: 'capable',
    trustNaturalStop: false,
    planAuthoritative: false,
    nudgeUnfinished: true,
    maxNudges: 2,
    verifyBeforeDone: true,
    salvageToolCalls: false,
    cleanInlineReasoning: true,
    escalateWhenStuck: false,
  },
  weak: {
    tier: 'weak',
    trustNaturalStop: false,
    planAuthoritative: true,
    nudgeUnfinished: true,
    maxNudges: 4,
    verifyBeforeDone: true,
    salvageToolCalls: true,
    cleanInlineReasoning: true,
    escalateWhenStuck: true,
  },
};

describe('classifyModelTier', () => {
  it('classifies Anthropic Opus and Sonnet as strong', () => {
    expect(classifyModelTier('claude-opus-4-5')).toBe('strong');
    expect(classifyModelTier('claude-sonnet-4-5')).toBe('strong');
    expect(classifyModelTier('claude-3-5-sonnet-latest')).toBe('strong');
    expect(classifyModelTier('claude-3-7-sonnet')).toBe('strong');
  });

  it('classifies OpenAI GPT-4-class and o-series as strong', () => {
    expect(classifyModelTier('gpt-4o')).toBe('strong');
    expect(classifyModelTier('gpt-4.1')).toBe('strong');
    expect(classifyModelTier('gpt-5')).toBe('strong');
    expect(classifyModelTier('o1-preview')).toBe('strong');
    expect(classifyModelTier('o3-mini')).toBe('strong');
    expect(classifyModelTier('o4-mini')).toBe('strong');
  });

  it('uses the provider as a hint for Anthropic and OpenAI flagship ids', () => {
    expect(classifyModelTier('claude-preview-sonnet', 'anthropic')).toBe('strong');
    expect(classifyModelTier('gpt-4o', 'openai')).toBe('strong');
    expect(classifyModelTier('chatgpt-internal', 'openai')).toBe('strong');
    expect(classifyModelTier('some-unknown-model', 'openai')).toBe('weak');
    expect(classifyModelTier('some-unknown-model', 'local')).toBe('weak');
  });

  it('classifies mid-capability models as capable', () => {
    expect(classifyModelTier('claude-3-5-haiku-latest')).toBe('capable');
    expect(classifyModelTier('deepseek-chat')).toBe('capable');
    expect(classifyModelTier('deepseek-reasoner')).toBe('capable');
    expect(classifyModelTier('qwen2.5-72b-instruct')).toBe('capable');
    expect(classifyModelTier('qwen-max')).toBe('capable');
    expect(classifyModelTier('qwen3-235b-a22b')).toBe('capable');
    expect(classifyModelTier('qwq-32b-preview')).toBe('capable');
    expect(classifyModelTier('gemini-1.5-pro')).toBe('capable');
    expect(classifyModelTier('gemini-2.0-flash')).toBe('capable');
    expect(classifyModelTier('mistral-large-latest')).toBe('capable');
    expect(classifyModelTier('llama-3.3-70b-instruct')).toBe('capable');
  });

  it('classifies small and local models as weak', () => {
    expect(classifyModelTier('qwen2.5-coder-7b')).toBe('weak');
    expect(classifyModelTier('llama-3.2-3b-instruct')).toBe('weak');
    expect(classifyModelTier('phi-4')).toBe('weak');
    expect(classifyModelTier('gemma-2-9b')).toBe('weak');
    expect(classifyModelTier('mistral-7b-openorca.Q4_K_M.gguf')).toBe('weak');
    expect(classifyModelTier('llama-3.1-8b')).toBe('weak');
  });

  it('defaults unrecognized ids to weak so unknown models get the guardrails', () => {
    expect(classifyModelTier('random-model-x')).toBe('weak');
    expect(classifyModelTier('')).toBe('weak');
    expect(classifyModelTier('some-random-llm', 'mistral')).toBe('weak');
  });

  it('matches case-insensitively', () => {
    expect(classifyModelTier('CLAUDE-OPUS-4')).toBe('strong');
    expect(classifyModelTier('DeepSeek-Chat')).toBe('capable');
    expect(classifyModelTier('QWEN2.5-CODER-7B')).toBe('weak');
  });
});

describe('profileFor', () => {
  it('returns the documented flags for strong', () => {
    expect(profileFor('strong')).toEqual(EXPECTED_PROFILES.strong);
  });

  it('returns the documented flags for capable', () => {
    expect(profileFor('capable')).toEqual(EXPECTED_PROFILES.capable);
  });

  it('returns the documented flags for weak', () => {
    expect(profileFor('weak')).toEqual(EXPECTED_PROFILES.weak);
  });

  it('always strips inline reasoning regardless of tier', () => {
    for (const tier of ['strong', 'capable', 'weak'] as const) {
      expect(profileFor(tier).cleanInlineReasoning).toBe(true);
    }
  });

  it('returns a copy so callers cannot mutate the shared table', () => {
    const profile = profileFor('weak');
    profile.maxNudges = 99;
    expect(profileFor('weak').maxNudges).toBe(4);
  });
});

describe('profileForModel', () => {
  it('composes classifyModelTier and profileFor', () => {
    expect(profileForModel('claude-opus-4-5')).toEqual(EXPECTED_PROFILES.strong);
    expect(profileForModel('deepseek-chat')).toEqual(EXPECTED_PROFILES.capable);
    expect(profileForModel('random-model-x')).toEqual(EXPECTED_PROFILES.weak);
    expect(profileForModel('qwen2.5-coder-7b')).toEqual(EXPECTED_PROFILES.weak);
  });

  it('passes the provider hint through to the classifier', () => {
    expect(profileForModel('claude-preview-sonnet', 'anthropic')).toEqual(EXPECTED_PROFILES.strong);
    expect(profileForModel('some-flagship', 'local')).toEqual(EXPECTED_PROFILES.weak);
  });
});