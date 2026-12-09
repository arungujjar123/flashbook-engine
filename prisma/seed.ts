/**
 * Dev seed: wipes the database, then creates
 *   1 admin, 50 users, 1 venue with 500 seats (rows A-T x 25, 3 tiers), 1 event and 3 shows:
 *   two tomorrow, and a demo show a year ahead that the web UI books into and that never goes
 *   stale (holds are refused once a show has started).
 * Run with `npm run seed` (or `npx prisma db seed`).
 */
import { prisma } from '@/lib/prisma';
import { truncateAllTables } from '@/lib/db-reset';
import { hashPassword } from '@/modules/auth/auth.service';
import { createEvent, createShow, createVenue } from '@/modules/catalog/catalog.service';

const PASSWORD = 'Password123!';
/** Set on any public deploy: everyone can read the default in this file. */
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? PASSWORD;
const USER_COUNT = 50;
const HOUR_MS = 60 * 60 * 1000;

const ROW_LABELS = 'ABCDEFGHIJKLMNOPQRST'.split(''); // 20 rows
const tierForRow = (index: number) => (index < 5 ? 'PREMIUM' : index < 13 ? 'GOLD' : 'SILVER');

async function main() {
  await truncateAllTables(prisma);

  // One hash for every seeded account keeps the seed fast; they all share the same password.
  const passwordHash = await hashPassword(PASSWORD);
  await prisma.user.create({
    data: {
      email: 'admin@flashbook.dev',
      passwordHash: ADMIN_PASSWORD === PASSWORD ? passwordHash : await hashPassword(ADMIN_PASSWORD),
      role: 'ADMIN',
    },
  });
  await prisma.user.createMany({
    data: Array.from({ length: USER_COUNT }, (_, i) => ({
      email: `user${i + 1}@flashbook.dev`,
      passwordHash,
    })),
  });

  const venue = await createVenue({
    name: 'Grand Arena',
    city: 'Mumbai',
    rows: ROW_LABELS.map((label, i) => ({ label, seatCount: 25, tier: tierForRow(i) })),
  });

  const event = await createEvent({
    title: 'Interstellar: Live Orchestra Screening',
    description: 'The film on the big screen with a live orchestra playing the score.',
    durationMin: 169,
  });

  const tomorrow = new Date(Date.now() + 24 * HOUR_MS);
  tomorrow.setUTCHours(12, 30, 0, 0); // 18:00 IST
  const pricesPaise = { PREMIUM: 50_000, GOLD: 30_000, SILVER: 15_000 };
  const demoShowStart = new Date(tomorrow.getTime() + 365 * 24 * HOUR_MS);
  const shows = await Promise.all(
    [tomorrow, new Date(tomorrow.getTime() + 4 * HOUR_MS), demoShowStart].map((startsAt) =>
      createShow({ eventId: event.id, venueId: venue.id, startsAt, pricesPaise }),
    ),
  );

  console.log(`
Seed complete
  users:  admin@flashbook.dev (ADMIN), user1..user${USER_COUNT}@flashbook.dev
  password for every user account: ${PASSWORD}${ADMIN_PASSWORD === PASSWORD ? ' (admin too)' : ' (admin: SEED_ADMIN_PASSWORD)'}
  venue:  ${venue.name} (${venue.totalSeats} seats) ${venue.id}
  event:  ${event.title} ${event.id}
  shows:  ${shows.map((show) => show.id).join(', ')} (the last is the web UI's demo show)
`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
