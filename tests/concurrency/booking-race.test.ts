/**
 * The core promise of the project: under concurrent load a seat is never sold twice and never
 * left stuck. These tests fire many real HTTP requests at once against one server and then
 * check both the responses and the database invariants.
 */
import type { Server } from 'node:http';
import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { expireHold } from '@/modules/holds/holds.service';
import { findInvariantViolations } from '@/modules/invariants/invariants';
import { createShowOnSale, createUsers, resetDatabase } from '../helpers/factories';
import { sendWebhook } from '../helpers/webhook';

jest.setTimeout(60_000);

let server: Server;
const app = createApp();

beforeAll(() => {
  server = app.listen(0);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});
beforeEach(resetDatabase);

const holdRequest = (auth: string, showId: string, seatIds: string[]) =>
  request(server)
    .post(`/shows/${showId}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', auth)
    .send({ seatIds });

async function expectNoViolations() {
  expect(await findInvariantViolations(prisma)).toEqual([]);
}

it('200 users racing for one seat: exactly one wins, 199 get 409', async () => {
  const { show, seatIds } = await createShowOnSale();
  const users = await createUsers(200);
  const seat = seatIds[0]!;

  const responses = await Promise.all(users.map((u) => holdRequest(u.auth, show.id, [seat])));

  const statuses = responses.map((r) => r.status);
  expect(statuses.filter((s) => s === 201)).toHaveLength(1);
  expect(statuses.filter((s) => s === 409)).toHaveLength(199);
  expect(
    responses
      .filter((r) => r.status === 409)
      .every((r) => r.body.error.code === 'SEAT_UNAVAILABLE'),
  ).toBe(true);

  const winner = responses.find((r) => r.status === 201)!;
  expect(await prisma.showSeat.findUnique({ where: { id: seat } })).toMatchObject({
    status: 'HELD',
    holdId: winner.body.id,
  });
  expect(await prisma.hold.count()).toBe(1);
  await expectNoViolations();
});

it('overlapping multi-seat requests: no seat ends up in two holds, and no deadlocks', async () => {
  const { show, seatIds } = await createShowOnSale({ rows: 1, seatsPerRow: 10 });
  const users = await createUsers(150);

  // Each user wants 2-4 random seats out of 10, in random order, so requests overlap heavily
  // and lock rows in conflicting orders, the classic recipe for deadlocks.
  const wanted = users.map(() => {
    const shuffled = [...seatIds].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, 2 + Math.floor(Math.random() * 3));
  });

  const responses = await Promise.all(
    users.map((u, i) => holdRequest(u.auth, show.id, wanted[i]!)),
  );

  // Only clean wins and clean losses: a deadlock or timeout would surface as a 500.
  expect(responses.every((r) => r.status === 201 || r.status === 409)).toBe(true);

  const winners = responses.filter((r) => r.status === 201);
  expect(winners.length).toBeGreaterThan(0);
  const heldSeats = winners.flatMap((r) => r.body.seats.map((s: { id: string }) => s.id));
  expect(new Set(heldSeats).size).toBe(heldSeats.length);

  // Every winner got exactly the seats it asked for (all or nothing).
  responses.forEach((r, i) => {
    if (r.status === 201) {
      expect(r.body.seats.map((s: { id: string }) => s.id).sort()).toEqual([...wanted[i]!].sort());
    }
  });
  expect(await prisma.showSeat.count({ where: { status: 'HELD' } })).toBe(heldSeats.length);
  expect(await prisma.hold.count()).toBe(winners.length);
  await expectNoViolations();
});

it('full flow under contention: one buyer per seat pair, duplicate webhooks, one confirmed booking', async () => {
  const { show, seatIds } = await createShowOnSale();
  const users = await createUsers(50);
  const pair = seatIds.slice(0, 2);

  const holds = await Promise.all(users.map((u) => holdRequest(u.auth, show.id, pair)));
  const winnerIndex = holds.findIndex((r) => r.status === 201);
  expect(holds.filter((r) => r.status === 201)).toHaveLength(1);

  const winner = users[winnerIndex]!;
  const booking = await request(server)
    .post('/bookings')
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', winner.auth)
    .send({ holdId: holds[winnerIndex]!.body.id });
  expect(booking.status).toBe(201);

  const payload = {
    providerRef: booking.body.payment.providerRef,
    bookingId: booking.body.id,
    amountPaise: booking.body.totalPaise,
    status: 'SUCCEEDED' as const,
  };
  // The gateway "retries" the same webhook five times at once.
  const webhooks = await Promise.all(Array.from({ length: 5 }, () => sendWebhook(app, payload)));
  expect(webhooks.map((r) => r.body.outcome).sort()).toEqual([
    'CONFIRMED',
    'DUPLICATE',
    'DUPLICATE',
    'DUPLICATE',
    'DUPLICATE',
  ]);

  // Latecomers now find the seats BOOKED.
  const late = await holdRequest(users[(winnerIndex + 1) % users.length]!.auth, show.id, pair);
  expect(late.status).toBe(409);

  expect(await prisma.bookingSeat.count()).toBe(2);
  expect(await prisma.payment.count()).toBe(1);
  await expectNoViolations();
});

it('payment and expiry racing for the same hold: exactly one of them wins, consistently', async () => {
  const { show, seatIds } = await createShowOnSale({ rows: 2, seatsPerRow: 10 });
  const users = await createUsers(20);

  // 20 independent bookings; for each, the webhook and the expiry job fire at the same moment.
  const outcomes = await Promise.all(
    users.map(async (user, i) => {
      const hold = await holdRequest(user.auth, show.id, [seatIds[i]!]);
      const booking = await request(server)
        .post('/bookings')
        .set('Idempotency-Key', crypto.randomUUID())
        .set('Authorization', user.auth)
        .send({ holdId: hold.body.id });
      const [webhook, expired] = await Promise.all([
        sendWebhook(app, {
          providerRef: booking.body.payment.providerRef,
          bookingId: booking.body.id,
          amountPaise: booking.body.totalPaise,
          status: 'SUCCEEDED',
        }),
        expireHold(hold.body.id),
      ]);
      return { outcome: webhook.body.outcome as string, expired, bookingId: booking.body.id };
    }),
  );

  for (const { outcome, expired, bookingId } of outcomes) {
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    if (outcome === 'CONFIRMED') {
      // Payment won; expiry then found the hold CONVERTED and did nothing.
      expect(expired).toBe(false);
      expect(booking.status).toBe('CONFIRMED');
    } else {
      // Expiry won; the late payment is refunded and no seats are booked.
      expect(outcome).toBe('REFUND_HOLD_ENDED');
      expect(expired).toBe(true);
      expect(booking.status).toBe('FAILED');
    }
  }
  await expectNoViolations();
});
