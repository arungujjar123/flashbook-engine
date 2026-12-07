import { config } from '@/config';
import { prisma } from '@/lib/prisma';

/** Deletes stored idempotent replies older than IDEMPOTENCY_TTL_HOURS; returns how many. */
export async function purgeIdempotencyKeys(ttlHours = config.IDEMPOTENCY_TTL_HOURS) {
  const { count } = await prisma.idempotencyKey.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - ttlHours * 60 * 60 * 1000) } },
  });
  return count;
}
