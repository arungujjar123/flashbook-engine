import express from 'express';
import { pinoHttp } from 'pino-http';
import { logger } from '@/lib/logger';
import { requestId } from '@/middleware/request-id';
import { errorHandler, notFound } from '@/middleware/error-handler';
import { healthRouter } from '@/modules/health/health.router';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.use('/health', healthRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
