import express from 'express';
import { pinoHttp } from 'pino-http';
import { config } from '@/config';
import { docsRouter } from '@/docs/docs.router';
import { logger } from '@/lib/logger';
import { metricsMiddleware } from '@/lib/metrics';
import { requestId } from '@/middleware/request-id';
import { errorHandler, notFound } from '@/middleware/error-handler';
import { authRouter } from '@/modules/auth/auth.router';
import { benchRouter } from '@/modules/bench/bench.router';
import { bookingsRouter } from '@/modules/bookings/bookings.router';
import { adminRouter, eventsRouter } from '@/modules/catalog/catalog.router';
import { healthRouter } from '@/modules/health/health.router';
import { holdsRouter } from '@/modules/holds/holds.router';
import { metricsRouter } from '@/modules/metrics/metrics.router';
import { webhooksRouter } from '@/modules/payments/webhook.router';
import { showsRouter } from '@/modules/seats/seats.router';
import { webRouter } from '@/web/web.router';

export interface AppOptions {
  /** Directory of the built demo UI (web/dist); it is served only if it exists. */
  webDistDir?: string;
}

export function createApp(options: AppOptions = {}) {
  const app = express();

  app.disable('x-powered-by');
  // Behind a load balancer, take the client IP from X-Forwarded-For (used by rate limits).
  app.set('trust proxy', config.TRUST_PROXY ? 1 : false);
  app.use(requestId);
  app.use(metricsMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      // Health checks and Prometheus scrapes would drown out real traffic in the logs.
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
    }),
  );
  // Before express.json: webhook signatures are checked against the raw body.
  app.use('/webhooks', webhooksRouter);
  app.use(express.json({ limit: '100kb' }));

  app.use('/health', healthRouter);
  app.use('/metrics', metricsRouter);
  app.use(docsRouter);
  app.use('/auth', authRouter);
  app.use('/admin', adminRouter);
  app.use('/events', eventsRouter);
  app.use('/shows', showsRouter);
  app.use(holdsRouter);
  app.use('/bookings', bookingsRouter);
  if (config.BENCH_MODE) app.use('/bench', benchRouter);

  // The demo UI, last so API routes always win.
  const web = webRouter(options.webDistDir);
  if (web) app.use(web);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
