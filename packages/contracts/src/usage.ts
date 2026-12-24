import { z } from 'zod';
import { isLocalProvider } from './direct-providers';

const usdSchema = z.number().finite().nonnegative();

export const usageBudgetSchema = z
  .object({
    mode: z.enum(['warn', 'block']).default('warn'),
    // Asks before one direct API run goes past this much, whatever the other limits say. Zero turns it off, which is
    // the default: a run is not interrupted by a number the person did not choose.
    perRunUsd: usdSchema.default(0),
    perConversationUsd: usdSchema.default(0),
    dailyUsd: usdSchema.default(0),
    monthlyUsd: usdSchema.default(0),
    providerDailyUsd: z.record(z.string().min(1), usdSchema).default({}),
    // When a conversation's history reaches about this many tokens, KAI summarises the older turns before the next
    // request. Hosted models (Claude, DeepSeek, Codex, Z.ai) hold far more than a local one and lose detail and their
    // prompt cache at every fold, so they fold late. It applies to every place an agent runs (composer, Crew, Studio, workflows). Zero turns it off.
    compactAtTokens: z.number().int().min(0).max(2_000_000).default(150_000),
    // The same, for a model running on this machine or the home network (LM Studio, Ollama and the like). Those have
    // small context windows and slow prompt processing. A model that reports its window folds at half of it instead, and
    // gateway models always do, so this applies only to a local model whose window is not known. Zero uses the size above.
    compactAtTokensLocal: z.number().int().min(0).max(2_000_000).default(150_000),
    // A job on the person's own gateway whose prompt (as the gateway counts it) passes this many tokens is handed off: the
    // model writes a short note and the work goes on as a fresh job that starts from it. Writing slows as the prompt grows
    // (26 tokens a second at 20-40k, 16 at 120-140k). Zero turns it off.
    gatewayHandoffTokens: z.number().int().min(0).max(2_000_000).default(100_000),
  })
  .strict();

export const usageLimitScopeSchema = z.enum(['conversation', 'daily', 'monthly', 'provider']);

export const usageLimitStatusSchema = z
  .object({
    scope: usageLimitScopeSchema,
    provider: z.string().optional(),
    limitUsd: usdSchema,
    spentUsd: usdSchema,
    ratio: z.number().nonnegative(),
    level: z.enum(['ok', 'warning', 'exceeded']),
  })
  .strict();

const usageTotalsSchema = z
  .object({
    usd: usdSchema,
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    runs: z.number().int().nonnegative(),
  })
  .strict();

export const usageSummarySchema = z
  .object({
    generatedAt: z.string().min(1),
    currency: z.literal('USD'),
    // Dollar amounts are computed from reported token counts and a price catalogue.
    estimate: z.literal(true),
    todayUsd: usdSchema,
    monthUsd: usdSchema,
    conversationUsd: usdSchema.nullable(),
    unpricedRuns: z.number().int().nonnegative(),
    byDay: z.array(z.object({ day: z.string().min(1), usd: usdSchema }).strict()),
    byProvider: z.array(usageTotalsSchema.extend({ provider: z.string().min(1) }).strict()),
    byModel: z.array(usageTotalsSchema.extend({ provider: z.string().min(1), model: z.string().min(1) }).strict()),
    byConversation: z.array(
      z.object({ conversationId: z.string().min(1), title: z.string(), usd: usdSchema }).strict(),
    ),
    budget: usageBudgetSchema,
    limits: z.array(usageLimitStatusSchema),
    blocked: z.boolean(),
    blockedReason: z.string().nullable(),
  })
  .strict();

export type UsageBudget = z.infer<typeof usageBudgetSchema>;
export type UsageLimitStatus = z.infer<typeof usageLimitStatusSchema>;
export type UsageSummary = z.infer<typeof usageSummarySchema>;

export const defaultUsageBudget: UsageBudget = {
  mode: 'warn',
  perRunUsd: 0,
  perConversationUsd: 0,
  dailyUsd: 0,
  monthlyUsd: 0,
  providerDailyUsd: {},
  compactAtTokens: 150_000,
  compactAtTokensLocal: 150_000,
  gatewayHandoffTokens: 100_000,
};

