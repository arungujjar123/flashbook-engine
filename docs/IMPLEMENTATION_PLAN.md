# FlashBook Engine: Implementation Plan

Six phases, about 3–4 weeks part-time. Each phase ends with something that runs and is tested.
Build in order: every phase depends on the one before it. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the design.

Work rule: one feature per branch, open a PR, merge when CI is green. The commit history then shows
how the project was built, which recruiters and interviewers do look at.

---

## Phase 0: Project setup (day 1–2)

**Tasks**
- [x] `npm init`, TypeScript (strict), ESLint + Prettier, `tsx` for dev, path aliases
- [x] `docker-compose.yml` with Postgres 16 and Redis 7 (named volumes, health checks)
- [x] `src/config` that reads env vars with zod and fails fast on missing ones; `.env.example`
- [x] `lib/logger.ts` (pino), `lib/prisma.ts`, `lib/redis.ts`
- [x] Express app with request-id middleware, error handler, `GET /health` (checks Postgres + Redis)
- [x] Jest set up with one passing test
- [x] GitHub Actions: install, lint, typecheck, test (Postgres + Redis as service containers)

**Done when:** `docker compose up -d && npm run dev` starts the API, `/health` returns 200, CI is green.

---

## Phase 1: Data model, auth, catalogue (day 3–5)

**Tasks**
- [x] Prisma schema for every table in ARCHITECTURE.md section 4, including:
  - unique (show_id, seat_id) on `show_seats`
  - unique `show_seat_id` on `booking_seats`
  - unique `provider_ref` on `payments`, unique `hold_id` on `bookings`
  - index (show_id, status) on `show_seats`
- [x] First migration
- [x] `prisma/seed.ts`: 1 admin, 50 users, 1 venue with 500 seats (rows A–T × 25, 3 tiers), 1 event, 2 shows
- [x] Auth module: register, login, JWT middleware, `requireRole('ADMIN')`
- [x] Admin APIs: create venue (with seat layout), event, show. Creating a show bulk-inserts its `show_seats`
- [x] Public APIs: list events, list shows, `GET /shows/:id/seats` (straight from Postgres for now)
- [x] zod validation on every request body; consistent error shape
- [x] Integration tests for auth and catalogue

**Done when:** after `npm run seed` you can log in and fetch a 500-seat map; tests pass.

---

## Phase 2: Correct booking with Postgres only (week 2, first half)

Get correctness right first, using only the database. Redis comes next.

**Tasks**
- [x] `POST /shows/:id/holds`: one transaction with a conditional
      `UPDATE show_seats SET status='HELD', hold_id=$1 WHERE ... AND status='AVAILABLE'`;
      compare affected rows with requested seats; insert `holds` row with `expires_at`
- [x] `DELETE /holds/:id`: release early
- [x] `POST /bookings`: lock hold with `FOR UPDATE`, validate, create `PENDING_PAYMENT` booking
- [x] Mock payment gateway (`modules/payments/mock-gateway.ts`) that calls the webhook after a short delay;
      can be told to fail, delay or send duplicates
- [x] `POST /webhooks/payment`: HMAC check, `payments` insert, confirm booking (section 5.4 of the architecture),
      including the "payment arrived after the hold expired" path
- [x] **Concurrency test:** 200 parallel hold requests for the same seat → exactly 1 `201`, 199 `409`
- [x] **Invariant checker** (`npm run check:invariants`): SQL queries that must all return 0 rows,
      e.g. a BOOKED seat without a booking, a HELD seat without an ACTIVE hold, a seat in two bookings

**Done when:** the concurrency test passes 10 runs in a row and the invariant checker is clean.

---

## Phase 3: Redis, background jobs, idempotency (week 2, second half)

**Tasks**
- [x] `lua/hold-seats.lua`: all-or-nothing `SET NX EX` across seats; `lua/release-seats.lua`
      deletes keys only if the value still equals this hold id
