import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(10),

  // Booking
  HOLD_TTL_SECONDS: z.coerce.number().int().min(1).default(300),
  MAX_SEATS_PER_HOLD: z.coerce.number().int().min(1).max(50).default(10),

  // Worker
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  /** How often the reconciliation sweep looks for ACTIVE holds whose expiry job was lost. */
  HOLD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  /** The sweep only touches holds this long past expiry, leaving the normal job time to run. */
  HOLD_SWEEP_GRACE_SECONDS: z.coerce.number().int().min(0).default(30),

  // Payments
  PAYMENT_WEBHOOK_SECRET: z.string().min(16, 'must be at least 16 characters'),
  /** Base URL the mock gateway calls back on; defaults to this API on localhost. */
  PUBLIC_BASE_URL: z.url().optional(),
  MOCK_GATEWAY_ENABLED: z.stringbool().default(true),
  MOCK_GATEWAY_DELAY_MS: z.coerce.number().int().min(0).default(2000),
  MOCK_GATEWAY_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  MOCK_GATEWAY_DUPLICATE_RATE: z.coerce.number().min(0).max(1).default(0),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return parsed.data;
}

export const config = loadConfig();
