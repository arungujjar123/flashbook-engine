import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { seatLockKey } from '@/modules/seats/seat-locks';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';

const app = createApp();

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

describe('POST /admin/shows/:id/reset', () => {
  it('frees every seat of the show in Postgres, the seat locks and the cached seat map', async () => {
    const [admin, user] = await Promise.all([createUser('ADMIN'), createUser()]);
    const { show, seatIds } = await createShowOnSale();
    await request(app).get(`/shows/${show.id}/seats`); // warm the cache

    const hold = await request(app)
      .post(`/shows/${show.id}/holds`)
      .set('Authorization', user.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ seatIds: seatIds.slice(0, 3) });
    expect(hold.status).toBe(201);
    const booking = await request(app)
      .post('/bookings')
      .set('Authorization', user.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ holdId: hold.body.id });
    expect(booking.status).toBe(201);

    const res = await request(app)
      .post(`/admin/shows/${show.id}/reset`)
      .set('Authorization', admin.auth);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ showId: show.id, seatsFreed: 3, holdsDeleted: 1 });
    expect(await prisma.booking.count({ where: { showId: show.id } })).toBe(0);
    expect(
      await prisma.showSeat.count({ where: { showId: show.id, status: { not: 'AVAILABLE' } } }),
    ).toBe(0);
    expect(await redis.exists(seatLockKey(show.id, seatIds[0]!))).toBe(0);

    const map = await request(app).get(`/shows/${show.id}/seats`);
    expect(map.body.summary).toEqual({ AVAILABLE: seatIds.length, HELD: 0, BOOKED: 0 });

    // The freed seats can be held again at once.
    const again = await request(app)
      .post(`/shows/${show.id}/holds`)
      .set('Authorization', user.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ seatIds: seatIds.slice(0, 3) });
    expect(again.status).toBe(201);
  });

  it('is for admins only', async () => {
    const user = await createUser();
    const { show } = await createShowOnSale();
    const res = await request(app)
      .post(`/admin/shows/${show.id}/reset`)
      .set('Authorization', user.auth);
    expect(res.status).toBe(403);
  });

  it('returns 404 for an unknown show', async () => {
    const admin = await createUser('ADMIN');
    const res = await request(app)
      .post(`/admin/shows/${crypto.randomUUID()}/reset`)
      .set('Authorization', admin.auth);
    expect(res.status).toBe(404);
  });
});
