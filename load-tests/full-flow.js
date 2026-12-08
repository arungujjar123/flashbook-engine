// End to end, like a real buyer: seat map -> hold -> checkout -> wait for the payment webhook.
// The mock gateway calls our webhook after MOCK_GATEWAY_DELAY_MS (run.mjs sets 200 ms), and
// the booking must reach CONFIRMED. VUS (default 100) buyers for DURATION (default 60s), or
// until the show sells out.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { fixture, tokenForVu } from './fixture.js';
import { BASE_URL, authHeaders, isServerError, writeHeaders } from './lib.js';

const confirmed = new Counter('bookings_confirmed');
const notConfirmed = new Counter('bookings_not_confirmed');
const seatLost = new Counter('seat_lost_to_another_buyer');
const soldOut = new Counter('sold_out');
const serverErrors = new Counter('server_errors');
const timeToConfirm = new Trend('time_to_confirm', true);

const POLL_EVERY_S = 0.25;
const POLL_FOR_S = 10;

export const options = {
  scenarios: {
    buyers: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 100),
      duration: __ENV.DURATION || '60s',
    },
  },
  thresholds: {
    server_errors: ['count==0'],
    bookings_not_confirmed: ['count==0'],
    time_to_confirm: ['p(95)<3000'],
  },
};

function track(res) {
  if (isServerError(res)) serverErrors.add(1);
  return res;
}

export default function () {
  const f = fixture();
  const token = tokenForVu(f);

  const map = track(
    http.get(`${BASE_URL}/shows/${f.showId}/seats`, { tags: { name: 'GET /shows/:id/seats' } }),
  );
  if (map.status !== 200) return;
  const available = map.json('seats').filter((s) => s.status === 'AVAILABLE');
  if (available.length === 0) {
    soldOut.add(1);
    sleep(1);
    return;
  }

  // 1-2 neighbouring seats, as people usually buy.
  const start = Math.floor(Math.random() * available.length);
  const seatIds = available
    .slice(start, start + 1 + Math.floor(Math.random() * 2))
    .map((s) => s.id);

  const hold = track(
    http.post(`${BASE_URL}/shows/${f.showId}/holds`, JSON.stringify({ seatIds }), {
      headers: writeHeaders(token),
      tags: { name: 'POST /shows/:id/holds' },
      // 409: someone else got a seat between our map read and our hold. Normal in a sale.
      responseCallback: http.expectedStatuses(201, 409),
    }),
  );
  if (hold.status === 409) {
    seatLost.add(1);
    return;
  }
  if (!check(hold, { 'hold: 201': (r) => r.status === 201 })) return;

  const started = Date.now();
  const booking = track(
    http.post(`${BASE_URL}/bookings`, JSON.stringify({ holdId: hold.json('id') }), {
      headers: writeHeaders(token),
      tags: { name: 'POST /bookings' },
    }),
  );
  if (!check(booking, { 'booking: 201': (r) => r.status === 201 })) return;

  const bookingId = booking.json('id');
  for (let waited = 0; waited < POLL_FOR_S; waited += POLL_EVERY_S) {
    sleep(POLL_EVERY_S);
    const res = track(
      http.get(`${BASE_URL}/bookings/${bookingId}`, {
        headers: authHeaders(token),
        tags: { name: 'GET /bookings/:id' },
      }),
    );
    if (res.status === 200 && res.json('status') === 'CONFIRMED') {
      confirmed.add(1);
      timeToConfirm.add(Date.now() - started);
      return;
    }
  }
  notConfirmed.add(1);
}
