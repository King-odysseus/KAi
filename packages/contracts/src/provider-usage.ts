import { z } from 'zod';

/** One allowance window a provider reports, e.g. Codex's 5h and weekly limits, or a rate-limit header pair. */
export const providerUsageWindowSchema = z
  .object({
    id: z.string().min(1),
    label: z.string(),
    usedPercent: z.number().min(0).max(100).optional(),
    remaining: z.number().optional(),
    limit: z.number().optional(),
    unit: z.enum(['percent', 'requests', 'tokens']).optional(),
    resetsAt: z.number().optional(),
    resetPassed: z.boolean().optional(),
  })
  .strict();

/** Everything known about one agent's allowance at one moment: CLI sessions, API headers and balances. */
export const providerUsageSnapshotSchema = z
  .object({
    key: z.string().min(1),
    source: z.enum(['cli', 'api']),
    label: z.string(),
    windows: z.array(providerUsageWindowSchema),
    balance: z.object({ amount: z.number(), currency: z.string() }).optional(),
    observedAt: z.number(),
    level: z.enum(['ok', 'warning', 'exceeded']),
  })
  .strict();

export type ProviderUsageWindow = z.infer<typeof providerUsageWindowSchema>;
export type ProviderUsageSnapshot = z.infer<typeof providerUsageSnapshotSchema>;