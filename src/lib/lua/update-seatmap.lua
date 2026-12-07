-- Updates seat statuses in a cached seat map, only if the cache exists. Writing into a missing
-- hash would create a partial seat map that later reads would trust.
-- KEYS[1]: seat-status hash
-- ARGV:    seatId, status, seatId, status, ...
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end
redis.call('HSET', KEYS[1], unpack(ARGV))
return 1
