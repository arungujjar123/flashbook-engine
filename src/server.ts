import { createApp } from '@/app';
import { config } from '@/config';
import { startHoldsWorker } from '@/jobs/holds-worker';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { closeHoldsQueue } from '@/lib/queue';
import { redis } from '@/lib/redis';

async function main() {
  await redis.connect();

  // Hosts without a separate worker process (e.g. Render's free plan) can run the holds worker
  // here. With the API asleep nothing expires, but on wake-up the reconciliation sweep catches
  // every hold that expired meanwhile.
  const worker = config.RUN_WORKER_IN_API ? await startHoldsWorker() : null;
  if (worker) logger.info('holds worker running inside the API process');

  const server = createApp().listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'API listening');
  });
  // Behind a load balancer, idle keep-alive connections must outlive the balancer's own
  // (nginx: 30 s, deploy/nginx.conf). With Node's default of 5 s, nginx sometimes reused a
  // socket Node was closing and answered 502; seen in the k6 runs behind nginx.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');

    const force = setTimeout(() => {
      logger.error('forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();

    server.close(async () => {
      await worker?.close();
      await Promise.allSettled([closeHoldsQueue(), prisma.$disconnect(), redis.quit()]);
      clearTimeout(force);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
