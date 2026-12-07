// Import this FIRST in a test file: turns rate limiting on with tiny limits and a 2 s window.
// It must run before '@/config' is loaded, which reads the env once.
process.env.RATE_LIMIT_ENABLED = 'true';
process.env.RATE_LIMIT_WINDOW_SECONDS = '2';
process.env.RATE_LIMIT_USER_MAX = '3';
process.env.RATE_LIMIT_IP_MAX = '100';
process.env.RATE_LIMIT_AUTH_MAX = '3';
