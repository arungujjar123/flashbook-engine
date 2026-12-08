import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError, BadRequestError, ConflictError, UnauthorizedError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import type { Prisma } from '@/generated/prisma/client';

const HEADER = 'idempotency-key';
const VALID_KEY = /^[A-Za-z0-9_-]{8,128}$/;
/** Longest a request may run before a retry with the same key is allowed to start again. */
const IN_FLIGHT_SECONDS = 60;

/**
 * Makes retries of a write request safe (docs/ARCHITECTURE.md section 6). The client sends an
 * `Idempotency-Key`; we remember the reply and send it again for a retry with the same key:
 *   - same key, same body, request finished   -> the stored reply (Idempotent-Replayed: true)
 *   - same key, same body, request still running -> 409 REQUEST_IN_PROGRESS
 *   - same key, different body                 -> 422 IDEMPOTENCY_KEY_REUSED
 * Replies with status < 500 are stored; a 5xx is not, so the client can retry it.
 *
 * Trade-off: the reply is stored right after the handler finishes rather than in the same
 * transaction as its writes. If the process dies between the two, a retry runs again; for
 * holds that may leave one extra hold, which simply expires.
 */
export const idempotency: RequestHandler = async (req, res, next) => {
  const user = req.user;
  if (!user) throw new UnauthorizedError();

  const key = req.header(HEADER);
  if (!key) {
    throw new BadRequestError('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header');
  }
  if (!VALID_KEY.test(key)) {
    throw new BadRequestError(
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key must be 8-128 letters, digits, - or _',
    );
  }

  const requestHash = createHash('sha256')
    .update(`${req.method} ${req.originalUrl}\n${JSON.stringify(req.body ?? null)}`)
    .digest('hex');

  // No stored-reply lookup before the lock: the one after it covers every case, and in a
  // flash sale (k6 contention run) each extra Postgres round trip queued behind the pool.
  // Mark the key as in flight so a concurrent duplicate does not run the handler too.
  const lockKey = `idem:${user.id}:${key}`;
  let locked = true;
  try {
    locked = (await redis.set(lockKey, '1', 'EX', IN_FLIGHT_SECONDS, 'NX')) === 'OK';
  } catch (err) {
    logger.warn({ err }, 'idempotency lock unavailable; relying on the stored replies only');
  }
  if (!locked) {
    throw new ConflictError(
      'REQUEST_IN_PROGRESS',
      'A request with this Idempotency-Key is still being processed',
    );
  }

  const unlock = () => redis.del(lockKey).catch(() => undefined);

  // A finished request with this key has stored its reply (and released the lock): replay it.
  if (await replayIfStored(user.id, key, requestHash, res)) {
    await unlock();
    return;
  }

  // Store the reply BEFORE sending it, then release the lock: once the client has seen a
  // reply, any retry is guaranteed to get the same one back.
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const statusCode = res.statusCode;
    const store =
      statusCode < 500
        ? prisma.idempotencyKey
            .createMany({
              data: [
                {
                  userId: user.id,
                  key,
                  requestHash,
                  statusCode,
                  responseBody: (body ?? null) as Prisma.InputJsonValue,
                },
              ],
              skipDuplicates: true,
            })
            .catch((err) => logger.error({ err }, 'failed to store idempotent reply'))
        : Promise.resolve();
    void store.finally(async () => {
      await unlock();
      json(body);
    });
    return res;
  };
  res.on('close', () => {
    // Reply never went through res.json (e.g. client disconnected): free the key for a retry.
    if (!res.writableFinished) void unlock();
  });

  next();
};

async function replayIfStored(
  userId: string,
  key: string,
  requestHash: string,
  res: Parameters<RequestHandler>[1],
) {
  const stored = await prisma.idempotencyKey.findUnique({
    where: { userId_key: { userId, key } },
  });
  if (!stored) return false;
  if (stored.requestHash !== requestHash) {
    throw new AppError(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
  res.setHeader('Idempotent-Replayed', 'true');
  res.status(stored.statusCode).json(stored.responseBody);
  return true;
}
