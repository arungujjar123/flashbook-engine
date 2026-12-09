import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import client from 'prom-client';
import { config } from '@/config';
import { UnauthorizedError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { registry } from '@/lib/metrics';
import { getHoldsQueue } from '@/lib/queue';

/**
 * Queue depth, read from Redis when Prometheus scrapes. Lives with the API's registry because
 * the API is the process that is always scraped; the queue itself is shared.
 */
new client.Gauge({
  name: 'queue_jobs',
  help: 'Jobs in the holds queue, by state (delayed = hold expiries waiting for their time)',
  labelNames: ['state'] as const,
  registers: [registry],
  async collect() {
    try {
      const counts = await getHoldsQueue().getJobCounts('waiting', 'delayed', 'active', 'failed');
      for (const [state, count] of Object.entries(counts)) this.set({ state }, count);
    } catch (err) {
      logger.warn({ err }, 'could not read queue counts for metrics');
    }
  },
});

new client.Gauge({
  name: 'queue_waiting_jobs',
  help: 'Jobs ready to run but not picked up yet; growing means the worker is falling behind',
  registers: [registry],
  async collect() {
    try {
      this.set(await getHoldsQueue().getWaitingCount());
    } catch (err) {
      logger.warn({ err }, 'could not read queue counts for metrics');
    }
  },
});

function authorised(header: string | undefined): boolean {
  if (!config.METRICS_TOKEN) return true;
  const given = Buffer.from(header?.replace(/^Bearer /i, '') ?? '');
  const expected = Buffer.from(config.METRICS_TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Mounted at /metrics. */
export const metricsRouter = Router();

metricsRouter.get('/', async (req, res) => {
  if (!authorised(req.header('authorization'))) throw new UnauthorizedError();
  res.type(registry.contentType).send(await registry.metrics());
});
