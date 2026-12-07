import Redis from 'ioredis';
import { config } from '@/config';
import { logger } from '@/lib/logger';

export const redis = new Redis(config.REDIS_URL, {
  // Required by BullMQ (Phase 3); also stops requests hanging forever while Redis is down.
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

redis.on('error', (err) => logger.error({ err }, 'redis error'));
