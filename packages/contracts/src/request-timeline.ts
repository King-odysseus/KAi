import { z } from 'zod';

/** Local timestamps observed by KAI while handling one provider request. */
export const providerRequestTimelineSchema = z
  .object({
    requestSentAt: z.string().datetime().optional(),
    httpResponseReceivedAt: z.string().datetime().optional(),
    firstStreamEventAt: z.string().datetime().optional(),
    firstReasoningContentAt: z.string().datetime().optional(),
    firstVisibleAnswerAt: z.string().datetime().optional(),
    firstToolCallAt: z.string().datetime().optional(),
    completedAt: z.string().datetime().optional(),
  })
  .strict();
export type ProviderRequestTimeline = z.infer<typeof providerRequestTimelineSchema>;
