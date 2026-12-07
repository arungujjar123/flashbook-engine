import { Router } from 'express';
import { idParam } from '@/lib/schemas';
import { currentUser, requireAuth } from '@/middleware/auth';
import { idempotency } from '@/middleware/idempotency';
import { bookingRateLimit } from '@/middleware/rate-limit';
import { createHoldSchema } from './holds.schemas';
import * as holds from './holds.service';

/** Mounted at the app root: /shows/:id/holds and /holds/:id. */
export const holdsRouter = Router();

holdsRouter.post(
  '/shows/:id/holds',
  requireAuth,
  bookingRateLimit,
  idempotency,
  async (req, res) => {
    const { id: showId } = idParam.parse(req.params);
    const { seatIds } = createHoldSchema.parse(req.body);
    res.status(201).json(await holds.createHold(currentUser(req).id, showId, seatIds));
  },
);

holdsRouter.get('/holds/:id', requireAuth, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await holds.getHoldForUser(currentUser(req).id, id));
});

holdsRouter.delete('/holds/:id', requireAuth, bookingRateLimit, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await holds.releaseHold(currentUser(req).id, id);
  res.status(204).end();
});
