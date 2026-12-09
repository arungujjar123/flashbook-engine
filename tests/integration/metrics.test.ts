import request from 'supertest';
import { createApp } from '@/app';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';

const app = createApp();
beforeEach(resetDatabase);

const metrics = async () => (await request(app).get('/metrics')).text;

/** The value of one sample line, e.g. value(text, 'holds_created_total'). */
function value(text: string, sample: string): number {
  const line = text.split('\n').find((l) => l.startsWith(`${sample} `));
  return line ? Number(line.slice(sample.length + 1)) : 0;
}

const hold = (auth: string, showId: string, seatIds: string[]) =>
  request(app)
    .post(`/shows/${showId}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', auth)
    .send({ seatIds });

describe('GET /metrics', () => {
  it('serves Prometheus text with default and HTTP metrics', async () => {
    await request(app).get('/health');
    const res = await request(app).get('/metrics');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain('process_cpu_seconds_total');
    expect(res.text).toMatch(
      /http_request_duration_seconds_count\{method="GET",route="\/health",status="200"\}/,
    );
    expect(res.text).toMatch(/queue_jobs\{state="delayed"\}/);
  });

  it('labels requests by route pattern, not raw URL', async () => {
    const { show } = await createShowOnSale();
    await request(app).get(`/shows/${show.id}/seats`);
    await request(app).get('/no/such/route');

    const text = await metrics();
    expect(text).toContain('route="/shows/:id/seats"');
    expect(text).not.toContain(show.id);
    expect(text).toContain('route="unmatched"');
  });

  it('counts holds created and conflicts by the layer that refused them', async () => {
    const [alice, bob] = await Promise.all([createUser(), createUser()]);
    const { show, seatIds } = await createShowOnSale();
    const before = await metrics();

    expect((await hold(alice.auth, show.id, [seatIds[0]!])).status).toBe(201);
    expect((await hold(bob.auth, show.id, [seatIds[0]!])).status).toBe(409);

    const after = await metrics();
    expect(value(after, 'holds_created_total') - value(before, 'holds_created_total')).toBe(1);
    expect(
      value(after, 'hold_conflicts_total{layer="redis"}') -
        value(before, 'hold_conflicts_total{layer="redis"}'),
    ).toBe(1);
  });
});
