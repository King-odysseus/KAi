import type { ModelTier } from './model-tier';

/**
 * Making a model act instead of talk (Y4).
 *
 * A weak or capable model that ends a turn saying what it will do, with no tool call, is nudged; the nudged request
 * then also says a tool call is required, so the model cannot answer it with more prose. Never on a wrap-up turn
 * (that one must be words), never for the Lead, and never when the reply asks the person something. A provider that
 * refuses the setting is asked again without it, and not sent it again this session: the nudge's words still apply.
 */

export interface ForceToolInput {
  tier: ModelTier;
  /** The reply announced work it did not do (`announcesUnfinishedWork`, which is false for a question). */
  announcedWork: boolean;
  lead: boolean;
  wrapUp: boolean;
}

export function forcesToolNext(input: ForceToolInput): boolean {
  return input.tier !== 'strong' && input.announcedWork && !input.lead && !input.wrapUp;
}

const refused = new Set<string>();
const key = (provider: string, model: string) => `${provider}:${model}`.toLowerCase();

export function toolChoiceRefused(provider: string, model: string): boolean {
  return refused.has(key(provider, model));
}

export function rememberToolChoiceRefused(provider: string, model: string): void {
  refused.add(key(provider, model));
}

/** A 400 or 422 that names the tool-choice setting. */
export function isToolChoiceRefusal(status: number, detail: string): boolean {
  return (status === 400 || status === 422) && /tool[_ -]?choice|function_?calling_?config|toolConfig/i.test(detail);
}

/** For tests. */
export function forgetToolChoiceRefusals(): void {
  refused.clear();
}
