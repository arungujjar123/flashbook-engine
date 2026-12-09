import { Router } from 'express';
import { z } from 'zod';
import { idParam, pagination } from '@/lib/schemas';
import { currentUser, requireAuth } from '@/middleware/auth';
import { idempotency } from '@/middleware/idempotency';
import { bookingRateLimit } from '@/middleware/rate-limit';
import * as bookings from './bookings.service';

export const createBookingSchema = z.object({ holdId: z.uuid() });

/** Mounted at /bookings. */
export const bookingsRouter = Router();
bookingsRouter.use(requireAuth);

bookingsRouter.post('/', bookingRateLimit, idempotency, async (req, res) => {
  const { holdId } = createBookingSchema.parse(req.body);
  res.status(201).json(await bookings.createBooking(currentUser(req).id, holdId));
});

bookingsRouter.get('/', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  res.json(await bookings.listBookingsForUser(currentUser(req).id, limit, offset));
});

bookingsRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await bookings.getBookingForUser(currentUser(req).id, id));
});
