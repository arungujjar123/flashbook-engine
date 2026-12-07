import 'dotenv/config';
import { testDatabaseUrl, testRedisUrl } from './helpers/test-database-url';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'silent';
process.env.DATABASE_URL = testDatabaseUrl();
process.env.REDIS_URL = testRedisUrl();
// Fast hashing keeps auth tests quick; production uses the configured cost.
process.env.BCRYPT_ROUNDS = '4';
// Tests drive webhooks themselves (tests/helpers/webhook.ts) so outcomes are deterministic.
process.env.MOCK_GATEWAY_ENABLED = 'false';
// Most tests fire many requests from one IP; tests/integration/rate-limit.test.ts turns it on.
process.env.RATE_LIMIT_ENABLED = 'false';
