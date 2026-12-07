import { prisma } from '@/lib/prisma';
import { truncateAllTables } from '@/lib/db-reset';
import type { Role } from '@/generated/prisma/client';
import { hashPassword, signToken } from '@/modules/auth/auth.service';

export const TEST_PASSWORD = 'Password123!';

export function resetDatabase() {
  return truncateAllTables(prisma);
}

let counter = 0;

/** Creates a user and returns it with a ready-to-use `Authorization` header value. */
export async function createUser(role: Role = 'USER') {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `${role.toLowerCase()}${counter}-${Date.now()}@test.dev`,
      passwordHash: await hashPassword(TEST_PASSWORD),
      role,
    },
  });
  return { ...user, auth: `Bearer ${signToken(user)}` };
}

export const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
