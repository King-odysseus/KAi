import { isLocalProvider, type ProviderId, type ReasoningEffort } from '@kai/contracts';
import type { ModelTier } from './model-tier';

/**
 * How hard a model is asked to think on each request (Y3).
 *
 * Every own-model request now carries an effort, from the model's level when nobody chose one: strong and capable
 * models think at medium, weak ones at low so they act instead of circling. The person's choice always wins: on the
 * gateway that is the Gateway effort setting (gateway-request.ts writes it over this), elsewhere the run's reasoning
 * choice. A provider that refuses the field gets the request again without it, and is not sent it again this session.
 */

export type TierEffort = 'low' | 'medium';

export function tierEffort(tier: ModelTier): TierEffort {
  return tier === 'weak' ? 'low' : 'medium';
}

/** Providers known to refuse an unknown `reasoning_effort` field outright. */
const REFUSES_EFFORT: ReadonlySet<string> = new Set(['mistral']);

const refused = new Set<string>();
const refusalKey = (provider: string, model: string) => `${provider}:${model}`.toLowerCase();

export interface ChatEffortInput {
  provider: string;
  model: string;
  tier: ModelTier;
  ownGateway: boolean;
  /** The run's reasoning choice, if the person made one. */
  chosen?: ReasoningEffort;
  /** The cheap effort for a routine round after a tool step that went well. */
  routine?: 'none' | 'low';
}

/** The effort fields for one chat-completions request body. */
export function chatEffortFields(input: ChatEffortInput): { gateway_effort?: string; reasoning_effort?: string } {
  // The gateway takes its own field; gateway-request.ts replaces it with the person's setting when they set one.
  if (input.ownGateway) return { gateway_effort: tierEffort(input.tier) };
  if (REFUSES_EFFORT.has(input.provider) || refused.has(refusalKey(input.provider, input.model))) return {};
  // A model on this computer has no level default: what it does at an effort is up to the server running it.
  const fallback = isLocalProvider(input.provider as ProviderId) ? undefined : tierEffort(input.tier);
  const value = input.routine ?? input.chosen ?? fallback;
  return value ? { reasoning_effort: value } : {};
}

/** The `reasoning` object for a Responses API request. */
export function responsesEffortField(input: Omit<ChatEffortInput, 'ownGateway' | 'routine'>): { reasoning?: { effort: string } } {
  if (refused.has(refusalKey(input.provider, input.model))) return {};
  const value = input.chosen === 'max' ? 'high' : input.chosen ?? tierEffort(input.tier);
  return { reasoning: { effort: value } };
}

/** A 400 or 422 that names the effort field: the request is sent again without it. */
export function isEffortRefusal(status: number, detail: string): boolean {
  return (status === 400 || status === 422) && /reasoning[_. ]?effort|\breasoning\b|\beffort\b|thinking/i.test(detail);
}

export function rememberEffortRefused(provider: string, model: string): void {
  refused.add(refusalKey(provider, model));
}

/** For tests. */
export function forgetEffortRefusals(): void {
  refused.clear();
}
