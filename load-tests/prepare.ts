/**
 * Builds a fresh fixture for a k6 run and writes it to load-tests/.fixture.json:
 *   a venue with --seats seats, one on-sale show, and --users users with ready-made JWTs.
 *
 * WIPES the database it points at (like `npm run seed`), so the invariant checker and the
 * numbers afterwards only describe this run. Called by run.mjs; can be run on its own:
 *   npx tsx --env-file-if-exists=.env load-tests/prepare.ts --seats 100 --users 2000
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { truncateAllTables } from '@/lib/db-reset';
import { prisma } from '@/lib/prisma';
import { hashPassword, signToken } from '@/modules/auth/auth.service';
import { createEvent, createShow, createVenue } from '@/modules/catalog/catalog.service';

const SEATS_PER_ROW = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A, B, ..., Z, AA, AB, ... (the venue schema allows 1-3 uppercase letters). */
function rowLabel(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  }
  return label;
}

async function main() {
  const { values } = parseArgs({
    options: {
      seats: { type: 'string', default: '100' },
      users: { type: 'string', default: '100' },
    },
  });
  const seats = Number(values.seats);
  const users = Number(values.users);
  if (!Number.isInteger(seats) || seats < 1 || seats > 5000) throw new Error('--seats: 1..5000');
  if (!Number.isInteger(users) || users < 1 || users > 20_000) throw new Error('--users: 1..20000');

  // A running worker (e.g. the compose "scale" profile) can deadlock with TRUNCATE; retry.
  for (let attempt = 1; ; attempt++) {
    try {
      await truncateAllTables(prisma);
      break;
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }

  const rows = Array.from({ length: Math.ceil(seats / SEATS_PER_ROW) }, (_, i) => ({
    label: rowLabel(i),
    seatCount: Math.min(SEATS_PER_ROW, seats - i * SEATS_PER_ROW),
    tier: 'GOLD' as const,
  }));
  const venue = await createVenue({ name: 'Load Test Arena', city: 'Pune', rows });
  const event = await createEvent({ title: 'Load test', durationMin: 120 });
  const show = await createShow({
    eventId: event.id,
    venueId: venue.id,
    startsAt: new Date(Date.now() + DAY_MS),
    pricesPaise: { GOLD: 25_000 },
  });

  // One shared hash keeps this fast; tokens are signed directly, so no login traffic is needed.
  const passwordHash = await hashPassword('LoadTest123!');
  await prisma.user.createMany({
    data: Array.from({ length: users }, (_, i) => ({
      email: `load${i + 1}@flashbook.dev`,
      passwordHash,
    })),
  });
  const created = await prisma.user.findMany({
    select: { id: true, role: true },
    orderBy: { email: 'asc' },
  });

  const showSeats = await prisma.showSeat.findMany({
    where: { showId: show.id },
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  const fixture = {
    createdAt: new Date().toISOString(),
    showId: show.id,
    seatIds: showSeats.map((s) => s.id),
    tokens: created.map((user) => signToken(user)),
  };
  // Relative to the repo root: run this from there (run.mjs does).
  writeFileSync(resolve('load-tests/.fixture.json'), JSON.stringify(fixture));
  console.log(
    `fixture: show ${show.id}, ${fixture.seatIds.length} seats, ${fixture.tokens.length} users`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
