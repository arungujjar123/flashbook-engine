import type { HoldStatus, Prisma } from '@/generated/prisma/client';
import type { prisma } from '@/lib/prisma';

/** A Prisma interactive-transaction client (also accepts the root client for reads). */
export type Tx = Prisma.TransactionClient | typeof prisma;

/**
 * Under a flash-sale burst many requests queue for a pooled connection, so allow more than
 * Prisma's 2 s default to start a transaction. Transactions themselves stay short.
 */
export const TX_OPTIONS = { maxWait: 10_000, timeout: 10_000 } as const;

type LockedHold = {
  id: string;
  user_id: string;
  show_id: string;
  status: HoldStatus;
  expires_at: Date;
};

/** `SELECT ... FOR UPDATE` on a hold: serialises checkout, payment, release and expiry. */
export async function lockHold(tx: Prisma.TransactionClient, holdId: string) {
  const rows = await tx.$queryRaw<LockedHold[]>`
    SELECT id, user_id, show_id, status, expires_at
    FROM holds WHERE id = ${holdId}::uuid
    FOR UPDATE`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    showId: row.show_id,
    status: row.status,
    expiresAt: row.expires_at,
  };
}
