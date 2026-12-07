-- Holds seats all-or-nothing, atomically (Redis runs a script without interleaving others).
-- KEYS:    one key per seat, e.g. hold:{showId}:seatId
-- ARGV[1]: hold id written as the value of every key
-- ARGV[2]: TTL in seconds
-- Returns: an empty list when every seat was free and is now held by this hold, otherwise the
--          1-based positions of the seats that are already taken (and nothing is written).
local taken = {}
for i, key in ipairs(KEYS) do
  if redis.call('EXISTS', key) == 1 then
    taken[#taken + 1] = i
  end
end
if #taken > 0 then
  return taken
end
for _, key in ipairs(KEYS) do
  redis.call('SET', key, ARGV[1], 'EX', ARGV[2])
end
return taken
