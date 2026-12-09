import { Router } from 'express';
import { idParam, pagination } from '@/lib/schemas';
import { requireAuth, requireRole } from '@/middleware/auth';
import { createEventSchema, createShowSchema, createVenueSchema } from './catalog.schemas';
import * as catalog from './catalog.service';
import { resetShow } from './show-reset';

/** Admin-only catalogue management, mounted at /admin. */
export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole('ADMIN'));

adminRouter.post('/venues', async (req, res) => {
  res.status(201).json(await catalog.createVenue(createVenueSchema.parse(req.body)));
});

adminRouter.post('/events', async (req, res) => {
  res.status(201).json(await catalog.createEvent(createEventSchema.parse(req.body)));
});

adminRouter.post('/shows', async (req, res) => {
  res.status(201).json(await catalog.createShow(createShowSchema.parse(req.body)));
});

adminRouter.post('/shows/:id/reset', async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await resetShow(id));
});

/** Public browsing, mounted at /events. */
export const eventsRouter = Router();

eventsRouter.get('/', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  res.json(await catalog.listEvents(limit, offset));
});

eventsRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await catalog.getEvent(id));
});

eventsRouter.get('/:id/shows', async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await catalog.listUpcomingShows(id));
});
