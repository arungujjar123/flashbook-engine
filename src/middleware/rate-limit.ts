import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { config } from '@/config';
import { AppError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { luaScript } from '@/lib/lua';
import { redis } from '@/lib/redis';

const rateLimitScript = luaScript('rate-limit');

type Rule = {
  /** Groups the counters, e.g. 'booking' or 'auth'. */
  name: string;
  max: number;
  /** Who is being counted; return null to skip this rule for the request. */
  key: (req: Request) => string | null;
};

export class RateLimitedError extends AppError {
  constructor(public readonly retryAfterSeconds: number) {
    super(429, 'RATE_LIMITED', `Too many requests; retry in ${retryAfterSeconds} s`);
  }
}

/**
 * Sliding-window limits in Redis (src/lib/lua/rate-limit.lua). Every rule must pass. Over the
 * limit: 429 with a Retry-After header. If Redis is down we let requests through: rate limiting
 * protects capacity, it is not what keeps bookings correct.
 */
export function rateLimit(...rules: Rule[]): RequestHandler {
  return async (req, res, next) => {
    if (!config.RATE_LIMIT_ENABLED) return next();
    const windowMs = config.RATE_LIMIT_WINDOW_SECONDS * 1000;

    for (const rule of rules) {
      const id = rule.key(req);
      if (!id) continue;
      let result: [number, number];
      try {
        result = (await rateLimitScript(
          redis,
          [`ratelimit:${rule.name}:${id}`],
          [windowMs, rule.max, randomUUID()],
        )) as [number, number];
      } catch (err) {
        logger.warn({ err, rule: rule.name }, 'rate limiter unavailable; allowing request');
        continue;
      }

      const [allowed, value] = result;
      if (!allowed) {
        const retryAfter = Math.max(1, Math.ceil(value / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        throw new RateLimitedError(retryAfter);
      }
      res.setHeader(`RateLimit-Remaining-${rule.name}`, String(value));
    }
    next();
  };
}

const byIp = (req: Request) => `ip:${req.ip ?? 'unknown'}`;

/** Holds, releases and checkouts: per user and per IP. */
export const bookingRateLimit = rateLimit(
  {
    name: 'booking-user',
    max: config.RATE_LIMIT_USER_MAX,
    key: (req) => (req.user ? `user:${req.user.id}` : null),
  },
  { name: 'booking-ip', max: config.RATE_LIMIT_IP_MAX, key: byIp },
);

/** Login and register: per IP. */
export const authRateLimit = rateLimit({
  name: 'auth-ip',
  max: config.RATE_LIMIT_AUTH_MAX,
  key: byIp,
});
