import '../helpers/metrics-token';
import request from 'supertest';
import { createApp } from '@/app';

const app = createApp();

it('requires the bearer token when METRICS_TOKEN is set', async () => {
  expect((await request(app).get('/metrics')).status).toBe(401);
  expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(
    401,
  );

  const ok = await request(app)
    .get('/metrics')
    .set('Authorization', `Bearer ${process.env.METRICS_TOKEN}`);
  expect(ok.status).toBe(200);
});
