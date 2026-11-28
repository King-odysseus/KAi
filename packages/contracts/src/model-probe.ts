import { z } from 'zod';
import { providerIdSchema } from './primitives';

export const modelProbeInputSchema = z.object({
  provider: providerIdSchema,
  baseUrl: z.string().url().max(500),
  credentialId: z.string().min(1).max(200),
  model: z.string().trim().min(1).max(300),
}).strict();
export type ModelProbeInput = z.infer<typeof modelProbeInputSchema>;

export const modelProbeCheckSchema = z.object({
  passed: z.boolean(),
  reason: z.string().max(1_000).optional(),
  durationMs: z.number().int().nonnegative().optional(),
}).strict();

export const modelProbeResultSchema = z.object({
  model: z.string().min(1).max(300),
  checks: z.object({
    toolCall: modelProbeCheckSchema,
    toolFollowUp: modelProbeCheckSchema,
    jsonSchema: modelProbeCheckSchema,
    image: modelProbeCheckSchema,
    timing: modelProbeCheckSchema,
  }).strict(),
  totalDurationMs: z.number().int().nonnegative(),
}).strict();
export type ModelProbeResult = z.infer<typeof modelProbeResultSchema>;

export type ModelRoleNeed = 'tools' | 'structured-output' | 'images';

/** A role can only be assigned when its required capability probe passed. */
export function modelProbeGate(result: ModelProbeResult, needs: readonly ModelRoleNeed[]): { allowed: true } | { allowed: false; reason: string } {
  for (const need of needs) {
    const check = need === 'tools' ? result.checks.toolCall.passed && result.checks.toolFollowUp.passed
      : need === 'structured-output' ? result.checks.jsonSchema.passed
        : result.checks.image.passed;
    if (!check) {
      const failed = need === 'tools'
        ? [result.checks.toolCall, result.checks.toolFollowUp].find((item) => !item.passed)
        : need === 'structured-output' ? result.checks.jsonSchema : result.checks.image;
      return { allowed: false, reason: failed?.reason ?? `${need} probe failed.` };
    }
  }
  return { allowed: true };
}
