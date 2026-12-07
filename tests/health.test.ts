import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';

// Integration test: needs Postgres and Redis running (`docker compose up -d`, or CI service containers).
describe('GET /health', () => {
  const app = createApp();

  beforeAll(() => redis.connect());
  afterAll(() => Promise.all([prisma.$disconnect(), redis.quit()]));

  it('returns 200 when Postgres and Redis are up', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      checks: { postgres: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('echoes a valid X-Request-Id and generates one otherwise', async () => {
    const given = await request(app).get('/health').set('X-Request-Id', 'abc-123');
    expect(given.headers['x-request-id']).toBe('abc-123');

    const generated = await request(app).get('/health').set('X-Request-Id', 'bad id!');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns the standard error shape for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', requestId: expect.any(String) });
  });
});
