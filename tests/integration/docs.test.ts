import type { Router } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { buildOpenApiSpec } from '@/docs/openapi';
import { authRouter } from '@/modules/auth/auth.router';
import { bookingsRouter } from '@/modules/bookings/bookings.router';
import { adminRouter, eventsRouter } from '@/modules/catalog/catalog.router';
import { healthRouter } from '@/modules/health/health.router';
import { holdsRouter } from '@/modules/holds/holds.router';
import { metricsRouter } from '@/modules/metrics/metrics.router';
import { webhooksRouter } from '@/modules/payments/webhook.router';
import { showsRouter } from '@/modules/seats/seats.router';

const app = createApp();
const spec = buildOpenApiSpec();

/** Mount points as in src/app.ts. /bench (load tests only) is left out of the docs on purpose. */
const MOUNTED: [string, Router][] = [
  ['/auth', authRouter],
  ['/admin', adminRouter],
  ['/events', eventsRouter],
  ['/shows', showsRouter],
  ['', holdsRouter],
  ['/bookings', bookingsRouter],
  ['/webhooks', webhooksRouter],
  ['/health', healthRouter],
  ['/metrics', metricsRouter],
];

type RouteLayer = { route?: { path: string; methods: Record<string, boolean> } };

function routesOf(prefix: string, router: Router): string[] {
  return (router.stack as RouteLayer[]).flatMap((layer) => {
    if (!layer.route) return [];
    const path = `${prefix}${layer.route.path === '/' ? '' : layer.route.path}` || '/';
    const openApiPath = path.replace(/:(\w+)/g, '{$1}');
    return Object.keys(layer.route.methods).map((method) => `${method} ${openApiPath}`);
  });
}

describe('API docs', () => {
  it('documents every route the API serves, and nothing that does not exist', () => {
    const served = MOUNTED.flatMap(([prefix, router]) => routesOf(prefix, router)).sort();
    const documented = Object.entries(spec.paths)
      .flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method} ${path}`))
      .sort();

    expect(served.length).toBeGreaterThan(15);
    expect(documented).toEqual(served);
  });

  it('serves the spec at /openapi.json', async () => {
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    // Request bodies come from the zod schemas that validate them.
    const hold = res.body.paths['/shows/{id}/holds'].post;
    expect(hold.requestBody.content['application/json'].schema).toMatchObject({
      type: 'object',
      required: ['seatIds'],
      properties: { seatIds: { type: 'array', minItems: 1 } },
    });
  });

  it('serves Swagger UI at /docs', async () => {
    const res = await request(app).get('/docs/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('swagger-ui');
  });
});
