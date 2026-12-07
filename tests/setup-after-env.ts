// Close shared connections after each test file so Jest can exit cleanly.
// Modules are required lazily: importing them here would load '@/config' before the test file
// runs, and some test files adjust env vars (e.g. tests/helpers/short-hold-ttl.ts) first.
// Type-only imports are erased at compile time, so they load nothing.
import type * as PrismaModule from '@/lib/prisma';
import type * as QueueModule from '@/lib/queue';
import type * as RedisModule from '@/lib/redis';

afterAll(async () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { prisma } = require('@/lib/prisma') as typeof PrismaModule;
  const { closeHoldsQueue } = require('@/lib/queue') as typeof QueueModule;
  const { redis } = require('@/lib/redis') as typeof RedisModule;
  /* eslint-enable @typescript-eslint/no-require-imports */
  await Promise.allSettled([closeHoldsQueue(), prisma.$disconnect(), redis.quit()]);
});
