// The strategy experiment: the same contention load against one bench strategy
// (STRATEGY = naive | pessimistic | optimistic | redis-lua). VUS racers (default 2,000) go after
// SEATS seats (default 100) on bench tables that have no unique guard, so an unsafe strategy's
// double sales show up as `oversold` in /bench/stats. run.mjs runs it once per strategy.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { BASE_URL, isServerError } from './lib.js';

const STRATEGY = __ENV.STRATEGY || 'redis-lua';
const VUS = Number(__ENV.VUS || 2000);
const SEATS = Number(__ENV.SEATS || 100);

const won = new Counter('bench_won');
const serverErrors = new Counter('server_errors');

export const options = {
  scenarios: {
    race: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '2m' },
  },
  thresholds: {
    server_errors: ['count==0'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };

export function setup() {
  const res = http.post(`${BASE_URL}/bench/reset`, JSON.stringify({ seats: SEATS }), json);
  if (res.status !== 200)
    throw new Error(`bench reset failed (${res.status}): is BENCH_MODE=true?`);
}

export default function () {
  const seatId = ((__VU - 1) % SEATS) + 1;
  const res = http.post(
    `${BASE_URL}/bench/${STRATEGY}/book`,
    JSON.stringify({ seatId, userRef: `vu${__VU}` }),
    {
      ...json,
      tags: { name: `POST /bench/${STRATEGY}/book` },
      responseCallback: http.expectedStatuses(201, 409),
    },
  );
  if (isServerError(res)) serverErrors.add(1);
  check(res, { '201 or 409': (r) => r.status === 201 || r.status === 409 });
  if (res.status === 201) won.add(1);
}

export function teardown() {
  console.log(`bench stats: ${http.get(`${BASE_URL}/bench/stats`).body}`);
}
