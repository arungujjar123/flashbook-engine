# FlashBook Engine

A ticket-booking backend built for flash sales: thousands of people racing for the same seats,
with **zero double bookings** and no seat stuck on hold forever.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the build plan.

## Run locally

Requires Node.js 22.12+ and Docker.

```bash
cp .env.example .env
npm install
docker compose up -d --wait   # Postgres 16 on host port 5433, Redis 7 on 6379
npm run prisma:migrate        # create the tables
npm run seed                  # 1 admin, 50 users, a 500-seat venue, 1 event, 2 shows
npm run dev                   # API on http://localhost:3000
npm run worker                # in a second terminal: expires unpaid holds
```

The worker is the same codebase in a separate process. It runs a delayed `expire-hold` job per
hold (seats come back after `HOLD_TTL_SECONDS`) and, every `HOLD_SWEEP_INTERVAL_MS`, a
reconciliation sweep that expires any hold whose job was lost (for example after Redis was
flushed). Without the worker, unpaid holds stay held until it starts.

Postgres is published on **5433** so it does not clash with a Postgres already installed on 5432.

Seeded accounts: `admin@flashbook.dev` (admin) and `user1@flashbook.dev` … `user50@flashbook.dev`,
all with the password `Password123!`.

```bash
TOKEN=$(curl -s localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"user1@flashbook.dev","password":"Password123!"}' | jq -r .token)
curl -s localhost:3000/events | jq
curl -s localhost:3000/shows/<showId>/seats | jq .summary
```

## API so far

| Method | Path                                             | Auth  | Purpose                                         |
| ------ | ------------------------------------------------ | ----- | ----------------------------------------------- |
| POST   | `/auth/register`, `/auth/login`                  | none  | Get a JWT (15 min)                              |
| GET    | `/auth/me`                                       | user  | Current user                                    |
| POST   | `/admin/venues`, `/admin/events`, `/admin/shows` | admin | Create catalogue; a new show gets its seat rows |
| GET    | `/events`, `/events/:id`, `/events/:id/shows`    | none  | Browse                                          |
| GET    | `/shows/:id/seats`                               | none  | Seat map with status and price for every seat   |
| POST   | `/shows/:id/holds`                               | user  | Hold seats for 5 minutes (all or nothing)       |
| GET    | `/holds/:id`, DELETE `/holds/:id`                | user  | See or release your hold                        |
| POST   | `/bookings`                                      | user  | Check out a hold; returns a payment reference   |
| GET    | `/bookings/:id`                                  | user  | Booking status, seats and payments              |
| POST   | `/webhooks/payment`                              | HMAC  | Payment result from the (mock) gateway          |
| GET    | `/health`                                        | none  | Postgres and Redis checks                       |

Errors always look like `{ "error": { "code", "message", "details?", "requestId" } }`.

### Booking flow

1. `POST /shows/:id/holds` with `{ "seatIds": [...] }` holds the seats (`409 SEAT_UNAVAILABLE` if
   any is taken; then none are held).
2. `POST /bookings` with `{ "holdId" }` creates a `PENDING_PAYMENT` booking.
3. The mock gateway calls `POST /webhooks/payment` after `MOCK_GATEWAY_DELAY_MS`, signed with
   `PAYMENT_WEBHOOK_SECRET`. The booking becomes `CONFIRMED` and the seats `BOOKED`.
   A payment that arrives after the hold ended is marked for refund instead.

Set `MOCK_GATEWAY_FAILURE_RATE` / `MOCK_GATEWAY_DUPLICATE_RATE` to make the gateway fail
payments or send duplicate webhooks.

**Safe retries.** `POST /shows/:id/holds` and `POST /bookings` require an `Idempotency-Key`
header (8–128 of `A-Z a-z 0-9 _ -`, e.g. a UUID). Retrying with the same key and body returns
the original reply with `Idempotent-Replayed: true`; a different body gets `422`, and a retry
while the first request is still running gets `409 REQUEST_IN_PROGRESS`.

**Rate limits.** Booking writes are limited per user (`RATE_LIMIT_USER_MAX`) and per IP
(`RATE_LIMIT_IP_MAX`); login and register per IP (`RATE_LIMIT_AUTH_MAX`), all per
`RATE_LIMIT_WINDOW_SECONDS`. Over the limit: `429` with `Retry-After`.

### How a hold works under load

1. A Redis Lua script locks every requested seat at once or none (`hold:{showId}:seatId`).
   Losers get `409` here without touching Postgres.
2. Postgres flips the seats `AVAILABLE → HELD` with a conditional `UPDATE`; this is the real
   guarantee and still holds if Redis is wrong or down.
3. The seat map is served from Redis and updated after each commit (`X-Cache: HIT`).
4. A BullMQ delayed job expires the hold; a sweep catches holds whose job was lost.

## Scripts

| Script                                                        | What it does                                        |
| ------------------------------------------------------------- | --------------------------------------------------- |
| `npm run dev`                                                 | Start the API with hot reload                       |
| `npm run build` / `npm start`                                 | Compile to `dist/` and run it                       |
| `npm run prisma:migrate`                                      | Apply / create migrations in the dev database       |
| `npm run seed`                                                | Wipe the dev database and load sample data          |
| `npm test`                                                    | Unit and integration tests (needs Postgres + Redis) |
| `npm run lint` / `npm run typecheck` / `npm run format:check` | What CI runs                                        |

Tests run against a separate database (`TEST_DATABASE_URL`, default `flashbook_test`), which is
created and migrated automatically, so they never touch your dev data. The test database name must
end in `_test`. `npm test` runs Jest with `--experimental-vm-modules` because the Prisma 7 client
loads its query engine through a dynamic `import()`.
