import { NotFoundError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { TX_OPTIONS } from '@/lib/tx';
import { seatLockKey } from '@/modules/seats/seat-locks';
import { updateCachedStatuses } from '@/modules/seats/seats.service';

/**
 * Puts a show back to "every seat available": deletes its bookings, payments and holds and
 * frees its seats, in Postgres and Redis. For the public demo show, which visitors fill up;
 * never meant for a real sale.
 */
export async function resetShow(showId: string) {
  const freed = await prisma.$transaction(async (tx) => {
    const show = await tx.show.findUnique({ where: { id: showId }, select: { id: true } });
    if (!show) throw new NotFoundError('Show not found');

    const taken = await tx.showSeat.findMany({
      where: { showId, status: { not: 'AVAILABLE' } },
      select: { id: true },
    });
    await tx.payment.deleteMany({ where: { booking: { showId } } });
    await tx.booking.deleteMany({ where: { showId } }); // booking_seats cascade
    await tx.showSeat.updateMany({
      where: { showId, status: { not: 'AVAILABLE' } },
      data: { status: 'AVAILABLE', holdId: null, version: { increment: 1 } },
    });
    const holds = await tx.hold.deleteMany({ where: { showId } });
    return { seatIds: taken.map((s) => s.id), holds: holds.count };
  }, TX_OPTIONS);

  // Pending expiry jobs for the deleted holds find nothing and do nothing.
  if (freed.seatIds.length > 0) {
    await redis.del(...freed.seatIds.map((id) => seatLockKey(showId, id)));
    await updateCachedStatuses(showId, freed.seatIds, 'AVAILABLE');
  }
  return { showId, seatsFreed: freed.seatIds.length, holdsDeleted: freed.holds };
}
