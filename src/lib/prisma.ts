import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { config } from '@/config';

/**
 * The pg adapter does not read `?schema=` from the URL (migrations do), so pass it on: without
 * this, queries would go to "public" while `prisma migrate` created the tables elsewhere, as on
 * a hosted database where the app gets its own schema.
 */
const schema = new URL(config.DATABASE_URL).searchParams.get('schema') ?? undefined;

const adapter = new PrismaPg(
  { connectionString: config.DATABASE_URL, max: config.DB_POOL_SIZE },
  { schema },
);

export const prisma = new PrismaClient({ adapter });