- [x] Put the Redis check in front of the Postgres hold; on Postgres failure, release the Redis keys
- [x] BullMQ queue `holds`; `expire-hold` delayed job added on hold creation (jobId = holdId), removed on payment
- [x] `src/worker.ts`: processes `expire-hold`; repeatable job for the reconciliation sweep every minute
- [x] Seat-map cache (Redis hash, 30 s TTL, updated after every state change)
- [x] Idempotency middleware for `POST /holds` and `POST /bookings` (section 6)
- [x] Rate-limit middleware (sliding window Lua script, per user + per IP)
- [x] Tests: hold expires and seats come back; duplicate request returns the same reply; rate limit returns 429;
      killing the worker and flushing Redis still ends in a correct state after the sweep

**Done when:** a hold that is never paid frees its seats in about 5 minutes (use 10 s in tests), and
all Phase 2 tests still pass.

---

## Phase 4: Proof: load tests and the strategy experiment (week 3)

This phase produces the numbers for the README and the resume.

**Tasks**
- [x] `modules/bench`: the 4 strategies from architecture section 9 behind `BENCH_MODE=true`,
      on bench tables without the unique guard
- [x] k6 scripts in `load-tests/`:
  - `seat-map.js`: read-heavy, many users refreshing the seat map
  - `contention.js`: e.g. 2,000 virtual users racing for 100 seats
  - `full-flow.js`: hold → book → webhook, end to end
  - `strategies.js`: same contention load against each bench strategy
- [x] After every run, execute the invariant checker and record oversold count
- [x] Save raw k6 summaries in `load-tests/results/` and note the machine (CPU, RAM) used
- [x] Run the API with 2 instances to show it scales horizontally (compose `--scale api=2` + nginx)
- [x] Profile one slow spot and fix it (missing index, N+1 query, pool size) with before/after numbers

**Done when:** the README has a table of real numbers (req/s, p95, errors, oversold) for every strategy.

---

## Phase 5: Observability, docs, deploy (week 4)

**Tasks**
- [x] `/metrics` with prom-client (metrics listed in architecture section 6)
- [x] Optional compose profile `monitoring` with Prometheus + Grafana and a saved dashboard
- [x] Swagger UI at `/docs` from an OpenAPI spec
- [x] Multi-stage `Dockerfile`; api and worker run from the same image (done early, for Phase 4 scaling)
- [x] Deploy: Render (web service + background worker + Postgres + Key Value) or AWS EC2 with compose
- [x] README: one-paragraph pitch, architecture diagram, how to run, load-test table, design decisions,
      "what I would do next"

**Done when:** a live URL serves `/docs`, and a stranger can run the project locally with two commands.

---

## Phase 6 (optional): Flash-sale extras

Pick any if time allows:
- [ ] **Virtual waiting room:** for hot shows, users join a Redis sorted-set queue; a worker admits N users/second
      by issuing short-lived admission tokens that `POST /holds` requires
- [ ] **Live seat map:** server-sent events or WebSocket, fanned out across instances with Redis pub/sub
- [ ] **Booking confirmation email** job (BullMQ, with retries and a dead-letter queue)
- [ ] Minimal React page that shows the seat map turning red live during a k6 run (good for a demo video)

---

## Resume bullets (fill in the real numbers after Phase 4)

- Built a high-concurrency ticket booking engine (Node.js, TypeScript, PostgreSQL, Redis, BullMQ) that sustained
  **X req/s** with **zero double bookings** across **Y** concurrent users in k6 load tests.
- Designed layered seat locking: atomic Redis Lua holds with TTL, PostgreSQL conditional updates and unique
  constraints; benchmarked against naive, pessimistic and optimistic locking (naive oversold **Z** seats).
- Automated release of unpaid holds with BullMQ delayed jobs and a reconciliation sweep; made all write APIs
  and payment webhooks idempotent.

Only write numbers you measured yourself, and be ready to explain how you measured them.