/**
 * The history size at which a run for this provider is summarised. Hosted models use the main setting; a local one
 * uses its own, smaller, setting. Turning the main setting off turns every automatic compaction off, so the person's
 * "never compact on my own" is honoured whichever model runs.
 */
export function compactThresholdFor(
  budget: Pick<UsageBudget, 'compactAtTokens' | 'compactAtTokensLocal'>,
  provider: string | null | undefined,
  /** The model's own context window, when the server reported it. A local model then folds at half of what it holds. */
  contextWindow?: number | null,
): number {
  if (budget.compactAtTokens <= 0) return 0;
  const local = Boolean(provider && isLocalProvider(provider as Parameters<typeof isLocalProvider>[0]));
  // A gateway fronts local models too, so it folds by its model's window rather than the hosted-model setting.
  const windowAware = local || provider === 'openai-compatible';
  if (windowAware && contextWindow && contextWindow > 0) return Math.max(4_000, Math.floor(contextWindow * LOCAL_WINDOW_SHARE));
  if (local && budget.compactAtTokensLocal > 0) return budget.compactAtTokensLocal;
  // A hosted model whose window is known is not held to a setting written for smaller ones: DeepSeek V4 holds a
  // million tokens and was folding at 60,000. The setting stays the floor, and models KAI knows nothing about keep it.
  if (contextWindow && contextWindow > 0) return Math.max(budget.compactAtTokens, Math.min(HOSTED_COMPACT_CEILING, Math.floor(contextWindow * LOCAL_WINDOW_SHARE)));
  return budget.compactAtTokens;
}

/**
 * The share of a model's window its conversation may use before it folds. The rest is for the instructions, the tool
 * list and the reply, which go with every request. Raised from a half (Y6): with them, a fold now comes at about 80% of
 * the window, so it comes less often and the cached prefix is kept for longer.
 */
export const LOCAL_WINDOW_SHARE = 0.65;

/**
 * The most a hosted model's run holds before it folds, however large its window: every request resends the whole
 * history, so past this a run pays for a great deal of context to gain little.
 */
export const HOSTED_COMPACT_CEILING = 400_000;

/**
 * The window to plan a run around: the person's own override for the model if they set one, otherwise what the server
 * last reported for it in its model list.
 */
export function modelContextFor(
  settings: { modelContextOverride?: Record<string, number>; localModelContext?: Record<string, number> },
  model: string | null | undefined,
): number | undefined {
  if (!model) return undefined;
  return settings.modelContextOverride?.[model] ?? settings.localModelContext?.[model] ?? gatewayContextFor(model) ?? hostedContextFor(model);
}

/**
 * Windows of hosted models whose API does not report one, as their makers published them (checked 2026-12-08). Only a
 * figure that was found is listed: a model missing here keeps the person's own compaction setting.
 */
const HOSTED_WINDOWS: ReadonlyArray<readonly [RegExp, number]> = [
  // DeepSeek: 1M is the default on every official V4 service, Pro and Flash (and V4.1 Flash).
  [/^deepseek-(?:v4(?:\.\d+)?(?:-|$)|flash$)/, 1_000_000],
  // Anthropic: Opus 5.5 and Sonnet 5.5 hold 1M by default.
  [/^claude-(?:opus|sonnet)-5[.-]5(?:-|$)/, 1_000_000],
  // OpenAI: GPT-6 Astra's API window.
  [/^gpt-6(?:\.\d+)?-astra(?:-|$)/, 1_050_000],
  // Moonshot: Kimi K3.
  [/^kimi-k3(?:-|$)/, 1_048_576],
  // Z.ai: GLM-5.3 holds 1M; GLM-5.1 200K.
  [/^glm-5\.3(?:-|$)/, 1_048_576],
  [/^glm-5\.1(?:-|$)/, 200_000],
];

export function hostedContextFor(model: string): number | undefined {
  const id = model.toLowerCase().split('/').at(-1)!;
  return HOSTED_WINDOWS.find(([pattern]) => pattern.test(id))?.[1];
}

/** Gateway aliases omit context lengths from /v1/models, so use the gateway's configured loaded windows. */
export function gatewayContextFor(model: string): number | undefined {
  if (/^gateway\/(?:general|vision|research)$/i.test(model)) return 65_536;
  // The coding route has no fallback: it is served by the coder model or refused.
  if (/^gateway\/coding$/i.test(model)) return 131_072;
  return undefined;
}
