import { createApp } from '@/app';
import { config } from '@/config';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { closeHoldsQueue } from '@/lib/queue';
import { redis } from '@/lib/redis';

async function main() {
  await redis.connect();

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
