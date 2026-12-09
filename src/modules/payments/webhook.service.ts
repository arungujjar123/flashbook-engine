import { randomUUID } from 'node:crypto';
import { bookingsConfirmed, paymentWebhooks } from '@/lib/metrics';
import type { PaymentStatus } from '@/generated/prisma/client';
import { NotFoundError } from '@/lib/errors';
import { cancelHoldExpiry } from '@/jobs/hold-expiry-queue';
import { prisma } from '@/lib/prisma';
import { type Tx, TX_OPTIONS, lockHold } from '@/lib/tx';
import { endHoldLocked } from '@/modules/holds/holds.service';
import { type SeatChange, syncSeatsToRedis } from '@/modules/seats/seat-sync';
import type { WebhookPayload } from './webhook.schemas';

export type WebhookOutcome =
  | 'CONFIRMED'
  | 'DUPLICATE'
  | 'PAYMENT_FAILED'
  | 'REFUND_HOLD_ENDED'
  | 'REFUND_BOOKING_NOT_PENDING'
  | 'REFUND_AMOUNT_MISMATCH';

/**
 * Payment confirmation (docs/ARCHITECTURE.md 5.4). One transaction:
 *   1. lock the hold, then the booking (the same order as checkout, release and expiry,
 *      so these can never deadlock with each other)
 *   2. record the payment; provider_ref is unique, so a repeated webhook stops here
 *   3. if the hold is still ACTIVE: seats -> BOOKED, booking -> CONFIRMED, hold -> CONVERTED
 *      otherwise the money came too late: the seats may belong to someone else, so refund.
 */
export async function processPaymentWebhook(payload: WebhookPayload): Promise<WebhookOutcome> {
  const { outcome, change } = await processInTransaction(payload);
  paymentWebhooks.inc({ outcome });
  if (outcome === 'CONFIRMED') bookingsConfirmed.inc();
  // The hold ended here (paid or released), so its expiry job has nothing left to do.
  await Promise.all([syncSeatsToRedis(change), change && cancelHoldExpiry(change.holdId)]);
  return outcome;
}

type Result = { outcome: WebhookOutcome; change?: SeatChange };

function processInTransaction(payload: WebhookPayload): Promise<Result> {
  return prisma.$transaction(async (tx): Promise<Result> => {
    const found = await tx.booking.findUnique({
      where: { id: payload.bookingId },
      select: { holdId: true },
    });
    if (!found) throw new NotFoundError('Booking not found');

    const hold = await lockHold(tx, found.holdId);
    const booking = await lockBooking(tx, payload.bookingId);
    if (!hold || !booking) throw new NotFoundError('Booking not found');

    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO payments (id, booking_id, provider_ref, status, amount_paise)
      VALUES (${randomUUID()}::uuid, ${booking.id}::uuid, ${payload.providerRef},
              ${payload.status}::"PaymentStatus", ${payload.amountPaise})
      ON CONFLICT (provider_ref) DO NOTHING
      RETURNING id`;
    const paymentId = inserted[0]?.id;
    if (!paymentId) return { outcome: 'DUPLICATE' };

    const setPaymentStatus = (status: PaymentStatus) =>
      tx.payment.update({ where: { id: paymentId }, data: { status } });

    // A booking that is no longer waiting must not change; any money that arrives for it goes
    // back. EXPIRED means its hold ran out before the money came: the "late payment" case.
    if (booking.status !== 'PENDING_PAYMENT') {
      if (payload.status === 'FAILED') return { outcome: 'PAYMENT_FAILED' };
      await setPaymentStatus('REFUND_PENDING');
      if (booking.status === 'EXPIRED') {
        await failBooking(tx, booking.id);
        return { outcome: 'REFUND_HOLD_ENDED' };
      }
      return { outcome: 'REFUND_BOOKING_NOT_PENDING' };
    }

    if (payload.status === 'FAILED') {
      await failBooking(tx, booking.id);
      const change =
        hold.status === 'ACTIVE' ? await endHoldLocked(tx, hold, 'RELEASED') : undefined;
      return { outcome: 'PAYMENT_FAILED', change };
    }

    if (payload.amountPaise !== booking.totalPaise) {
      await setPaymentStatus('REFUND_PENDING');
      await failBooking(tx, booking.id);
      const change =
        hold.status === 'ACTIVE' ? await endHoldLocked(tx, hold, 'RELEASED') : undefined;
      return { outcome: 'REFUND_AMOUNT_MISMATCH', change };
    }

    // Payment arrived after the hold expired or was released.
    if (hold.status !== 'ACTIVE') {
      await setPaymentStatus('REFUND_PENDING');
      await failBooking(tx, booking.id);
      return { outcome: 'REFUND_HOLD_ENDED' };
    }

    // The hold is ACTIVE and locked by us, so its seats are still HELD by it: book them.
    // This is safe even slightly after expires_at: nobody else can own these seats until the
    // expiry job, which needs the same lock, flips them back.
    const booked = await tx.$queryRaw<{ id: string }[]>`
      UPDATE show_seats SET status = 'BOOKED', version = version + 1
      WHERE hold_id = ${hold.id}::uuid AND status = 'HELD'
      RETURNING id`;
    await tx.bookingSeat.createMany({
      data: booked.map((seat) => ({ bookingId: booking.id, showSeatId: seat.id })),
    });
    await tx.booking.update({ where: { id: booking.id }, data: { status: 'CONFIRMED' } });
    await tx.hold.update({ where: { id: hold.id }, data: { status: 'CONVERTED' } });
    return {
      outcome: 'CONFIRMED',
      change: {
        showId: hold.showId,
        holdId: hold.id,
        seatIds: booked.map((seat) => seat.id),
        status: 'BOOKED',
      },
    };
  }, TX_OPTIONS);
}

async function lockBooking(tx: Tx, bookingId: string) {
  const rows = await tx.$queryRaw<{ id: string; status: string; total_paise: number }[]>`
    SELECT id, status, total_paise FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
  const row = rows[0];
  return row && { id: row.id, status: row.status, totalPaise: row.total_paise };
}

function failBooking(tx: Tx, bookingId: string) {
  return tx.booking.update({ where: { id: bookingId }, data: { status: 'FAILED' } });
}
