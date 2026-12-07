import { Prisma } from '@/generated/prisma/client';

/** Postgres unique constraint violation surfaced by Prisma. */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** A required record was not found (e.g. update/delete of a missing row, or a broken relation). */
export function isRecordNotFound(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';
}
