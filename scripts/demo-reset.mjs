// Frees every seat of the demo show (the one starting last), through the admin API, so it also
// works against a deployed server whose Redis is not reachable from outside.
//   npm run demo:reset                                       (local API on :3000)
//   BASE_URL=https://… ADMIN_PASSWORD=… npm run demo:reset   (a deploy)
const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const email = process.env.ADMIN_EMAIL ?? 'admin@flashbook.dev';
const password = process.env.ADMIN_PASSWORD ?? 'Password123!';

async function call(path, init = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${JSON.stringify(body)}`);
  return body;
}

const { token } = await call('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email, password }),
});
const [event] = (await call('/events')).data;
if (!event) throw new Error('No events: run the seed first');
const shows = (await call(`/events/${event.id}/shows`)).data;
const demo = shows.sort((a, b) => b.startsAt.localeCompare(a.startsAt))[0];
if (!demo) throw new Error('No upcoming shows');

const result = await call(`/admin/shows/${demo.id}/reset`, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}` },
});
console.log(
  `Reset ${event.title} (${demo.startsAt}): ${result.seatsFreed} seats freed, ${result.holdsDeleted} holds deleted`,
);
