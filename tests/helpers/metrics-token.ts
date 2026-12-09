// Import this FIRST in a test file: protects /metrics with a token. Must run before '@/config'.
process.env.METRICS_TOKEN = 'test-metrics-token-0123456789';
