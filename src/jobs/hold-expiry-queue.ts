import { logger } from '@/lib/logger';
import { JOB_EXPIRE_HOLD, getHoldsQueue } from '@/lib/queue';

/**
 * Enqueues the delayed job that frees a hold's seats when it runs out (docs/ARCHITECTURE.md 5.5).
 * The job id is the hold id, so it is enqueued at most once and can be removed by id.
 * Never throws: if Redis is unavailable, the reconciliation sweep expires the hold later.
 */
export async function scheduleHoldExpiry(holdId: string, expiresAt: Date) {
  try {
    await getHoldsQueue().add(
      JOB_EXPIRE_HOLD,
      { holdId },
      { jobId: holdId, delay: Math.max(0, expiresAt.getTime() - Date.now()) },
    );
  } catch (err) {
    logger.warn({ err, holdId }, 'could not schedule hold expiry; the sweep will catch it');
  }
}

/**
 * Removes the expiry job once the hold has ended another way (paid or released). Optional
 * housekeeping: a job that still runs finds the hold no longer ACTIVE and does nothing.
 */
export async function cancelHoldExpiry(holdId: string) {
  try {
    await getHoldsQueue().remove(holdId);
  } catch (err) {
    logger.debug({ err, holdId }, 'could not remove hold expiry job; it will be a no-op');
  }
}
