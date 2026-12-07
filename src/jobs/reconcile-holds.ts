import { config } from '@/config';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { expireHold } from '@/modules/holds/holds.service';

const BATCH_SIZE = 500;

/**
 * Safety net for lost expiry jobs (Redis flushed, enqueue failed, worker down for a while):
 * expires every ACTIVE hold that is more than `graceSeconds` past its expiry.
 * expireHold locks each hold and skips any that are no longer ACTIVE, so this can safely run
 * at the same time as the normal jobs or another sweep.
 */
export async function sweepExpiredHolds(graceSeconds = config.HOLD_SWEEP_GRACE_SECONDS) {
  const cutoff = new Date(Date.now() - graceSeconds * 1000);
  let expired = 0;

  for (;;) {
    const stale = await prisma.hold.findMany({
      where: { status: 'ACTIVE', expiresAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: BATCH_SIZE,
    });
    for (const { id } of stale) {
      if (await expireHold(id)) expired += 1;
    }
    if (stale.length < BATCH_SIZE) break;
  }

  if (expired > 0)
    logger.warn({ expired }, 'reconciliation sweep expired holds whose job was lost');
  return expired;
}
