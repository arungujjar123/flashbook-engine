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
