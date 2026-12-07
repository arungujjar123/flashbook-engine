-- Deletes seat keys, but only those still owned by this hold, so a late release can never
-- remove a newer hold's lock on the same seat.
-- KEYS:    seat keys
-- ARGV[1]: hold id
-- Returns: number of keys deleted
local released = 0
for _, key in ipairs(KEYS) do
  if redis.call('GET', key) == ARGV[1] then
    redis.call('DEL', key)
    released = released + 1
  end
end
return released
