// Flash-sale contention: VUS users (default 2,000) race for the fixture's seats (e.g. 100).
// Every VU goes after one seat, (VU - 1) % seats, so each seat has ~VUS/seats racers.
// Exactly one racer per seat may win the hold; winners then check out.
// run.mjs runs the invariant checker afterwards: zero seats may be sold twice.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { fixture, tokenForVu } from './fixture.js';
import { BASE_URL, isServerError, writeHeaders } from './lib.js';

const VUS = Number(__ENV.VUS || 2000);

const holdsWon = new Counter('holds_won');
const holdsLost = new Counter('holds_lost');
const bookingsCreated = new Counter('bookings_created');
const serverErrors = new Counter('server_errors');

export const options = {
  scenarios: {
    race: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '2m' },
  },
  thresholds: {
    server_errors: ['count==0'],
    // Every seat sold exactly once: as many winners as seats, never more.
    holds_won: [`count==${Number(__ENV.SEATS || 100)}`],
    'http_req_duration{name:POST /shows/:id/holds}': ['p(95)<1000'],
  },
};

export default function () {
  const f = fixture();
  const token = tokenForVu(f);
  const seatId = f.seatIds[(__VU - 1) % f.seatIds.length];

  const hold = http.post(
    `${BASE_URL}/shows/${f.showId}/holds`,
    JSON.stringify({ seatIds: [seatId] }),
    {
      headers: writeHeaders(token),
      tags: { name: 'POST /shows/:id/holds' },
      // 409 is the expected answer for every loser of the race.
      responseCallback: http.expectedStatuses(201, 409),
    },
  );
  if (isServerError(hold)) serverErrors.add(1);
  check(hold, { 'hold: 201 or 409': (r) => r.status === 201 || r.status === 409 });
  if (hold.status !== 201) {
    holdsLost.add(1);
    return;
  }
  holdsWon.add(1);

  const booking = http.post(`${BASE_URL}/bookings`, JSON.stringify({ holdId: hold.json('id') }), {
    headers: writeHeaders(token),
    tags: { name: 'POST /bookings' },
  });
  if (isServerError(booking)) serverErrors.add(1);
  if (check(booking, { 'booking: 201': (r) => r.status === 201 })) bookingsCreated.add(1);
}
