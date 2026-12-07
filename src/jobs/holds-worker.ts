import { type Job, Worker } from 'bullmq';
import { config } from '@/config';
import { logger } from '@/lib/logger';
import {
  HOLDS_QUEUE,
  JOB_EXPIRE_HOLD,
  JOB_RECONCILE_HOLDS,
  bullConnection,
  getHoldsQueue,
} from '@/lib/queue';
import { expireHold } from '@/modules/holds/holds.service';
import { purgeIdempotencyKeys } from './purge-idempotency-keys';
import { sweepExpiredHolds } from './reconcile-holds';

async function processJob(job: Job) {
  switch (job.name) {
    case JOB_EXPIRE_HOLD: {
      const { holdId } = job.data as { holdId: string };
      const expired = await expireHold(holdId);
      return { holdId, expired };
    }
    case JOB_RECONCILE_HOLDS:
      // Periodic housekeeping rides on the same schedule.
      return { expired: await sweepExpiredHolds(), purgedKeys: await purgeIdempotencyKeys() };
    default:
      throw new Error(`Unknown job ${job.name}`);
  }
}

/** Starts processing the holds queue and registers the repeating reconciliation sweep. */
export async function startHoldsWorker(
  options: { concurrency?: number; sweepEveryMs?: number } = {},
) {
  const worker = new Worker(HOLDS_QUEUE, processJob, {
    connection: bullConnection(),
    concurrency: options.concurrency ?? config.WORKER_CONCURRENCY,
  });

  worker.on('completed', (job, result) =>
    logger.debug({ jobId: job.id, name: job.name, result }, 'job completed'),
  );
  worker.on('failed', (job, err) =>
    logger.error(
      { err, jobId: job?.id, name: job?.name, attempts: job?.attemptsMade },
      'job failed',
    ),
  );
  worker.on('error', (err) => logger.error({ err }, 'worker error'));

  // Upsert: every worker instance registers the same scheduler, which BullMQ keeps as one.
  await getHoldsQueue().upsertJobScheduler(
    JOB_RECONCILE_HOLDS,
    { every: options.sweepEveryMs ?? config.HOLD_SWEEP_INTERVAL_MS },
    { name: JOB_RECONCILE_HOLDS },
  );

  await worker.waitUntilReady();
  return worker;
}
