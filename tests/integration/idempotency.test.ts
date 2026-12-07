import request from 'supertest';
import { createApp } from '@/app';
import { purgeIdempotencyKeys } from '@/jobs/purge-idempotency-keys';
import { prisma } from '@/lib/prisma';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';

const app = createApp();

type TestUser = Awaited<ReturnType<typeof createUser>>;
let alice: TestUser;
let bob: TestUser;

beforeEach(async () => {
  await resetDatabase();
  [alice, bob] = await Promise.all([createUser(), createUser()]);
});

const hold = (user: TestUser, showId: string, seatIds: string[], key?: string) => {
  const req = request(app).post(`/shows/${showId}/holds`).set('Authorization', user.auth);
  if (key !== undefined) req.set('Idempotency-Key', key);
  return req.send({ seatIds });
};

describe('Idempotency-Key header', () => {
  it('is required on holds and checkouts, and must look like a key', async () => {
    const { show, seatIds } = await createShowOnSale();

    const missing = await hold(alice, show.id, [seatIds[0]!]);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const bad = await hold(alice, show.id, [seatIds[0]!], 'no spaces allowed');
    expect(bad.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');

    const checkout = await request(app)
      .post('/bookings')
      .set('Authorization', alice.auth)
      .send({ holdId: crypto.randomUUID() });
    expect(checkout.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('retries', () => {
  it('replays the original reply instead of creating a second hold', async () => {
    const { show, seatIds } = await createShowOnSale();
    const key = crypto.randomUUID();

    const first = await hold(alice, show.id, [seatIds[0]!, seatIds[1]!], key);
    const retry = await hold(alice, show.id, [seatIds[0]!, seatIds[1]!], key);

    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await prisma.hold.count()).toBe(1);
  });

  it('replays a checkout instead of failing with BOOKING_EXISTS', async () => {
    const { show, seatIds } = await createShowOnSale();
    const created = await hold(alice, show.id, [seatIds[0]!], crypto.randomUUID());
    const key = crypto.randomUUID();
    const checkout = () =>
      request(app)
        .post('/bookings')
        .set('Authorization', alice.auth)
        .set('Idempotency-Key', key)
        .send({ holdId: created.body.id });

    const first = await checkout();
    const retry = await checkout();

    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);
    expect(retry.body.payment.providerRef).toBe(first.body.payment.providerRef);
    expect(await prisma.booking.count()).toBe(1);
  });

  it('replays errors too: a retried 409 stays 409, a new key tries again', async () => {
    const { show, seatIds } = await createShowOnSale();
    const aliceHold = await hold(alice, show.id, [seatIds[0]!], crypto.randomUUID());
    const key = crypto.randomUUID();

    expect((await hold(bob, show.id, [seatIds[0]!], key)).status).toBe(409);
    await request(app).delete(`/holds/${aliceHold.body.id}`).set('Authorization', alice.auth);

    expect((await hold(bob, show.id, [seatIds[0]!], key)).status).toBe(409);
    expect((await hold(bob, show.id, [seatIds[0]!], crypto.randomUUID())).status).toBe(201);
  });

  it('rejects the same key with a different body (422)', async () => {
    const { show, seatIds } = await createShowOnSale();
    const key = crypto.randomUUID();
    await hold(alice, show.id, [seatIds[0]!], key);

    const reused = await hold(alice, show.id, [seatIds[1]!], key);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys per user', async () => {
    const { show, seatIds } = await createShowOnSale();
    const key = crypto.randomUUID();

    expect((await hold(alice, show.id, [seatIds[0]!], key)).status).toBe(201);
    expect((await hold(bob, show.id, [seatIds[1]!], key)).status).toBe(201);
  });

  it('runs the handler once when the same request arrives 10 times at once', async () => {
    const { show, seatIds } = await createShowOnSale();
    const key = crypto.randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => hold(alice, show.id, [seatIds[0]!], key)),
    );

    expect(await prisma.hold.count()).toBe(1);
    const created = responses.filter((r) => r.status === 201);
    const inProgress = responses.filter((r) => r.status === 409);
    expect(created.length + inProgress.length).toBe(10);
    expect(new Set(created.map((r) => r.body.id)).size).toBe(1);
    expect(inProgress.every((r) => r.body.error.code === 'REQUEST_IN_PROGRESS')).toBe(true);
  });
});

it('purges stored replies older than the retention period', async () => {
  const { show, seatIds } = await createShowOnSale();
  await hold(alice, show.id, [seatIds[0]!], crypto.randomUUID());
  await hold(alice, show.id, [seatIds[1]!], crypto.randomUUID());
  await prisma.idempotencyKey.updateMany({
    data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
  });
  await hold(alice, show.id, [seatIds[2]!], crypto.randomUUID());

  expect(await purgeIdempotencyKeys(24)).toBe(2);
  expect(await prisma.idempotencyKey.count()).toBe(1);
});
