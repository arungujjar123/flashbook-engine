// Read-heavy: many users refreshing the seat map of one hot show.
//   RATE (req/s, default 500) for DURATION (default 30s).
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';
import { fixture } from './fixture.js';
import { BASE_URL } from './lib.js';

const cacheHits = new Rate('seatmap_cache_hits');

export const options = {
  scenarios: {
    refresh: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 500),
      timeUnit: '1s',
      duration: __ENV.DURATION || '30s',
      preAllocatedVUs: 100,
      maxVUs: Number(__ENV.MAX_VUS || 500),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200'],
    dropped_iterations: ['count<1'],
  },
};

export default function () {
  const res = http.get(`${BASE_URL}/shows/${fixture().showId}/seats`, {
    tags: { name: 'GET /shows/:id/seats' },
  });
  check(res, {
    'status 200': (r) => r.status === 200,
    'has seats': (r) => r.status === 200 && r.json('seats').length > 0,
  });
  cacheHits.add(res.headers['X-Cache'] === 'HIT');
}
