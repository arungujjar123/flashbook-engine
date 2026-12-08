import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { STRATEGY_NAMES } from './strategies';

/** Empties the bench tables and Redis bench keys, then creates `seats` AVAILABLE seats (ids 1..n). */
export async function resetBench(seats: number) {
  await prisma.$executeRawUnsafe('TRUNCATE bench_bookings, bench_seats RESTART IDENTITY');
  await prisma.$executeRaw`INSERT INTO bench_seats (status) SELECT 'AVAILABLE' FROM generate_series(1, ${seats})`;

  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'bench:seat:*', 'COUNT', 1000);
    if (keys.length > 0) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');

  return { seats };
}

/**
 * Per strategy: how many bookings it wrote, for how many distinct seats, and the difference,
 * i.e. how many times a seat was sold more than once.
 */
export async function benchStats() {
  const rows = await prisma.$queryRaw<{ strategy: string; bookings: bigint; seats: bigint }[]>`
    SELECT strategy, COUNT(*) AS bookings, COUNT(DISTINCT seat_id) AS seats
    FROM bench_bookings GROUP BY strategy`;
  const [totals] = await prisma.$queryRaw<{ total: bigint; booked: bigint }[]>`
    SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'BOOKED') AS booked FROM bench_seats`;

  const byStrategy = Object.fromEntries(
    STRATEGY_NAMES.map((name) => {
      const row = rows.find((r) => r.strategy === name);
      const bookings = Number(row?.bookings ?? 0);
      const seats = Number(row?.seats ?? 0);
      return [name, { bookings, seatsSold: seats, oversold: bookings - seats }];
    }),
  );
  return {
    seats: { total: Number(totals?.total ?? 0), booked: Number(totals?.booked ?? 0) },
    strategies: byStrategy,
  };
}
