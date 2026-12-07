import { z } from 'zod';

export const idParam = z.object({ id: z.uuid() });

export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/** ISO 8601 timestamp with an explicit offset or Z, parsed into a Date. */
export const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
