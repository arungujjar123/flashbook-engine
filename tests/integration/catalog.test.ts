import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { createUser, hoursFromNow, resetDatabase } from '../helpers/factories';

const app = createApp();

let admin: Awaited<ReturnType<typeof createUser>>;
let user: Awaited<ReturnType<typeof createUser>>;

beforeEach(async () => {
  await resetDatabase();
  admin = await createUser('ADMIN');
  user = await createUser('USER');
});
afterAll(() => prisma.$disconnect());

const venueBody = {
  name: 'Test Hall',
  city: 'Pune',
  rows: [
    { label: 'A', seatCount: 3, tier: 'PREMIUM' },
    { label: 'B', seatCount: 4, tier: 'SILVER' },
  ],
};
const prices = { PREMIUM: 50_000, SILVER: 15_000 };

async function setupCatalog() {
  const venue = await request(app)
    .post('/admin/venues')
    .set('Authorization', admin.auth)
    .send(venueBody);
  const event = await request(app)
    .post('/admin/events')
    .set('Authorization', admin.auth)
    .send({ title: 'Test Concert', durationMin: 120 });
  const show = await request(app)
    .post('/admin/shows')
    .set('Authorization', admin.auth)
    .send({
      eventId: event.body.id,
      venueId: venue.body.id,
      startsAt: hoursFromNow(48).toISOString(),
      pricesPaise: prices,
    });
  return { venue: venue.body, event: event.body, show: show.body };
}

describe('admin catalogue APIs', () => {
  it('creates a venue with its seat layout', async () => {
    const res = await request(app)
      .post('/admin/venues')
      .set('Authorization', admin.auth)
      .send(venueBody);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalSeats: 7, seatsByTier: { PREMIUM: 3, SILVER: 4 } });
    expect(await prisma.seat.count({ where: { venueId: res.body.id } })).toBe(7);
  });

  it('creating a show generates one AVAILABLE show seat per venue seat, priced by tier', async () => {
    const { show } = await setupCatalog();
    expect(show.totalSeats).toBe(7);

    const showSeats = await prisma.showSeat.findMany({
      where: { showId: show.id },
      include: { seat: true },
    });
    expect(showSeats).toHaveLength(7);
    expect(showSeats.every((s) => s.status === 'AVAILABLE' && s.holdId === null)).toBe(true);
    for (const s of showSeats)
      expect(s.pricePaise).toBe(prices[s.seat.tier as keyof typeof prices]);
  });

  it('requires a price for every tier the venue has', async () => {
    const { venue, event } = await setupCatalog();
    const res = await request(app)
      .post('/admin/shows')
      .set('Authorization', admin.auth)
      .send({
        eventId: event.id,
        venueId: venue.id,
        startsAt: hoursFromNow(72).toISOString(),
        pricesPaise: { PREMIUM: 100 },
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'MISSING_TIER_PRICE',
      details: { missingTiers: ['SILVER'] },
    });
  });

  it('rejects shows in the past and sale dates after the show starts', async () => {
    const { venue, event } = await setupCatalog();
    const base = { eventId: event.id, venueId: venue.id, pricesPaise: prices };

    const past = await request(app)
      .post('/admin/shows')
      .set('Authorization', admin.auth)
      .send({ ...base, startsAt: hoursFromNow(-1).toISOString() });
    expect(past.status).toBe(400);

    const lateSale = await request(app)
      .post('/admin/shows')
      .set('Authorization', admin.auth)
      .send({
        ...base,
        startsAt: hoursFromNow(10).toISOString(),
        saleStartsAt: hoursFromNow(11).toISOString(),
      });
    expect(lateSale.status).toBe(400);
  });

  it('returns 404 for an unknown event or venue', async () => {
    const res = await request(app)
      .post('/admin/shows')
      .set('Authorization', admin.auth)
      .send({
        eventId: crypto.randomUUID(),
        venueId: crypto.randomUUID(),
        startsAt: hoursFromNow(10).toISOString(),
        pricesPaise: prices,
      });
    expect(res.status).toBe(404);
  });

  it('rejects duplicate row labels', async () => {
    const res = await request(app)
      .post('/admin/venues')
      .set('Authorization', admin.auth)
      .send({ ...venueBody, rows: [venueBody.rows[0], venueBody.rows[0]] });
    expect(res.status).toBe(400);
  });

  it('is admin-only: 401 without a token, 403 for a normal user', async () => {
    const anonymous = await request(app).post('/admin/events').send({ title: 'x', durationMin: 1 });
    expect(anonymous.status).toBe(401);

    const normalUser = await request(app)
      .post('/admin/events')
      .set('Authorization', user.auth)
      .send({ title: 'x', durationMin: 1 });
    expect(normalUser.status).toBe(403);
  });
});

describe('public catalogue APIs', () => {
  it('lists events with pagination', async () => {
    await setupCatalog();
    const res = await request(app).get('/events?limit=10');
    expect(res.status).toBe(200);
    expect(res.body.page).toEqual({ limit: 10, offset: 0, total: 1 });
    expect(res.body.data[0].title).toBe('Test Concert');
  });

  it('lists upcoming shows of an event with available seat counts', async () => {
    const { event, show } = await setupCatalog();
    const res = await request(app).get(`/events/${event.id}/shows`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      expect.objectContaining({ id: show.id, availableSeats: 7, venue: expect.any(Object) }),
    ]);
  });

  it('returns the seat map sorted by row and seat number', async () => {
    const { show } = await setupCatalog();
    const res = await request(app).get(`/shows/${show.id}/seats`);

    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ AVAILABLE: 7, HELD: 0, BOOKED: 0 });
    expect(
      res.body.seats.map((s: { row: string; number: number }) => `${s.row}${s.number}`),
    ).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'B4']);
    expect(res.body.seats[0]).toEqual({
      id: expect.any(String),
      row: 'A',
      number: 1,
      tier: 'PREMIUM',
      pricePaise: 50_000,
      status: 'AVAILABLE',
    });
  });

  it('returns 404 for an unknown show and 400 for a malformed id', async () => {
    expect((await request(app).get(`/shows/${crypto.randomUUID()}/seats`)).status).toBe(404);
    expect((await request(app).get('/shows/abc/seats')).status).toBe(400);
  });
});
