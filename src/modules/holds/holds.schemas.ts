import { z } from 'zod';
import { config } from '@/config';

export const createHoldSchema = z.object({
  seatIds: z
    .array(z.uuid())
    .min(1)
    .max(config.MAX_SEATS_PER_HOLD)
    .refine((ids) => new Set(ids).size === ids.length, 'must not contain duplicates'),
});
