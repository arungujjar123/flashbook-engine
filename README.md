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

## API

Interactive docs at **`/docs`** (Swagger UI): register, click **Authorize**, paste the token
and try the booking flow. Request bodies in the spec are generated from the same zod schemas
that validate them, and a test fails if a route is added without being documented.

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
| GET    | `/metrics`                                       | none* | Prometheus metrics (*token if `METRICS_TOKEN`)  |
| GET    | `/docs`, `/openapi.json`                         | none  | Swagger UI and the OpenAPI 3.1 spec             |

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

## Monitoring

`/metrics` serves Prometheus metrics: request latency by route, `holds_created_total`,
`hold_conflicts_total{layer="redis"|"postgres"}`, `bookings_confirmed_total`,
`payment_webhooks_total{outcome}`, queue depth (`queue_jobs{state}`, `queue_waiting_jobs`) and
Node's defaults. The worker serves its own on port 9091 (`holds_expired_total`). Set
`METRICS_TOKEN` to require `Authorization: Bearer <token>` on a public deploy.

```bash
docker compose --profile monitoring up -d   # Prometheus :9090, Grafana :3001 (no login)
npm run dev & npm run worker                # scraped on the host; or use the "scale" profile
```

Grafana opens on the **FlashBook Engine** dashboard: requests and p95 per route, 5xx, holds
and conflicts by layer, confirmations, webhook outcomes, expiries, queue depth, event loop lag,
CPU and memory.

## Load test results

Measured with k6 ([load-tests/](load-tests/README.md)) on one laptop: AMD Ryzen 5 5625U (8 threads as
reported by the OS), 7.3 GB RAM, Windows 11, Docker Desktop (8 vCPUs, 3.6 GB).
The API, Postgres, Redis, nginx **and k6 itself** share that machine. k6 with 2,000 VUs alone used
2-3.7 cores, so these numbers are a floor, not the API's ceiling. Raw results with every metric
are in [load-tests/results/](load-tests/results/). After every run the invariant checker ran on
the whole database; **it passed every time**.

**Strategy experiment:** 2,000 VUs race for 100 seats, one attempt each, against bench tables
with no unique constraint, so a wrong strategy really can sell a seat twice. API in Docker
(1 instance), k6 on the same Docker network.

| Strategy                            | req/s   | p95       | Errors | Bookings | Oversold |
| ----------------------------------- | ------- | --------- | ------ | -------- | -------- |
| naive (read, then write)            | 103     | 15.3 s    | 0      | 110      | **10**   |
| pessimistic (`SELECT … FOR UPDATE`) | 171     | 9.9 s     | 0      | 100      | 0        |
| optimistic (version + retry)        | 201     | 8.7 s     | 0      | 100      | 0        |
| **redis-lua** (what the API uses)   | **234** | **4.4 s** | 0      | 100      | 0        |

Naive oversold every run; how much depends on timing (10 here, 232 of 30 seats with the API on
the host). The other three never did, and redis-lua was the fastest: losers are turned away in
Redis and never queue for a Postgres row lock.

**The real API**, behind nginx, 1 vs 2 instances (`docker compose --profile scale`):

| Scenario                                 | Instances | req/s | p95   | Errors    | Result                          |
| ---------------------------------------- | --------- | ----- | ----- | --------- | ------------------------------- |
| contention: 2,000 VUs, 100 seats         | 1         | 20    | 60 s  | 801 (38%) | 91 seats held; rest timed out   |
| contention: 2,000 VUs, 100 seats         | 2         | 33    | 24 s  | **0**     | all 100 held, each exactly once |
| full flow: 100 buyers, 60 s, hold → pay  | 1         | 34    | 5.9 s | 0         | 532 bookings confirmed, 0 stuck |
| full flow: 100 buyers, 60 s, hold → pay  | 2         | 40    | 6.0 s | 0         | 569 bookings confirmed, 0 stuck |
| seat map: 1,000 req/s offered, 500 seats | 1         | 480   | 0.7 s | 0         | 98% Redis cache hits            |
| seat map: 1,000 req/s offered, 500 seats | 2         | 419   | 1.1 s | 0         | CPU-bound: same machine         |

A second instance turned the contention burst from 38% timeouts into a clean run. For the seat
map it added nothing: at that rate the laptop's CPU, shared with k6, is the limit.

**Fixes found by load testing** (before/after files in `load-tests/results/`):

- **Seat map stampede.** At sale start the cache is cold; every request missed and went to
  Postgres, and at 150 req/s the API never recovered: **102 of 4,500** requests completed in
  30 s. Concurrent requests now share one build (single flight), the parsed layout stays in
  memory, and the JSON and ETag are made once per build: **4,481 of 4,500**, 149 req/s.
  Warm-cache throughput from the host, 50 in flight: ~255 → ~600 req/s.
- **Hold path round trips.** Every hold request, losers included, made 4 Postgres round trips.
  A redundant idempotency lookup is gone and the show's sale window is cached for 5 s:
  2,000 holds with 100 in flight, average of 3 runs: ~148 → ~196 req/s, p50 565 → 399 ms.
- **502s behind nginx.** Node closes idle keep-alive sockets after 5 s, nginx kept them for
  60 s and sometimes sent a request into a closing socket. The API now keeps them 65 s and
  nginx 30 s: 95 errors → 0.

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
