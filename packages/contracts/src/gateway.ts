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

/** `ignored` covers a gateway that is not recording runs or cannot be reached: nothing to tell the person. */
export type GatewayFeedbackResult =
  | { state: 'recorded'; outcome: 'good' | 'bad' }
  | { state: 'ignored' }
  | { state: 'refused'; message: string };
