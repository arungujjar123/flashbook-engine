import type { RequestHandler } from 'express';
import client from 'prom-client';

/**
 * Prometheus metrics (docs/ARCHITECTURE.md section 6). One registry per process: the API serves
 * it at /metrics, the worker on its own small HTTP port (METRICS_PORT). Each process only
 * reports what happens in it: holds_expired_total comes from the worker, the rest from the API.
 */
export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency, by route pattern (not raw URL, to keep label values bounded)',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const holdsCreated = new client.Counter({
  name: 'holds_created_total',
  help: 'Holds created',
  registers: [registry],
});

export const holdConflicts = new client.Counter({
  name: 'hold_conflicts_total',
  help: 'Hold requests refused because a seat was taken, by the layer that refused them',
  labelNames: ['layer'] as const, // redis: the Lua lock; postgres: the conditional UPDATE
  registers: [registry],
});

export const bookingsConfirmed = new client.Counter({
  name: 'bookings_confirmed_total',
  help: 'Bookings confirmed by a successful payment webhook',
  registers: [registry],
});

export const paymentWebhooks = new client.Counter({
  name: 'payment_webhooks_total',
  help: 'Payment webhooks processed, by outcome',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export const holdsExpired = new client.Counter({
  name: 'holds_expired_total',
  help: 'Holds expired by the worker (delayed job or reconciliation sweep)',
  registers: [registry],
});

/** Times every request; the route label is the matched pattern, e.g. /shows/:id/holds. */
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route = req.route?.path
      ? `${req.baseUrl}${req.route.path === '/' ? '' : req.route.path}` || '/'
      : 'unmatched';
    end({ method: req.method, route, status: String(res.statusCode) });
  });
  next();
};
