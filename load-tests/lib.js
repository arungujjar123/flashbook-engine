// Shared helpers for the k6 scripts. k6 runs these files itself (not Node), so plain JS only.
export const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

export function authHeaders(token, extra = {}) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

/** POST /shows/:id/holds and POST /bookings require an Idempotency-Key. */
export function writeHeaders(token) {
  return authHeaders(token, { 'Idempotency-Key': crypto.randomUUID() });
}

/** A status the API answers on purpose (validation, conflict, ...) is not an error; 5xx is. */
export const isServerError = (res) => res.status === 0 || res.status >= 500;
