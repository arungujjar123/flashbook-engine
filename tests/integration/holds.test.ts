import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { expireHold } from '@/modules/holds/holds.service';
import { createShowOnSale, createUser, hoursFromNow, resetDatabase } from '../helpers/factories';

const app = createApp();

type TestUser = Awaited<ReturnType<typeof createUser>>;
let alice: TestUser;
let bob: TestUser;

beforeEach(async () => {
  await resetDatabase();
  [alice, bob] = await Promise.all([createUser(), createUser()]);
});
afterAll(() => prisma.$disconnect());

const hold = (user: TestUser, showId: string, seatIds: string[]) =>
  request(app)
    .post(`/shows/${showId}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', user.auth)
    .send({ seatIds });

const seatStatuses = async (ids: string[]) =>
  (await prisma.showSeat.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })).map(
    (s) => ({ status: s.status, holdId: s.holdId }),
  );

describe('POST /shows/:id/holds', () => {
  it('holds the seats for the configured time and returns their total', async () => {
    const { show, seatIds } = await createShowOnSale();
    const before = Date.now();

    const res = await hold(alice, show.id, [seatIds[0]!, seatIds[5]!]);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ userId: alice.id, showId: show.id, status: 'ACTIVE' });
    expect(res.body.totalPaise).toBe(50_000 + 15_000);
    expect(
      res.body.seats.map((s: { row: string; number: number }) => `${s.row}${s.number}`),
    ).toEqual(['A1', 'B1']);
    const ttlMs = new Date(res.body.expiresAt).getTime() - before;
    expect(ttlMs).toBeGreaterThan(299_000);
    expect(ttlMs).toBeLessThan(301_000);

    for (const seat of await seatStatuses([seatIds[0]!, seatIds[5]!])) {
      expect(seat).toEqual({ status: 'HELD', holdId: res.body.id });
    }
  });

  it('shows held seats on the seat map', async () => {
    const { show, seatIds } = await createShowOnSale();
    await hold(alice, show.id, [seatIds[0]!]);

    const map = await request(app).get(`/shows/${show.id}/seats`);
    expect(map.body.summary).toEqual({ AVAILABLE: 9, HELD: 1, BOOKED: 0 });
  });

  it('rejects a seat that is already held with 409 SEAT_UNAVAILABLE', async () => {
    const { show, seatIds } = await createShowOnSale();
    await hold(alice, show.id, [seatIds[0]!]);

    const res = await hold(bob, show.id, [seatIds[0]!]);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'SEAT_UNAVAILABLE',
      details: { unavailableSeatIds: [seatIds[0]] },
    });
  });

  it('is all or nothing: one taken seat means no seats are held', async () => {
    const { show, seatIds } = await createShowOnSale();
    await hold(alice, show.id, [seatIds[1]!]);

    const res = await hold(bob, show.id, [seatIds[0]!, seatIds[1]!, seatIds[2]!]);
    expect(res.status).toBe(409);

    const [free1, free2] = await seatStatuses([seatIds[0]!, seatIds[2]!]);
    expect(free1).toEqual({ status: 'AVAILABLE', holdId: null });
    expect(free2).toEqual({ status: 'AVAILABLE', holdId: null });
    expect(await prisma.hold.count({ where: { userId: bob.id } })).toBe(0);
  });

  it('rejects seats from another show with 400 UNKNOWN_SEATS', async () => {
    const first = await createShowOnSale();
    const second = await createShowOnSale();

    const res = await hold(alice, first.show.id, [second.seatIds[0]!]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_SEATS');
  });

  it('validates the body: duplicates, empty and too many seats', async () => {
    const { show, seatIds } = await createShowOnSale({ rows: 2, seatsPerRow: 10 });
    for (const ids of [[seatIds[0]!, seatIds[0]!], [], seatIds.slice(0, 11)]) {
      const res = await hold(alice, show.id, ids);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('refuses holds before the sale opens', async () => {
    const { show, seatIds } = await createShowOnSale({ saleStartsAt: hoursFromNow(1) });
    const res = await hold(alice, show.id, [seatIds[0]!]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SALE_NOT_STARTED');
  });

  it('requires authentication and an existing show', async () => {
    const { seatIds } = await createShowOnSale();
    expect(
      (
        await request(app)
          .post(`/shows/${crypto.randomUUID()}/holds`)
          .set('Idempotency-Key', crypto.randomUUID())
      ).status,
    ).toBe(401);
    expect((await hold(alice, crypto.randomUUID(), [seatIds[0]!])).status).toBe(404);
  });
});

describe('GET /holds/:id', () => {
  it('returns the hold to its owner only', async () => {
    const { show, seatIds } = await createShowOnSale();
    const created = await hold(alice, show.id, [seatIds[0]!]);

    const own = await request(app)
      .get(`/holds/${created.body.id}`)
      .set('Authorization', alice.auth);
    expect(own.status).toBe(200);
    expect(own.body.seats).toHaveLength(1);

    const other = await request(app)
      .get(`/holds/${created.body.id}`)
      .set('Authorization', bob.auth);
    expect(other.status).toBe(404);
  });
});

describe('DELETE /holds/:id', () => {
  it('releases the seats so someone else can hold them', async () => {
    const { show, seatIds } = await createShowOnSale();
    const created = await hold(alice, show.id, [seatIds[0]!, seatIds[1]!]);

    const res = await request(app)
      .delete(`/holds/${created.body.id}`)
      .set('Authorization', alice.auth);
    expect(res.status).toBe(204);

    expect(await prisma.hold.findUnique({ where: { id: created.body.id } })).toMatchObject({
      status: 'RELEASED',
    });
    expect(await seatStatuses([seatIds[0]!, seatIds[1]!])).toEqual([
      { status: 'AVAILABLE', holdId: null },
      { status: 'AVAILABLE', holdId: null },
    ]);
    expect((await hold(bob, show.id, [seatIds[0]!])).status).toBe(201);
  });

  it("returns 404 for someone else's hold and 409 when it is no longer active", async () => {
    const { show, seatIds } = await createShowOnSale();
    const created = await hold(alice, show.id, [seatIds[0]!]);
    const path = `/holds/${created.body.id}`;

    expect((await request(app).delete(path).set('Authorization', bob.auth)).status).toBe(404);
    expect((await request(app).delete(path).set('Authorization', alice.auth)).status).toBe(204);

    const again = await request(app).delete(path).set('Authorization', alice.auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('HOLD_NOT_ACTIVE');
  });
});

describe('expireHold', () => {
  it('frees the seats once, and is a no-op when run again', async () => {
    const { show, seatIds } = await createShowOnSale();
    const created = await hold(alice, show.id, [seatIds[0]!]);

    expect(await expireHold(created.body.id)).toBe(true);
    expect(await expireHold(created.body.id)).toBe(false);

    expect(await prisma.hold.findUnique({ where: { id: created.body.id } })).toMatchObject({
      status: 'EXPIRED',
    });
    expect(await seatStatuses([seatIds[0]!])).toEqual([{ status: 'AVAILABLE', holdId: null }]);
  });
});
