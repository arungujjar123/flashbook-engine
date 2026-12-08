import { Router } from 'express';
import { idParam } from '@/lib/schemas';
import { getSeatMap } from './seats.service';

/** Mounted at /shows. */
export const showsRouter = Router();

showsRouter.get('/:id/seats', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { json, etag, cache } = await getSeatMap(id);
  res.setHeader('X-Cache', cache);
  // Already serialised and hashed once for every request sharing this build; with the ETag
  // set, Express skips hashing the body again and answers If-None-Match with 304.
  res.setHeader('ETag', etag);
  res.type('json').send(json);
});
