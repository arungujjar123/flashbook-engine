import { randomUUID } from 'node:crypto';
import { config } from '@/config';
import { cancelHoldExpiry, scheduleHoldExpiry } from '@/jobs/hold-expiry-queue';
import type { AppError } from '@/lib/errors';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/errors';
import { holdConflicts, holdsCreated, holdsExpired } from '@/lib/metrics';
import { prisma } from '@/lib/prisma';
import { type Tx, TX_OPTIONS, lockHold } from '@/lib/tx';
import { releaseSeats, reserveSeats } from '@/modules/seats/seat-locks';
import { type SeatChange, syncSeatsToRedis } from '@/modules/seats/seat-sync';

/**
 * Holds seats for one user, in two layers (docs/ARCHITECTURE.md 5.2):
 *   1. Redis Lua script: all-or-nothing SET NX across the seats. Losers stop here and never
 *      touch Postgres.
 *   2. Postgres: a conditional UPDATE flips seats AVAILABLE -> HELD; the affected row count must
 *      equal the request. This is the real guarantee and still holds if Redis is wrong or down.
 */
/**
 * The sale window check runs on every hold request, losers included, and in the k6 contention
 * run that lookup queued behind the connection pool. A show's status and times do not change
 * during a sale, so the answer is kept in memory for a few seconds. Seats are still checked
 * live: this only decides whether the show is on sale at all.
 */
const SHOW_INFO_TTL_MS = 5_000;
const SHOW_INFO_MAX = 1000;
type ShowSaleInfo = { status: string; startsAt: Date; saleStartsAt: Date };
const showInfoCache = new Map<string, { info: ShowSaleInfo; expiresAt: number }>();

async function getShowSaleInfo(showId: string): Promise<ShowSaleInfo | null> {
  const cached = showInfoCache.get(showId);
  if (cached && cached.expiresAt > Date.now()) return cached.info;

  const info = await prisma.show.findUnique({
    where: { id: showId },
    select: { status: true, startsAt: true, saleStartsAt: true },
  });
  if (!info) return null; // unknown ids are not cached, so they cannot fill the map
  if (showInfoCache.size >= SHOW_INFO_MAX) {
    const oldest = showInfoCache.keys().next().value;
    if (oldest !== undefined) showInfoCache.delete(oldest);
  }
  showInfoCache.set(showId, { info, expiresAt: Date.now() + SHOW_INFO_TTL_MS });
  return info;
}

export async function createHold(userId: string, showId: string, seatIds: string[]) {
  const show = await getShowSaleInfo(showId);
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

  const reserved = await reserveSeats(showId, holdId, seatIds, config.HOLD_TTL_SECONDS);
  if (!reserved.ok) {
    holdConflicts.inc({ layer: 'redis' });
    // Which safety layer stopped the request: shown by the demo UI's race page.
    throw new ConflictError('SEAT_UNAVAILABLE', 'One or more seats are no longer available', {
      unavailableSeatIds: reserved.takenSeatIds,
    }).withHeader('X-Rejected-By', 'redis');
  }

  let hold: Awaited<ReturnType<typeof getHoldDetails>>;
  try {
    hold = await prisma.$transaction(async (tx) => {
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
    // Postgres said no (or failed): give the Redis locks back so the seats are not blocked.
    await releaseSeats(showId, holdId, seatIds);
    if (err instanceof SeatsUnavailable) {
      holdConflicts.inc({ layer: 'postgres' });
      throw (await explainUnavailable(showId, seatIds)).withHeader('X-Rejected-By', 'postgres');
    }
    throw err;
  }

  await Promise.all([
    syncSeatsToRedis({ showId, holdId, seatIds, status: 'HELD' }),
    scheduleHoldExpiry(holdId, hold.expiresAt),
  ]);
  holdsCreated.inc();
  return hold;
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
 * expires. Must run inside a transaction that has already locked the hold row. Returns the
 * freed seats; pass them to syncSeatsToRedis after the commit.
 */
export async function endHoldLocked(
  tx: Tx,
  hold: { id: string; showId: string },
  status: 'RELEASED' | 'EXPIRED',
): Promise<SeatChange> {
  const freed = await tx.$queryRaw<{ id: string }[]>`
    UPDATE show_seats
    SET status = 'AVAILABLE', hold_id = NULL, version = version + 1
    WHERE hold_id = ${hold.id}::uuid AND status = 'HELD'
    RETURNING id`;
  await tx.hold.update({ where: { id: hold.id }, data: { status } });
  await tx.booking.updateMany({
    where: { holdId: hold.id, status: 'PENDING_PAYMENT' },
    data: { status: 'EXPIRED' },
  });
  return {
    showId: hold.showId,
    holdId: hold.id,
    seatIds: freed.map((row) => row.id),
    status: 'AVAILABLE',
  };
}

export async function releaseHold(userId: string, holdId: string) {
  const change = await prisma.$transaction(async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold || hold.userId !== userId) throw new NotFoundError('Hold not found');
    if (hold.status !== 'ACTIVE') {
      throw new ConflictError('HOLD_NOT_ACTIVE', `Hold is already ${hold.status.toLowerCase()}`);
    }
    return endHoldLocked(tx, hold, 'RELEASED');
  }, TX_OPTIONS);
  await Promise.all([syncSeatsToRedis(change), cancelHoldExpiry(holdId)]);
}

/**
 * Expires one hold if it is still ACTIVE; a no-op otherwise, so it is safe to run twice.
 * The delayed expiry job and the reconciliation sweep call this.
 */
export async function expireHold(holdId: string): Promise<boolean> {
  const change = await prisma.$transaction(async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold || hold.status !== 'ACTIVE') return null;
    return endHoldLocked(tx, hold, 'EXPIRED');
  }, TX_OPTIONS);
  await syncSeatsToRedis(change);
  if (change) holdsExpired.inc();
  return change !== null;
}
