/**
 * Tests truncate tables, so they run against their own database: TEST_DATABASE_URL if set,
 * otherwise DATABASE_URL. Either way the database name must end in `_test`, so a test run
 * can never wipe dev data by accident.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL (or DATABASE_URL) for tests');
  const dbName = new URL(url).pathname.slice(1);
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to run tests against "${dbName}": database name must end in _test`);
  }
  return url;
}

/** Redis logical database reserved for tests; it is flushed before every test. */
export const TEST_REDIS_DB = 15;

/** The same Redis server as the app, but logical database 15, so dev keys are never touched. */
export function testRedisUrl(): string {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  url.pathname = `/${TEST_REDIS_DB}`;
  return url.toString();
}
