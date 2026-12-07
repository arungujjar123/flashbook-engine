/**
 * `npm run check:invariants`: exits 1 if any data invariant is broken (see
 * src/modules/invariants/invariants.ts). Point DATABASE_URL at the database to check.
 */
import { prisma } from '@/lib/prisma';
import { INVARIANTS, findInvariantViolations } from '@/modules/invariants/invariants';

async function main() {
  const violations = await findInvariantViolations(prisma);
  const broken = new Set(violations.map((v) => v.name));

  for (const invariant of INVARIANTS) {
    console.log(`${broken.has(invariant.name) ? 'FAIL' : 'ok  '}  ${invariant.name}`);
  }

  if (violations.length === 0) {
    console.log(`\nAll ${INVARIANTS.length} invariants hold.`);
    return;
  }

  for (const violation of violations) {
    console.error(`\n${violation.name}: ${violation.description}`);
    console.table(violation.rows);
  }
  console.error(`\n${violations.length} invariant(s) broken.`);
  process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
