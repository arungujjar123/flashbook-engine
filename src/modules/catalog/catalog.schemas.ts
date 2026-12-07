import { z } from 'zod';
import { isoDate } from '@/lib/schemas';

export const seatTier = z.enum(['PREMIUM', 'GOLD', 'SILVER']);

const MAX_SEATS_PER_VENUE = 5000;

export const createVenueSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    city: z.string().trim().min(1).max(80),
    rows: z
      .array(
        z.object({
          label: z
            .string()
            .trim()
            .regex(/^[A-Z]{1,3}$/, 'must be 1-3 uppercase letters'),
          seatCount: z.number().int().min(1).max(200),
          tier: seatTier,
        }),
      )
      .min(1)
      .max(100),
  })
  .superRefine((venue, ctx) => {
    const labels = venue.rows.map((row) => row.label);
    const duplicate = labels.find((label, i) => labels.indexOf(label) !== i);
    if (duplicate) {
      ctx.addIssue({ code: 'custom', path: ['rows'], message: `row ${duplicate} appears twice` });
    }
    const total = venue.rows.reduce((sum, row) => sum + row.seatCount, 0);
    if (total > MAX_SEATS_PER_VENUE) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows'],
        message: `venue has ${total} seats; the maximum is ${MAX_SEATS_PER_VENUE}`,
      });
    }
  });

export const createEventSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  durationMin: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
});

export const createShowSchema = z
  .object({
    eventId: z.uuid(),
    venueId: z.uuid(),
    startsAt: isoDate,
    /** Defaults to now: tickets go on sale immediately. */
    saleStartsAt: isoDate.optional(),
    /** Price in paise for each tier the venue has. */
    pricesPaise: z.partialRecord(seatTier, z.number().int().min(0).max(10_000_000)),
  })
  .refine((show) => show.startsAt.getTime() > Date.now(), {
    path: ['startsAt'],
    message: 'must be in the future',
  })
  .refine((show) => !show.saleStartsAt || show.saleStartsAt < show.startsAt, {
    path: ['saleStartsAt'],
    message: 'must be before startsAt',
  });

export type CreateVenueInput = z.infer<typeof createVenueSchema>;
export type CreateEventInput = z.infer<typeof createEventSchema>;
export type CreateShowInput = z.infer<typeof createShowSchema>;
