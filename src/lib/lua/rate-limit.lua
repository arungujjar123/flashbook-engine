-- Sliding-window rate limit: a sorted set of request timestamps for one client.
-- Uses the Redis server clock, so every API instance sees the same time.
-- KEYS[1]: the client's window, e.g. ratelimit:holds:user:<id>
-- ARGV[1]: window in milliseconds
-- ARGV[2]: max requests per window
-- ARGV[3]: unique id for this request
-- Returns: {1, remaining} when allowed, {0, retryAfterMs} when over the limit.
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local count = redis.call('ZCARD', KEYS[1])
if count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end

redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, limit - count - 1}
