import request from 'supertest';
import { createApp } from '@/app';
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
afterAll(() => prisma.$disconnect());

async function holdSeats(user: TestUser, count = 2) {
  const { show, seatIds } = await createShowOnSale();
  const res = await request(app)
    .post(`/shows/${show.id}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', user.auth)
    .send({ seatIds: seatIds.slice(0, count) });
  expect(res.status).toBe(201);
  return res.body as { id: string; totalPaise: number; expiresAt: string };
}

const checkout = (user: TestUser, holdId: string) =>
  request(app)
    .post('/bookings')
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', user.auth)
    .send({ holdId });

describe('POST /bookings', () => {
  it('creates a PENDING_PAYMENT booking for the hold total and returns a payment reference', async () => {
    const hold = await holdSeats(alice);

    const res = await checkout(alice, hold.id);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'PENDING_PAYMENT',
      holdId: hold.id,
      totalPaise: hold.totalPaise,
      expiresAt: hold.expiresAt,
      payment: { providerRef: expect.stringMatching(/^pay_/) },
    });
    // Seats stay HELD until the payment is confirmed.
    expect(await prisma.showSeat.count({ where: { holdId: hold.id, status: 'HELD' } })).toBe(2);
  });

  it("returns 404 for someone else's hold", async () => {
    const hold = await holdSeats(alice);
    expect((await checkout(bob, hold.id)).status).toBe(404);
  });

  it('rejects a second checkout for the same hold', async () => {
    const hold = await holdSeats(alice);
    const first = await checkout(alice, hold.id);

    const second = await checkout(alice, hold.id);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({
      code: 'BOOKING_EXISTS',
      details: { bookingId: first.body.id },
    });
  });

  it('rejects an expired hold, even before the expiry job has run', async () => {
    const hold = await holdSeats(alice);
    await prisma.hold.update({
      where: { id: hold.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await checkout(alice, hold.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HOLD_EXPIRED');
  });

  it('rejects a released hold', async () => {
    const hold = await holdSeats(alice);
    await request(app).delete(`/holds/${hold.id}`).set('Authorization', alice.auth);

    const res = await checkout(alice, hold.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HOLD_NOT_ACTIVE');
  });
});

describe('GET /bookings/:id', () => {
  it('returns the booking to its owner only', async () => {
    const hold = await holdSeats(alice);
    const booking = await checkout(alice, hold.id);

    const own = await request(app)
      .get(`/bookings/${booking.body.id}`)
      .set('Authorization', alice.auth);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({
      id: booking.body.id,
      status: 'PENDING_PAYMENT',
      payments: [],
    });

    const other = await request(app)
      .get(`/bookings/${booking.body.id}`)
      .set('Authorization', bob.auth);
    expect(other.status).toBe(404);
  });
});

describe('GET /bookings', () => {
  it("lists only the caller's bookings, newest first, with show and seats", async () => {
    const first = await holdSeats(alice, 1);
    const second = await holdSeats(alice, 2);
    const other = await holdSeats(bob, 1);
    const a1 = (await checkout(alice, first.id)).body as { id: string };
    const a2 = (await checkout(alice, second.id)).body as { id: string };
    await checkout(bob, other.id);

    const res = await request(app).get('/bookings').set('Authorization', alice.auth);

    expect(res.status).toBe(200);
    expect(res.body.page).toEqual({ limit: 20, offset: 0, total: 2 });
    expect(res.body.data.map((b: { id: string }) => b.id)).toEqual([a2.id, a1.id]);
    expect(res.body.data[0]).toMatchObject({
      status: 'PENDING_PAYMENT',
      totalPaise: second.totalPaise,
      show: {
        id: expect.any(String),
        title: expect.any(String),
        venue: { name: expect.any(String) },
      },
    });
    expect(res.body.data[0].seats).toHaveLength(2);
  });

  it('pages with limit and offset', async () => {
    for (const count of [1, 1, 1]) await checkout(alice, (await holdSeats(alice, count)).id);
    const res = await request(app)
      .get('/bookings?limit=2&offset=2')
      .set('Authorization', alice.auth);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.page.total).toBe(3);
  });

  it('requires a token', async () => {
    expect((await request(app).get('/bookings')).status).toBe(401);
  });
});
