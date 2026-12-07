import { Router } from 'express';
import { idParam } from '@/lib/schemas';
import { getSeatMap } from './seats.service';

/** Mounted at /shows. */
export const showsRouter = Router();

showsRouter.get('/:id/seats', async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await getSeatMap(id));
});
