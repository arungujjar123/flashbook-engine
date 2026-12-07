// Import this FIRST in a test file to make holds last 2 seconds instead of 5 minutes.
// It must run before '@/config' is loaded, which reads the env once.
process.env.HOLD_TTL_SECONDS = '2';
process.env.HOLD_SWEEP_GRACE_SECONDS = '0';
