import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { expireHold } from '@/modules/holds/holds.service';
import { releaseSeats, seatLockKey } from '@/modules/seats/seat-locks';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';
import { sendWebhook } from '../helpers/webhook';

const app = createApp();

type TestUser = Awaited<ReturnType<typeof createUser>>;
let alice: TestUser;
let bob: TestUser;

beforeEach(async () => {
  await resetDatabase();
  [alice, bob] = await Promise.all([createUser(), createUser()]);
});
afterEach(() => jest.restoreAllMocks());

const hold = (user: TestUser, showId: string, seatIds: string[]) =>
  request(app)
    .post(`/shows/${showId}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', user.auth)
    .send({ seatIds });

const lockKeys = (showId: string, seatIds: string[]) =>
  seatIds.map((id) => seatLockKey(showId, id));

describe('Redis seat locks', () => {
  it('writes one key per seat, owned by the hold, expiring with it', async () => {
    const { show, seatIds } = await createShowOnSale();
    const res = await hold(alice, show.id, seatIds.slice(0, 2));

    for (const key of lockKeys(show.id, seatIds.slice(0, 2))) {
      expect(await redis.get(key)).toBe(res.body.id);
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(290);
      expect(ttl).toBeLessThanOrEqual(300);
    }
  });

  it('rejects a seat locked in Redis without asking Postgres', async () => {
    const { show, seatIds } = await createShowOnSale();
    // Postgres says the seat is AVAILABLE; only Redis knows it is taken.
    await redis.set(seatLockKey(show.id, seatIds[0]!), 'someone-else', 'EX', 60);
    const transaction = jest.spyOn(prisma, '$transaction');

    const res = await hold(bob, show.id, [seatIds[0]!, seatIds[1]!]);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'SEAT_UNAVAILABLE',
      details: { unavailableSeatIds: [seatIds[0]] },
    });
    expect(res.headers['x-rejected-by']).toBe('redis');
    expect(transaction).not.toHaveBeenCalled();
    // All or nothing in Redis too: the free seat was not locked.
    expect(await redis.exists(seatLockKey(show.id, seatIds[1]!))).toBe(0);
  });

  it('gives its Redis locks back when Postgres rejects the hold', async () => {
    const { show, seatIds } = await createShowOnSale();
    await hold(alice, show.id, [seatIds[0]!]);
    // Simulate Redis having lost Alice's lock (e.g. it restarted): Bob gets past Redis...
    await redis.del(seatLockKey(show.id, seatIds[0]!));

    const res = await hold(bob, show.id, [seatIds[0]!, seatIds[1]!]);

    // ...but Postgres still says no, and Bob's locks are cleaned up.
    expect(res.status).toBe(409);
    expect(res.headers['x-rejected-by']).toBe('postgres');
    expect(await redis.exists(...lockKeys(show.id, [seatIds[0]!, seatIds[1]!]))).toBe(0);
    expect(await prisma.showSeat.findUnique({ where: { id: seatIds[1] } })).toMatchObject({
      status: 'AVAILABLE',
    });
  });

  it('removes the locks on release, on expiry and once seats are booked', async () => {
    const { show, seatIds } = await createShowOnSale();

    const released = await hold(alice, show.id, [seatIds[0]!]);
    await request(app).delete(`/holds/${released.body.id}`).set('Authorization', alice.auth);
    expect(await redis.exists(seatLockKey(show.id, seatIds[0]!))).toBe(0);

    const expired = await hold(alice, show.id, [seatIds[1]!]);
    await expireHold(expired.body.id);
    expect(await redis.exists(seatLockKey(show.id, seatIds[1]!))).toBe(0);

    const paid = await hold(alice, show.id, [seatIds[2]!]);
    const booking = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', crypto.randomUUID())
      .set('Authorization', alice.auth)
      .send({ holdId: paid.body.id });
    await sendWebhook(app, {
      providerRef: booking.body.payment.providerRef,
      bookingId: booking.body.id,
      amountPaise: booking.body.totalPaise,
      status: 'SUCCEEDED',
    });
    expect(await redis.exists(seatLockKey(show.id, seatIds[2]!))).toBe(0);
    // Postgres alone now keeps the booked seat safe.
    expect((await hold(bob, show.id, [seatIds[2]!])).status).toBe(409);
  });

  it('never deletes a lock that belongs to another hold', async () => {
    const { show, seatIds } = await createShowOnSale();
    const key = seatLockKey(show.id, seatIds[0]!);
    await redis.set(key, 'newer-hold', 'EX', 60);

    await releaseSeats(show.id, 'older-hold', [seatIds[0]!]);

    expect(await redis.get(key)).toBe('newer-hold');
  });

  it('fails open when Redis is down: Postgres alone still prevents double holds', async () => {
    const { show, seatIds } = await createShowOnSale();
    const down = () => Promise.reject(new Error('connect ECONNREFUSED'));
    jest.spyOn(redis, 'evalsha').mockImplementation(down);
    jest.spyOn(redis, 'eval').mockImplementation(down);

    const first = await hold(alice, show.id, [seatIds[0]!]);
    const second = await hold(bob, show.id, [seatIds[0]!]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SEAT_UNAVAILABLE');
  });
});

describe('seat map cache', () => {
  const seatMap = (showId: string) => request(app).get(`/shows/${showId}/seats`);

  it('serves the second read from Redis with the same body', async () => {
    const { show } = await createShowOnSale();

    const first = await seatMap(show.id);
    const second = await seatMap(show.id);

    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body).toEqual(first.body);
  });

  it('stays correct through hold, release and booking without a cache miss', async () => {
    const { show, seatIds } = await createShowOnSale();
    await seatMap(show.id); // warm the cache

    const held = await hold(alice, show.id, [seatIds[0]!, seatIds[1]!]);
    let map = await seatMap(show.id);
    expect(map.headers['x-cache']).toBe('HIT');
    expect(map.body.summary).toEqual({ AVAILABLE: 8, HELD: 2, BOOKED: 0 });

    await request(app).delete(`/holds/${held.body.id}`).set('Authorization', alice.auth);
    map = await seatMap(show.id);
    expect(map.body.summary).toEqual({ AVAILABLE: 10, HELD: 0, BOOKED: 0 });

    const paid = await hold(alice, show.id, [seatIds[3]!]);
    const booking = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', crypto.randomUUID())
      .set('Authorization', alice.auth)
      .send({ holdId: paid.body.id });
    await sendWebhook(app, {
      providerRef: booking.body.payment.providerRef,
      bookingId: booking.body.id,
      amountPaise: booking.body.totalPaise,
      status: 'SUCCEEDED',
    });
    map = await seatMap(show.id);
    expect(map.headers['x-cache']).toBe('HIT');
    expect(map.body.summary).toEqual({ AVAILABLE: 9, HELD: 0, BOOKED: 1 });
    expect(map.body.seats.find((s: { id: string }) => s.id === seatIds[3])).toMatchObject({
      status: 'BOOKED',
    });
  });

  it('falls back to Postgres when Redis is down', async () => {
    const { show } = await createShowOnSale();
    jest.spyOn(redis, 'get').mockRejectedValue(new Error('connect ECONNREFUSED'));

    const map = await seatMap(show.id);

    expect(map.status).toBe(200);
    expect(map.headers['x-cache']).toBe('BYPASS');
    expect(map.body.seats).toHaveLength(10);
  });

  it('shares one build between concurrent requests (no stampede on a cold cache)', async () => {
    const { show } = await createShowOnSale();
    const findMany = jest.spyOn(prisma.showSeat, 'findMany');

    const maps = await Promise.all(Array.from({ length: 20 }, () => seatMap(show.id)));

    expect(maps.every((m) => m.status === 200)).toBe(true);
    expect(new Set(maps.map((m) => m.text)).size).toBe(1);
    // One cold build reads Postgres twice (layout + statuses), not twice per request.
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('still reflects every change for requests made one after another', async () => {
    const { show, seatIds } = await createShowOnSale();
    expect((await seatMap(show.id)).body.summary.HELD).toBe(0);

    await hold(alice, show.id, [seatIds[0]!]);

    expect((await seatMap(show.id)).body.summary.HELD).toBe(1);
  });

  it('answers a matching If-None-Match with 304', async () => {
    const { show } = await createShowOnSale();
    const first = await seatMap(show.id);
    expect(first.headers.etag).toMatch(/^W\/"/);

    const again = await seatMap(show.id).set('If-None-Match', first.headers.etag!);
    expect(again.status).toBe(304);
  });

  it('does not cache unknown shows', async () => {
    const res = await seatMap(crypto.randomUUID());
    expect(res.status).toBe(404);
    expect(await redis.dbsize()).toBe(0);
  });
});
