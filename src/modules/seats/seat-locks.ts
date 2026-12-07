import { logger } from '@/lib/logger';
import { luaScript } from '@/lib/lua';
import { redis } from '@/lib/redis';

/**
 * The fast first line of defence (docs/ARCHITECTURE.md 5.2): a Redis key per held seat.
 * Losing requests are turned away here in microseconds without touching Postgres.
 *
 * Postgres stays the source of truth. If Redis is unreachable we fail open and let the request
 * through to the Postgres conditional update, which is still correct, only slower.
 */
const holdSeatsScript = luaScript('hold-seats');
const releaseSeatsScript = luaScript('release-seats');

/** `{showId}` is a hash tag: all of a show's keys share one cluster slot, as multi-key scripts need. */
export const seatLockKey = (showId: string, seatId: string) => `hold:{${showId}}:${seatId}`;

export type ReserveResult = { ok: true; skipped?: boolean } | { ok: false; takenSeatIds: string[] };

export async function reserveSeats(
  showId: string,
  holdId: string,
  seatIds: string[],
  ttlSeconds: number,
): Promise<ReserveResult> {
  try {
    const taken = (await holdSeatsScript(
      redis,
      seatIds.map((id) => seatLockKey(showId, id)),
      [holdId, ttlSeconds],
    )) as number[];
    if (taken.length === 0) return { ok: true };
    return { ok: false, takenSeatIds: taken.map((position) => seatIds[position - 1]!) };
  } catch (err) {
    logger.warn({ err, showId }, 'redis seat lock unavailable; falling back to Postgres only');
    return { ok: true, skipped: true };
  }
}

/** Deletes this hold's seat keys. Never throws: the keys also expire on their own. */
export async function releaseSeats(showId: string, holdId: string, seatIds: string[]) {
  if (seatIds.length === 0) return;
  try {
    await releaseSeatsScript(
      redis,
      seatIds.map((id) => seatLockKey(showId, id)),
      [holdId],
    );
  } catch (err) {
    logger.warn({ err, showId, holdId }, 'failed to release redis seat locks; they will expire');
  }
}
