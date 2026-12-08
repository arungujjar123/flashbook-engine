import { luaScript } from '@/lib/lua';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { TX_OPTIONS } from '@/lib/tx';

/**
 * Four ways to "book seat X", compared under the same load (docs/ARCHITECTURE.md section 9).
 * They run on bench_seats / bench_bookings, which have NO unique guard, so a strategy that
 * oversells leaves more than one booking row for a seat instead of failing loudly.
 *
 * Each returns whether this caller got the seat and how many times it had to retry.
 */
export type StrategyResult = { booked: boolean; retries: number };
type Strategy = (seatId: number, userRef: string) => Promise<StrategyResult>;

const insertBooking = (strategy: string, seatId: number, userRef: string) =>
  prisma.$executeRaw`
    INSERT INTO bench_bookings (seat_id, strategy, user_ref) VALUES (${seatId}, ${strategy}, ${userRef})`;

/**
 * 1. Naive check-then-act: read the status, then write. Two requests can both read AVAILABLE
 *    before either writes, and both "win". This is the bug the other three exist to prevent.
 */
const naive: Strategy = async (seatId, userRef) => {
  const [seat] = await prisma.$queryRaw<{ status: string }[]>`
    SELECT status FROM bench_seats WHERE id = ${seatId}`;
  if (seat?.status !== 'AVAILABLE') return { booked: false, retries: 0 };

  await prisma.$executeRaw`UPDATE bench_seats SET status = 'BOOKED' WHERE id = ${seatId}`;
  await insertBooking('naive', seatId, userRef);
  return { booked: true, retries: 0 };
};

/**
 * 2. Pessimistic lock: SELECT ... FOR UPDATE makes everyone else wait for the row, so the
 *    check and the write happen as one step. Correct, but requests queue on the lock.
 */
const pessimistic: Strategy = (seatId, userRef) =>
  prisma.$transaction(async (tx) => {
    const [seat] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM bench_seats WHERE id = ${seatId} FOR UPDATE`;
    if (seat?.status !== 'AVAILABLE') return { booked: false, retries: 0 };

    await tx.$executeRaw`UPDATE bench_seats SET status = 'BOOKED' WHERE id = ${seatId}`;
    await tx.$executeRaw`
      INSERT INTO bench_bookings (seat_id, strategy, user_ref)
      VALUES (${seatId}, 'pessimistic', ${userRef})`;
    return { booked: true, retries: 0 };
  }, TX_OPTIONS);

/**
 * 3. Optimistic lock: read the row's version, then write only if the version is unchanged.
 *    No waiting on locks; a conflict means someone else wrote first, so re-read and retry.
 */
const MAX_OPTIMISTIC_RETRIES = 10;
const optimistic: Strategy = async (seatId, userRef) => {
  for (let attempt = 0; attempt <= MAX_OPTIMISTIC_RETRIES; attempt++) {
    const [seat] = await prisma.$queryRaw<{ status: string; version: number }[]>`
      SELECT status, version FROM bench_seats WHERE id = ${seatId}`;
    if (seat?.status !== 'AVAILABLE') return { booked: false, retries: attempt };

    const won = await prisma.$transaction(async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE bench_seats SET status = 'BOOKED', version = version + 1
        WHERE id = ${seatId} AND version = ${seat.version}`;
      if (updated !== 1) return false;
      await tx.$executeRaw`
        INSERT INTO bench_bookings (seat_id, strategy, user_ref)
        VALUES (${seatId}, 'optimistic', ${userRef})`;
      return true;
    }, TX_OPTIONS);
    if (won) return { booked: true, retries: attempt };
  }
  return { booked: false, retries: MAX_OPTIMISTIC_RETRIES };
};

/**
 * 4. The production path: Redis Lua SET-if-absent turns losers away in memory, then a Postgres
 *    conditional UPDATE (WHERE status = 'AVAILABLE') is the real guarantee for the few that pass.
 */
const holdSeatsScript = luaScript('hold-seats');
export const benchSeatKey = (seatId: number) => `bench:seat:${seatId}`;

const redisLua: Strategy = async (seatId, userRef) => {
  const taken = (await holdSeatsScript(redis, [benchSeatKey(seatId)], [userRef, 600])) as number[];
  if (taken.length > 0) return { booked: false, retries: 0 };

  return prisma.$transaction(async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE bench_seats SET status = 'BOOKED' WHERE id = ${seatId} AND status = 'AVAILABLE'`;
    if (updated !== 1) return { booked: false, retries: 0 };
    await tx.$executeRaw`
      INSERT INTO bench_bookings (seat_id, strategy, user_ref)
      VALUES (${seatId}, 'redis-lua', ${userRef})`;
    return { booked: true, retries: 0 };
  }, TX_OPTIONS);
};

export const STRATEGIES = {
  naive,
  pessimistic,
  optimistic,
  'redis-lua': redisLua,
} satisfies Record<string, Strategy>;

export type StrategyName = keyof typeof STRATEGIES;
export const STRATEGY_NAMES = Object.keys(STRATEGIES) as StrategyName[];
