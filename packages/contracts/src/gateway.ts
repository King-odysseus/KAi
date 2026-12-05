import { z } from 'zod';

/** A thumbs up or down on a finished answer from the person's own gateway. */
export const gatewayFeedbackInputSchema = z
  .object({
    requestId: z.string().min(1).max(200),
    good: z.boolean(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export type GatewayFeedbackInput = z.infer<typeof gatewayFeedbackInputSchema>;

/**
 * `ignored` is not an error: the gateway did not keep the rating. `reason` says why in one quiet line, so a click never
 * looks like it did nothing. `status` is what the gateway answered, for the log.
 */
export type GatewayFeedbackResult =
  | { state: 'recorded'; outcome: 'good' | 'bad' }
  | { state: 'ignored'; reason: string; status?: number }
  | { state: 'refused'; message: string };
