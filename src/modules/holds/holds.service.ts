import { randomUUID } from 'node:crypto';
import { config } from '@/config';
import type { AppError } from '@/lib/errors';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { type Tx, TX_OPTIONS, lockHold } from '@/lib/tx';

/**
 * Holds seats for one user. Correctness comes only from Postgres here (docs/ARCHITECTURE.md 5.2):
 * a conditional UPDATE flips seats AVAILABLE -> HELD, and the affected row count tells us whether
 * we got every seat. Phase 3 puts a Redis Lua check in front of this to reject losers early.
 */
export async function createHold(userId: string, showId: string, seatIds: string[]) {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: { status: true, startsAt: true, saleStartsAt: true },
  });
  if (!show) throw new NotFoundError('Show not found');
  const now = new Date();
  if (show.status !== 'SCHEDULED') throw new ConflictError('SHOW_NOT_ON_SALE', 'Show is cancelled');
  if (show.saleStartsAt > now) {
    throw new ConflictError('SALE_NOT_STARTED', 'Tickets for this show are not on sale yet');
  }
  if (show.startsAt <= now)
    throw new ConflictError('SHOW_STARTED', 'This show has already started');

  const holdId = randomUUID();
  const expiresAt = new Date(now.getTime() + config.HOLD_TTL_SECONDS * 1000);

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.hold.create({ data: { id: holdId, userId, showId, expiresAt } });

      // Lock the requested rows in a fixed order (ORDER BY id) so two overlapping multi-seat
      // requests can never deadlock, then flip only the ones that are still AVAILABLE.
      // Under READ COMMITTED, a request that waited for a lock re-checks `status` on the
      // latest row version, so a seat taken in the meantime is simply not updated.
      const updated = await tx.$executeRaw`
        UPDATE show_seats AS s
        SET status = 'HELD', hold_id = ${holdId}::uuid, version = s.version + 1
        FROM (
          SELECT id FROM show_seats
          WHERE show_id = ${showId}::uuid AND id = ANY(${seatIds}::uuid[]) AND status = 'AVAILABLE'
          ORDER BY id
          FOR UPDATE
        ) AS target
        WHERE s.id = target.id`;

      // All or nothing: if we did not get every seat, roll back the whole transaction.
      if (updated !== seatIds.length) throw new SeatsUnavailable();

      return getHoldDetails(tx, holdId);
    }, TX_OPTIONS);
  } catch (err) {
    if (err instanceof SeatsUnavailable) throw await explainUnavailable(showId, seatIds);
    throw err;
  }
}

class SeatsUnavailable extends Error {}

/** Runs only for losing requests: works out whether the seats are taken or do not exist. */
async function explainUnavailable(showId: string, seatIds: string[]): Promise<AppError> {
  const seats = await prisma.showSeat.findMany({
    where: { showId, id: { in: seatIds } },
    select: { id: true, status: true },
  });
  const found = new Set(seats.map((seat) => seat.id));
  const unknown = seatIds.filter((id) => !found.has(id));
  if (unknown.length > 0) {
    return new BadRequestError('UNKNOWN_SEATS', 'Some seats do not belong to this show', {
      unknownSeatIds: unknown,
    });
  }
  return new ConflictError('SEAT_UNAVAILABLE', 'One or more seats are no longer available', {
    unavailableSeatIds: seats.filter((seat) => seat.status !== 'AVAILABLE').map((s) => s.id),
  });
}

export async function getHoldDetails(tx: Tx, holdId: string) {
  const hold = await tx.hold.findUnique({
    where: { id: holdId },
    select: {
      id: true,
      userId: true,
      showId: true,
      status: true,
      expiresAt: true,
      createdAt: true,
      showSeats: {
        select: {
          id: true,
          pricePaise: true,
          status: true,
          seat: { select: { rowLabel: true, seatNumber: true, tier: true } },
        },
        orderBy: [{ seat: { rowLabel: 'asc' } }, { seat: { seatNumber: 'asc' } }],
      },
    },
  });
  if (!hold) throw new NotFoundError('Hold not found');

  const { showSeats, ...rest } = hold;
  return {
    ...rest,
    seats: showSeats.map((s) => ({
      id: s.id,
      row: s.seat.rowLabel,
      number: s.seat.seatNumber,
      tier: s.seat.tier,
      pricePaise: s.pricePaise,
      status: s.status,
    })),
    totalPaise: showSeats.reduce((sum, s) => sum + s.pricePaise, 0),
  };
}

export async function getHoldForUser(userId: string, holdId: string) {
  const hold = await getHoldDetails(prisma, holdId);
  // Someone else's hold looks exactly like a missing one, so ids cannot be probed.
  if (hold.userId !== userId) throw new NotFoundError('Hold not found');
  return hold;
}

/**
 * Ends an ACTIVE hold: its seats go back to AVAILABLE and a booking still waiting for payment
 * expires. Must run inside a transaction that has already locked the hold row.
 * Used for early release (RELEASED) and, from Phase 3, by the expiry job (EXPIRED).
 */
export async function endHoldLocked(tx: Tx, holdId: string, status: 'RELEASED' | 'EXPIRED') {
  await tx.$executeRaw`
    UPDATE show_seats
    SET status = 'AVAILABLE', hold_id = NULL, version = version + 1
    WHERE hold_id = ${holdId}::uuid AND status = 'HELD'`;
  await tx.hold.update({ where: { id: holdId }, data: { status } });
  await tx.booking.updateMany({
    where: { holdId, status: 'PENDING_PAYMENT' },
    data: { status: 'EXPIRED' },
  });
}

export async function releaseHold(userId: string, holdId: string) {
  await prisma.$transaction(async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold || hold.userId !== userId) throw new NotFoundError('Hold not found');
    if (hold.status !== 'ACTIVE') {
      throw new ConflictError('HOLD_NOT_ACTIVE', `Hold is already ${hold.status.toLowerCase()}`);
    }
    await endHoldLocked(tx, holdId, 'RELEASED');
  }, TX_OPTIONS);
}

/**
 * Expires one hold if it is still ACTIVE; a no-op otherwise, so it is safe to run twice.
 * Phase 3's delayed job and reconciliation sweep call this.
 */
export async function expireHold(holdId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold || hold.status !== 'ACTIVE') return false;
    await endHoldLocked(tx, holdId, 'EXPIRED');
    return true;
  }, TX_OPTIONS);
}
