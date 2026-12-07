import { Queue } from 'bullmq';
import { config } from '@/config';

/** One BullMQ queue for everything about holds: `expire-hold` jobs and the reconciliation sweep. */
export const HOLDS_QUEUE = 'holds';

export const JOB_EXPIRE_HOLD = 'expire-hold';
export const JOB_RECONCILE_HOLDS = 'reconcile-holds';

/** BullMQ opens its own connections (workers need a blocking one), so it gets options, not a client. */
export function bullConnection() {
  return { url: config.REDIS_URL, maxRetriesPerRequest: null };
}

let holdsQueue: Queue | undefined;

/** Created on first use, so processes that never enqueue never connect. */
export function getHoldsQueue(): Queue {
  holdsQueue ??= new Queue(HOLDS_QUEUE, {
    connection: bullConnection(),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
    },
  });
  return holdsQueue;
}

export async function closeHoldsQueue() {
  await holdsQueue?.close();
  holdsQueue = undefined;
}
