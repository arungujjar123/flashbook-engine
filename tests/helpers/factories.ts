import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import { TEST_REDIS_DB } from './test-database-url';
import { truncateAllTables } from '@/lib/db-reset';
import type { Role } from '@/generated/prisma/client';
import { hashPassword, signToken } from '@/modules/auth/auth.service';
import { createEvent, createShow, createVenue } from '@/modules/catalog/catalog.service';

export const TEST_PASSWORD = 'Password123!';

/** Empties the test Postgres database and the test Redis database. */
export async function resetDatabase() {
  const redisDb = new URL(process.env.REDIS_URL!).pathname;
  if (redisDb !== `/${TEST_REDIS_DB}`) {
    throw new Error(`Refusing to flush Redis database ${redisDb}; tests use /${TEST_REDIS_DB}`);
  }
  await Promise.all([truncateAllTables(prisma), redis.flushdb()]);
}

let counter = 0;

/** Creates a user and returns it with a ready-to-use `Authorization` header value. */
export async function createUser(role: Role = 'USER') {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `${role.toLowerCase()}${counter}-${Date.now()}@test.dev`,
      passwordHash: await hashPassword(TEST_PASSWORD),
      role,
    },
  });
  return { ...user, auth: `Bearer ${signToken(user)}` };
}

/** Creates `count` USER accounts in one insert (sharing one password hash) with auth headers. */
export async function createUsers(count: number) {
  const passwordHash = await hashPassword(TEST_PASSWORD);
  const batch = `${Date.now()}-${(counter += 1)}`;
  const users = await prisma.user.createManyAndReturn({
    data: Array.from({ length: count }, (_, i) => ({
      email: `crowd${i}-${batch}@test.dev`,
      passwordHash,
    })),
  });
  return users.map((user) => ({ ...user, auth: `Bearer ${signToken(user)}` }));
}

export const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);

/**
 * A show on sale now, in a venue with `rows` x `seatsPerRow` seats (row A is PREMIUM, the rest
 * SILVER). Returns the show seats sorted by row and number.
 */
export async function createShowOnSale(
  options: { rows?: number; seatsPerRow?: number; saleStartsAt?: Date } = {},
) {
  const { rows = 2, seatsPerRow = 5, saleStartsAt } = options;
  const venue = await createVenue({
    name: 'Test Venue',
    city: 'Test City',
    rows: Array.from({ length: rows }, (_, i) => ({
      label: String.fromCharCode(65 + i),
      seatCount: seatsPerRow,
      tier: i === 0 ? ('PREMIUM' as const) : ('SILVER' as const),
    })),
  });
  const event = await createEvent({ title: 'Test Event', durationMin: 90 });
  const show = await createShow({
    eventId: event.id,
    venueId: venue.id,
    startsAt: hoursFromNow(24),
    ...(saleStartsAt && { saleStartsAt }),
    pricesPaise: { PREMIUM: 50_000, SILVER: 15_000 },
  });
  const seats = await prisma.showSeat.findMany({
    where: { showId: show.id },
    orderBy: [{ seat: { rowLabel: 'asc' } }, { seat: { seatNumber: 'asc' } }],
  });
  return { show, seats, seatIds: seats.map((seat) => seat.id) };
}
