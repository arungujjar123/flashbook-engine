import { createServer } from 'node:http';
import { config } from '@/config';
import { startHoldsWorker } from '@/jobs/holds-worker';
import { logger } from '@/lib/logger';
import { registry } from '@/lib/metrics';
import { prisma } from '@/lib/prisma';
import { closeHoldsQueue } from '@/lib/queue';
import { redis } from '@/lib/redis';

/** Background process: same codebase as the API, started with `npm run worker`. */
async function main() {
  const worker = await startHoldsWorker();
  logger.info(
    { concurrency: config.WORKER_CONCURRENCY, sweepEveryMs: config.HOLD_SWEEP_INTERVAL_MS },
    'worker started',
  );

  // The worker has no API, so it serves its own metrics (holds_expired_total lives here).
  const metricsServer = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => res.writeHead(200, { 'Content-Type': registry.contentType }).end(body))
      .catch(() => res.writeHead(500).end());
  }).listen(config.WORKER_METRICS_PORT);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    const force = setTimeout(() => process.exit(1), 15_000).unref();
    // close() waits for jobs in progress to finish, so no hold is left half-expired.
    metricsServer.close();
    await worker.close();
    await Promise.allSettled([closeHoldsQueue(), prisma.$disconnect(), redis.quit()]);
    clearTimeout(force);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
