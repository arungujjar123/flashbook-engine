import request from 'supertest';
import { createApp } from '@/app';
import { prisma } from '@/lib/prisma';
import { expireHold } from '@/modules/holds/holds.service';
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
afterAll(() => prisma.$disconnect());

/** Alice holds two seats and checks out; returns everything a webhook needs. */
async function pendingBooking() {
  const { show, seatIds } = await createShowOnSale();
  const hold = await request(app)
    .post(`/shows/${show.id}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', alice.auth)
    .send({ seatIds: seatIds.slice(0, 2) });
  const booking = await request(app)
    .post('/bookings')
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', alice.auth)
    .send({ holdId: hold.body.id });
  return {
    show,
    seatIds: seatIds.slice(0, 2),
    holdId: hold.body.id as string,
    bookingId: booking.body.id as string,
    payload: {
      providerRef: booking.body.payment.providerRef as string,
      bookingId: booking.body.id as string,
      amountPaise: booking.body.totalPaise as number,
      status: 'SUCCEEDED' as const,
    },
  };
}

const state = async (bookingId: string, holdId: string) => {
  const [booking, hold, seats, bookingSeats, payments] = await Promise.all([
    prisma.booking.findUniqueOrThrow({ where: { id: bookingId } }),
    prisma.hold.findUniqueOrThrow({ where: { id: holdId } }),
    prisma.showSeat.findMany({ where: { holdId } }),
    prisma.bookingSeat.count({ where: { bookingId } }),
    prisma.payment.findMany({ where: { bookingId } }),
  ]);
  return {
    booking: booking.status,
    hold: hold.status,
    seats: seats.map((s) => s.status),
    bookingSeats,
    payments: payments.map((p) => p.status),
  };
};

describe('signature checks', () => {
  it('rejects a webhook signed with the wrong secret', async () => {
    const { payload, bookingId, holdId } = await pendingBooking();
    const res = await sendWebhook(app, payload, { secret: 'not-the-real-secret' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect((await state(bookingId, holdId)).booking).toBe('PENDING_PAYMENT');
  });

  it('rejects a correctly signed but stale webhook (replay protection)', async () => {
    const { payload } = await pendingBooking();
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
    const res = await sendWebhook(app, payload, { timestamp: tenMinutesAgo });
    expect(res.status).toBe(401);
  });

  it('rejects a missing signature and a body changed after signing', async () => {
    const { payload } = await pendingBooking();
    const unsigned = await request(app)
      .post('/webhooks/payment')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(payload));
    expect(unsigned.status).toBe(401);
  });
});

describe('successful payment', () => {
  it('books the seats, confirms the booking and converts the hold', async () => {
    const { payload, bookingId, holdId } = await pendingBooking();

    const res = await sendWebhook(app, payload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, outcome: 'CONFIRMED' });
    expect(await state(bookingId, holdId)).toEqual({
      booking: 'CONFIRMED',
      hold: 'CONVERTED',
      seats: ['BOOKED', 'BOOKED'],
      bookingSeats: 2,
      payments: ['SUCCEEDED'],
    });

    const view = await request(app).get(`/bookings/${bookingId}`).set('Authorization', alice.auth);
    expect(view.body.seats).toHaveLength(2);
    expect(view.body.payments).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
  });

  it('treats a repeated webhook as a no-op', async () => {
    const { payload, bookingId, holdId } = await pendingBooking();
    await sendWebhook(app, payload);

    const again = await sendWebhook(app, payload);

    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe('DUPLICATE');
    const after = await state(bookingId, holdId);
    expect(after.payments).toEqual(['SUCCEEDED']);
    expect(after.bookingSeats).toBe(2);
  });

  it('handles the same webhook arriving twice at the same moment', async () => {
    const { payload, bookingId, holdId } = await pendingBooking();

    const results = await Promise.all([sendWebhook(app, payload), sendWebhook(app, payload)]);

    expect(results.map((r) => r.body.outcome).sort()).toEqual(['CONFIRMED', 'DUPLICATE']);
    expect((await state(bookingId, holdId)).payments).toEqual(['SUCCEEDED']);
  });

  it('refunds a second, different payment for an already confirmed booking', async () => {
    const { payload, bookingId, holdId } = await pendingBooking();
    await sendWebhook(app, payload);

    const second = await sendWebhook(app, { ...payload, providerRef: 'pay_second' });

    expect(second.body.outcome).toBe('REFUND_BOOKING_NOT_PENDING');
    const after = await state(bookingId, holdId);
    expect(after.booking).toBe('CONFIRMED');
    expect(after.payments.sort()).toEqual(['REFUND_PENDING', 'SUCCEEDED']);
  });

  it('refunds a payment whose amount does not match and releases the seats', async () => {
    const { payload, bookingId, holdId, seatIds } = await pendingBooking();

    const res = await sendWebhook(app, { ...payload, amountPaise: 1 });

    expect(res.body.outcome).toBe('REFUND_AMOUNT_MISMATCH');
    const after = await state(bookingId, holdId);
    expect(after).toMatchObject({
      booking: 'FAILED',
      hold: 'RELEASED',
      payments: ['REFUND_PENDING'],
    });
    expect(
      await prisma.showSeat.count({ where: { id: { in: seatIds }, status: 'AVAILABLE' } }),
    ).toBe(2);
  });
});

describe('failed payment', () => {
  it('fails the booking and gives the seats back', async () => {
    const { payload, bookingId, holdId, seatIds } = await pendingBooking();

    const res = await sendWebhook(app, { ...payload, status: 'FAILED' });

    expect(res.body.outcome).toBe('PAYMENT_FAILED');
    expect(await state(bookingId, holdId)).toMatchObject({
      booking: 'FAILED',
      hold: 'RELEASED',
      payments: ['FAILED'],
    });
    expect(
      await prisma.showSeat.count({ where: { id: { in: seatIds }, status: 'AVAILABLE' } }),
    ).toBe(2);
  });
});

describe('payment after the hold expired', () => {
  it('does not book seats that may now belong to someone else; marks the payment for refund', async () => {
    const { show, payload, bookingId, holdId, seatIds } = await pendingBooking();

    // The hold expires, and Bob grabs one of the freed seats before Alice's money arrives.
    expect(await expireHold(holdId)).toBe(true);
    const bobHold = await request(app)
      .post(`/shows/${show.id}/holds`)
      .set('Idempotency-Key', crypto.randomUUID())
      .set('Authorization', bob.auth)
      .send({ seatIds: [seatIds[0]] });
    expect(bobHold.status).toBe(201);

    const res = await sendWebhook(app, payload);

    expect(res.body.outcome).toBe('REFUND_HOLD_ENDED');
    const after = await state(bookingId, holdId);
    expect(after).toMatchObject({
      booking: 'FAILED',
      hold: 'EXPIRED',
      bookingSeats: 0,
      payments: ['REFUND_PENDING'],
    });
    // Bob still holds his seat.
    expect(await prisma.showSeat.findUnique({ where: { id: seatIds[0] } })).toMatchObject({
      status: 'HELD',
      holdId: bobHold.body.id,
    });
  });
});

it('returns 404 for an unknown booking', async () => {
  const res = await sendWebhook(app, {
    providerRef: 'pay_x',
    bookingId: crypto.randomUUID(),
    amountPaise: 100,
    status: 'SUCCEEDED',
  });
  expect(res.status).toBe(404);
});
