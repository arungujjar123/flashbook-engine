import type { ShowSeatStatus } from '@/generated/prisma/client';
import { releaseSeats } from './seat-locks';
import { updateCachedStatuses } from './seats.service';

/** Seats whose status a committed transaction changed. */
export type SeatChange = {
  showId: string;
  holdId: string;
  seatIds: string[];
  status: ShowSeatStatus;
};

/**
 * Brings Redis in line with Postgres after a commit: frees the hold's seat locks once the seats
 * are AVAILABLE again or BOOKED (Postgres guards booked seats from then on), and updates the
 * cached seat map. Never throws.
 */
export async function syncSeatsToRedis(change: SeatChange | null | undefined) {
  if (!change || change.seatIds.length === 0) return;
  await Promise.all([
    change.status === 'HELD'
      ? Promise.resolve()
      : releaseSeats(change.showId, change.holdId, change.seatIds),
    updateCachedStatuses(change.showId, change.seatIds, change.status),
  ]);
}
