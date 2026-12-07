import { z } from 'zod';

export const webhookPayloadSchema = z.object({
  providerRef: z.string().min(1).max(100),
  bookingId: z.uuid(),
  amountPaise: z.number().int().min(0),
  status: z.enum(['SUCCEEDED', 'FAILED']),
});

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;
