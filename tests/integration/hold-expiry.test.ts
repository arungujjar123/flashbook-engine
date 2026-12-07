import '../helpers/short-hold-ttl';
import type { Worker } from 'bullmq';
import request from 'supertest';
import { createApp } from '@/app';
import { startHoldsWorker } from '@/jobs/holds-worker';
import { sweepExpiredHolds } from '@/jobs/reconcile-holds';
import { prisma } from '@/lib/prisma';
import { getHoldsQueue } from '@/lib/queue';
import { redis } from '@/lib/redis';
import { findInvariantViolations } from '@/modules/invariants/invariants';
import { seatLockKey } from '@/modules/seats/seat-locks';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';
import { sendWebhook } from '../helpers/webhook';

jest.setTimeout(30_000);

const app = createApp();
let alice: Awaited<ReturnType<typeof createUser>>;

beforeEach(async () => {
  await resetDatabase();
  alice = await createUser();
});

async function holdSeats(count = 2) {
  const { show, seatIds } = await createShowOnSale();
  const res = await request(app)
    .post(`/shows/${show.id}/holds`)
    .set('Idempotency-Key', crypto.randomUUID())
    .set('Authorization', alice.auth)
    .send({ seatIds: seatIds.slice(0, count) });
  expect(res.status).toBe(201);
  return { showId: show.id, seatIds: seatIds.slice(0, count), holdId: res.body.id as string };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met in time');
}

const holdStatus = async (id: string) =>
  (await prisma.hold.findUniqueOrThrow({ where: { id } })).status;

describe('expiry jobs', () => {
  it('schedules one delayed expire-hold job per hold, keyed by the hold id', async () => {
    const { holdId } = await holdSeats();

    const job = await getHoldsQueue().getJob(holdId);
    expect(job?.name).toBe('expire-hold');
    expect(job?.data).toEqual({ holdId });
    expect(await job?.getState()).toBe('delayed');
  });

  it('removes the job when the hold is released or paid', async () => {
    const released = await holdSeats();
    await request(app).delete(`/holds/${released.holdId}`).set('Authorization', alice.auth);
    expect(await getHoldsQueue().getJob(released.holdId)).toBeUndefined();

    const paid = await holdSeats();
    const booking = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', crypto.randomUUID())
      .set('Authorization', alice.auth)
      .send({ holdId: paid.holdId });
    await sendWebhook(app, {
      providerRef: booking.body.payment.providerRef,
      bookingId: booking.body.id,
      amountPaise: booking.body.totalPaise,
      status: 'SUCCEEDED',
    });
    expect(await getHoldsQueue().getJob(paid.holdId)).toBeUndefined();
  });

  describe('with a running worker', () => {
    // Started per test, after resetDatabase has flushed Redis: flushing under a running
    // worker deletes BullMQ's own bookkeeping keys.
    let worker: Worker;
    beforeEach(async () => {
      worker = await startHoldsWorker({ concurrency: 5, sweepEveryMs: 60_000 });
    });
    afterEach(() => worker.close());

    it('frees the seats of an unpaid hold when it expires', async () => {
      const { showId, seatIds, holdId } = await holdSeats();

      await waitFor(async () => (await holdStatus(holdId)) === 'EXPIRED');

      const seats = await prisma.showSeat.findMany({ where: { id: { in: seatIds } } });
      expect(seats.every((s) => s.status === 'AVAILABLE' && s.holdId === null)).toBe(true);
      expect(await redis.exists(...seatIds.map((id) => seatLockKey(showId, id)))).toBe(0);
      expect(await findInvariantViolations(prisma)).toEqual([]);

      // And someone else can now hold them.
      const bob = await createUser();
      const again = await request(app)
        .post(`/shows/${showId}/holds`)
        .set('Idempotency-Key', crypto.randomUUID())
        .set('Authorization', bob.auth)
        .send({ seatIds });
      expect(again.status).toBe(201);
    });

    it('expires the pending booking of an unpaid hold, and a late payment is refunded', async () => {
      const { holdId } = await holdSeats();
      const booking = await request(app)
        .post('/bookings')
        .set('Idempotency-Key', crypto.randomUUID())
        .set('Authorization', alice.auth)
        .send({ holdId });

      await waitFor(async () => (await holdStatus(holdId)) === 'EXPIRED');
      expect(
        (await prisma.booking.findUniqueOrThrow({ where: { id: booking.body.id } })).status,
      ).toBe('EXPIRED');

      const late = await sendWebhook(app, {
        providerRef: booking.body.payment.providerRef,
        bookingId: booking.body.id,
        amountPaise: booking.body.totalPaise,
        status: 'SUCCEEDED',
      });
      expect(late.body.outcome).toBe('REFUND_HOLD_ENDED');
      expect(await findInvariantViolations(prisma)).toEqual([]);
    });
  });
});

describe('reconciliation sweep', () => {
  it('expires holds whose job was lost when Redis was flushed', async () => {
    const holds = await Promise.all([holdSeats(1), holdSeats(1), holdSeats(1)]);
    // Disaster: Redis loses every job and seat lock (no worker is running in this test).
    await redis.flushdb();
    await prisma.hold.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });

    expect(await sweepExpiredHolds()).toBe(3);

    for (const { holdId } of holds) expect(await holdStatus(holdId)).toBe('EXPIRED');
    expect(await prisma.showSeat.count({ where: { status: 'HELD' } })).toBe(0);
    expect(await findInvariantViolations(prisma)).toEqual([]);
  });

  it('leaves holds that have not expired yet alone, and is safe to run twice', async () => {
    const fresh = await holdSeats(1);

    expect(await sweepExpiredHolds()).toBe(0);
    expect(await sweepExpiredHolds()).toBe(0);
    expect(await holdStatus(fresh.holdId)).toBe('ACTIVE');
  });
});
