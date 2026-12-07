import 'dotenv/config';
import { testDatabaseUrl } from './helpers/test-database-url';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'silent';
process.env.DATABASE_URL = testDatabaseUrl();
// Fast hashing keeps auth tests quick; production uses the configured cost.
process.env.BCRYPT_ROUNDS = '4';
