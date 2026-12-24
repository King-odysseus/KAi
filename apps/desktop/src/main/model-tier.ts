export type ModelTier = 'strong' | 'capable' | 'weak';

export interface ModelProfile {
  tier: ModelTier;
  /** Trust the model's own end-of-turn (no prose nudge, plan is advisory). */
  trustNaturalStop: boolean;
  /** The plan (update_plan) overrides a stop that leaves steps open. */
  planAuthoritative: boolean;
  /** Nudge when the reply narrates unfinished work instead of acting. */
  nudgeUnfinished: boolean;
  /** Max unfinished-work nudges before asking the user / stopping. */
  maxNudges: number;
  /** Run tests/diagnostics before accepting "done". */
  verifyBeforeDone: boolean;
  /** Recover tool calls a model emitted as text instead of native tool_calls. */
  salvageToolCalls: boolean;
  /** Strip inline reasoning markers (<think>, Harmony) into the hidden lane. */
  cleanInlineReasoning: boolean;
  /** When this model stalls (narrates instead of acting) it should be escalated to a stronger model. */
  escalateWhenStuck: boolean;
  /** The edit style this model does best with, when known (Y7). Set by the run from the model's evidence. */
  editStyle?: 'replace' | 'patch';
}

const STRONG_SUBSTRINGS: ReadonlyArray<string> = [
  'claude-opus',
  'claude-sonnet',
  'claude-3-5-sonnet',
  'claude-3-7',
  '-opus',
  '-sonnet',
  'gpt-4',
  'gpt-5',
];

const CAPABLE_SUBSTRINGS: ReadonlyArray<string> = [
  'haiku',
  'deepseek',
  'qwen2.5-72b',
  'qwen-max',
  'qwen3-235b',
  'qwq',
  'gemini-1.5-pro',
  'gemini-2',
  'gemini-flash',
  'mistral-large',
  'llama-70b',
  'llama3-70b',
  'llama-3.1-70b',
  'llama-3.3-70b',
];

const WEAK_SUBSTRINGS: ReadonlyArray<string> = [
  '7b',
  '8b',
  '13b',
  '14b',
  'phi',
  'gemma',
  'qwen2.5-coder-7b',
  'llama-3.2',
  'gguf',
];

const STRONG_WORD_BOUNDARY: ReadonlyArray<RegExp> = [/\bo1\b/, /\bo3\b/, /\bo4\b/];

const FLAGSHIP_PROVIDERS: ReadonlyArray<string> = ['anthropic', 'openai'];
const FLAGSHIP_SUBSTRINGS: ReadonlyArray<string> = ['opus', 'sonnet', 'haiku', 'gpt-4', 'gpt-5', 'chatgpt'];

function matchesAny(id: string, substrings: ReadonlyArray<string>): boolean {
  return substrings.some((s) => id.includes(s));
}

export function classifyModelTier(modelId: string, provider?: string): ModelTier {
  const id = (modelId ?? '').toLowerCase();
  const prov = (provider ?? '').toLowerCase();

  if (!id) {
    return 'weak';
  }

  if (matchesAny(id, WEAK_SUBSTRINGS)) {
    return 'weak';
  }

  if (matchesAny(id, STRONG_SUBSTRINGS) || STRONG_WORD_BOUNDARY.some((re) => re.test(id))) {
    return 'strong';
  }

  if (matchesAny(id, CAPABLE_SUBSTRINGS)) {
    return 'capable';
  }

  if (FLAGSHIP_PROVIDERS.includes(prov) && FLAGSHIP_SUBSTRINGS.some((f) => id.includes(f))) {
    return 'strong';
  }

  return 'weak';
}

const PROFILES: Record<ModelTier, ModelProfile> = {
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

export function profileFor(tier: ModelTier): ModelProfile {
  return { ...PROFILES[tier] };
}

export function profileForModel(modelId: string, provider?: string): ModelProfile {
  return profileFor(classifyModelTier(modelId, provider));
}