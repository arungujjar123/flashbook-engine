import { Router } from 'express';
import { z } from 'zod';
import { benchStats, resetBench } from './bench.service';
import { STRATEGIES, STRATEGY_NAMES } from './strategies';

/**
 * The locking-strategy experiment. Mounted at /bench only when BENCH_MODE=true (refused in
 * production). No auth or rate limits on purpose: it exists to be hammered by k6.
 */
export const benchRouter = Router();

const resetSchema = z.object({ seats: z.number().int().min(1).max(100_000) });
const bookSchema = z.object({
  seatId: z.number().int().min(1),
  userRef: z.string().min(1).max(100).default('anonymous'),
});
const strategyParam = z.object({ strategy: z.enum(STRATEGY_NAMES) });

benchRouter.post('/reset', async (req, res) => {
  res.json(await resetBench(resetSchema.parse(req.body).seats));
});

benchRouter.get('/stats', async (_req, res) => {
  res.json(await benchStats());
});

benchRouter.post('/:strategy/book', async (req, res) => {
  const { strategy } = strategyParam.parse(req.params);
  const { seatId, userRef } = bookSchema.parse(req.body);
  const result = await STRATEGIES[strategy](seatId, userRef);
  res.status(result.booked ? 201 : 409).json({ strategy, seatId, ...result });
});
