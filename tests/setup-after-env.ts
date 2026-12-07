import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';

// Close shared connections after each test file so Jest can exit cleanly.
afterAll(async () => {
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
});
