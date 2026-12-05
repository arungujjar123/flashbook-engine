# FlashBook Engine: Architecture

A backend for booking event tickets when thousands of people want the same seats at the same moment.
The single rule the whole system exists to protect:

> **A seat is never sold twice, and a seat is never stuck as "held" forever.**

---

## 1. Goals and non-goals

**Goals**

- Zero double bookings under heavy concurrent load (proven with load tests, not just claimed).
- Users can hold seats for a few minutes while they pay; unpaid holds are released automatically.
- Retries are safe: sending the same request twice never creates two holds or two bookings.
- Hot paths (seat map, losing a race for a seat) are answered from Redis, without touching Postgres.
- One command (`docker compose up`) runs the whole system locally.

**Non-goals (kept out on purpose)**

- Real payment gateway. A mock gateway calls our webhook, which is enough to model the hard parts
  (async confirmation, late payments, duplicate webhooks).
- Fancy frontend. The API, docs and load-test results are the product.
- Multi-region deployment.

---

## 2. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Runtime / API | Node.js 22 + TypeScript + Express | Strongest language; TS adds type safety |
| Validation | zod | Request validation shared with types |
| Database (source of truth) | PostgreSQL 16 + Prisma | Transactions, row locks, constraints; raw SQL for locking queries |
| Holds, cache, rate limits | Redis 7 (ioredis) | Atomic Lua scripts, TTL, very fast |
| Background jobs | BullMQ (on Redis) | Delayed jobs for hold expiry, retries |
| Auth | JWT + bcrypt | Stateless API, easy to scale horizontally |
| Logs / metrics | pino + prom-client (Prometheus, Grafana) | Request-level logs, latency histograms |
| Tests | Jest + Supertest | Unit, integration and concurrency tests |
| Load tests | k6 | Repeatable, scriptable, gives p95/p99 |
| Infra | Docker Compose, GitHub Actions | One-command setup, CI on every push |

---

## 3. System overview

```mermaid
flowchart LR
    C[Client / k6] -->|HTTPS| API1[API instance 1]
    C --> API2[API instance 2]

    subgraph App
      API1
      API2
      W[Worker process<br/>hold expiry, reconciliation]
    end

    API1 & API2 -->|transactions, locks| PG[(PostgreSQL<br/>source of truth)]
    API1 & API2 -->|holds, seat-map cache,<br/>rate limits, idempotency| R[(Redis)]
    API1 & API2 -->|enqueue delayed jobs| Q[[BullMQ queues<br/>stored in Redis]]
    Q --> W
    W --> PG
    W --> R

    PAY[Mock payment gateway] -->|signed webhook| API1
    PROM[Prometheus] -->|scrape /metrics| API1 & API2 & W
    PROM --> GRAF[Grafana]
```

- **API instances are stateless.** Any instance can serve any request; all shared state lives in Postgres or Redis.
  This is what lets us run 2+ instances behind a load balancer.
- **Worker** is the same codebase started with a different command. It processes queue jobs and runs a
  periodic reconciliation sweep.
- **Postgres is the source of truth.** Redis is a fast first line of defence and a cache. If Redis data is
  lost, correctness still holds (see section 8).

---

## 4. Data model

```mermaid
erDiagram
    users ||--o{ holds : places
    users ||--o{ bookings : makes
    venues ||--o{ seats : has
    venues ||--o{ shows : hosts
    events ||--o{ shows : "scheduled as"
    shows ||--o{ show_seats : sells
    seats ||--o{ show_seats : "inventory of"
    holds ||--o{ show_seats : "temporarily owns"
    holds ||--o| bookings : "converted into"
    bookings ||--o{ booking_seats : contains
    show_seats ||--o| booking_seats : "sold as"
    bookings ||--o{ payments : "paid by"
```

| Table | Key columns | Notes |
|---|---|---|
| `users` | id, email (unique), password_hash, role (`USER`/`ADMIN`) | |
| `venues` | id, name, city | |
| `seats` | id, venue_id, row_label, seat_number, tier | Physical seats. Unique (venue_id, row_label, seat_number) |
| `events` | id, title, description, duration_min | A movie / concert |
| `shows` | id, event_id, venue_id, starts_at, sale_starts_at, status | One screening of an event |
| `show_seats` | id, show_id, seat_id, price_paise, **status**, hold_id, version | Sellable inventory per show. Unique (show_id, seat_id). Index (show_id, status) |
| `holds` | id, user_id, show_id, status, expires_at | `ACTIVE` → `CONVERTED` / `EXPIRED` / `RELEASED` |
| `bookings` | id, user_id, show_id, hold_id (unique), status, total_paise | `PENDING_PAYMENT` → `CONFIRMED` / `EXPIRED` / `FAILED` |
| `booking_seats` | booking_id, show_seat_id (**unique**) | Final DB-level guard: a show seat can belong to only one booking |
| `payments` | id, booking_id, provider_ref (unique), status, amount_paise | provider_ref unique makes duplicate webhooks harmless |
| `idempotency_keys` | (user_id, key) PK, request_hash, status_code, response_body | Stored replies for safe retries |

Money is stored as integer **paise**, never floats.

### Seat state machine

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> HELD: hold created
    HELD --> AVAILABLE: hold expired / released
    HELD --> BOOKED: payment confirmed
    BOOKED --> [*]
```

---

## 5. Request flows

### 5.1 Seat map: `GET /shows/:id/seats`

1. Read Redis hash `seatmap:{showId}` (seat id → status).
2. On a miss, load from Postgres, write the hash with a 30 s TTL, return it.
3. Every state change (hold, expiry, booking) updates the hash right after its Postgres commit,
   so the cache stays fresh; the TTL is only a safety net.

This is the most-read endpoint during a sale, so it must not hit Postgres on every call.

### 5.2 Hold seats: `POST /shows/:id/holds`

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as API
    participant R as Redis
    participant P as Postgres
    participant Q as BullMQ

    U->>A: POST /shows/42/holds {seatIds:[A1,A2]}<br/>Idempotency-Key: k1
    A->>R: rate limit check (Lua)
    A->>R: Lua: if no seat key exists,<br/>SET hold:42:A1, hold:42:A2 = holdId EX 300
    alt any seat already held
        R-->>A: 0
        A-->>U: 409 SEAT_UNAVAILABLE (Postgres never touched)
    else all seats free in Redis
        R-->>A: 1
        A->>P: BEGIN<br/>UPDATE show_seats SET status='HELD', hold_id=$h<br/>WHERE show_id=42 AND id IN (A1,A2) AND status='AVAILABLE'
        alt rows updated != 2
            A->>P: ROLLBACK
            A->>R: delete the hold keys
            A-->>U: 409 SEAT_UNAVAILABLE
        else rows updated == 2
            A->>P: INSERT holds (..., expires_at = now()+5min)<br/>COMMIT
            A->>Q: add delayed job expire-hold (jobId=holdId, delay 5 min)
            A->>R: update seatmap hash
            A-->>U: 201 {holdId, expiresAt}
        end
    end
```

- **Redis Lua script is all-or-nothing.** Either every requested seat gets held or none does, in one atomic step.
  Thousands of losing requests are rejected here in microseconds.
- **Postgres conditional `UPDATE ... WHERE status='AVAILABLE'` is the real guarantee.** The row lock it takes
  means two transactions can never both flip the same seat. Checking the affected row count tells us if we lost.

### 5.3 Checkout: `POST /bookings`

Body `{holdId}`, header `Idempotency-Key`.

1. In one transaction: `SELECT ... FROM holds WHERE id=$1 FOR UPDATE`.
   Reject if not owned by the user, not `ACTIVE`, or past `expires_at`.
2. Insert `bookings` row with status `PENDING_PAYMENT` and the total price.
3. Ask the mock gateway for a payment; return `{bookingId, paymentRef}`.
4. Store the response in `idempotency_keys` inside the same transaction, so a retry gets the same reply.

### 5.4 Payment webhook: `POST /webhooks/payment`

Signed with HMAC-SHA256; requests with a bad signature are rejected.

1. Insert into `payments` (provider_ref is unique, so a duplicate webhook stops here and returns 200).
2. Lock the booking and its hold (`FOR UPDATE`).
3. **Hold still `ACTIVE`:** seats → `BOOKED`, insert `booking_seats`, booking → `CONFIRMED`,
   hold → `CONVERTED`. After commit: delete Redis hold keys, remove the expiry job, update the seat map.
4. **Hold already `EXPIRED` (payment arrived too late):** booking → `FAILED`, mark payment for refund.
   The seats may already belong to someone else, so we must not book them.

### 5.5 Hold expiry (worker)

Delayed job `expire-hold` fires after 5 minutes:

1. Lock the hold. If it is no longer `ACTIVE` (already paid or released), do nothing. This makes the job safe to run twice.
2. Otherwise: hold → `EXPIRED`, its seats → `AVAILABLE`, any `PENDING_PAYMENT` booking → `EXPIRED`.
3. Delete Redis keys (they also have their own TTL) and update the seat map.

**Reconciliation sweep:** every minute the worker also releases any `ACTIVE` hold whose `expires_at` is more
than 30 s in the past. This covers lost jobs, e.g. if Redis was flushed.

---

## 6. Cross-cutting concerns

**Idempotency.** `POST /holds` and `POST /bookings` require an `Idempotency-Key` header.
- Redis `SET idem:{user}:{key} NX EX 60` marks a request as in flight; a concurrent duplicate gets `409 REQUEST_IN_PROGRESS`.
- The final reply is saved in `idempotency_keys`; a later retry with the same key and body gets the saved reply.
- Same key with a different body returns `422`.

**Rate limiting.** Sliding-window counter in Redis (Lua), per user and per IP, applied to write endpoints.
Responses: `429` with a `Retry-After` header.

**Auth.** JWT access tokens (15 min). `ADMIN` role required for creating venues, events and shows.

**Errors.** One shape everywhere: `{ "error": { "code": "SEAT_UNAVAILABLE", "message": "..." } }`.

**Observability.**
- pino JSON logs with a request id on every line.
- Metrics: HTTP latency histogram, `holds_created_total`, `hold_conflicts_total`, `bookings_confirmed_total`,
  `holds_expired_total`, `queue_waiting_jobs`.

---

## 7. API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/register`, `/auth/login` | none | Get a JWT |
| POST | `/admin/venues`, `/admin/events`, `/admin/shows` | admin | Create catalogue; creating a show generates its `show_seats` |
| GET | `/events`, `/events/:id/shows` | none | Browse |
| GET | `/shows/:id/seats` | none | Seat map (cached) |
| POST | `/shows/:id/holds` | user | Hold seats for 5 minutes |
| DELETE | `/holds/:id` | user | Release a hold early |
| POST | `/bookings` | user | Start checkout for a hold |
| GET | `/bookings/:id` | user | Booking status |
| POST | `/webhooks/payment` | HMAC | Payment confirmation from the mock gateway |
| GET | `/health`, `/metrics`, `/docs` | none | Liveness, Prometheus, Swagger UI |

---

## 8. Failure handling (interview talking points)

| What goes wrong | What happens |
|---|---|
| Two users click the same seat at the same millisecond | Redis Lua lets one through; even if both reached Postgres, the conditional `UPDATE` row lock lets only one win |
| Bug skips Redis entirely | Postgres conditional update + `booking_seats` unique constraint still stop a double sale |
| User closes the tab without paying | Delayed job releases seats after 5 min; reconciliation sweep catches lost jobs |
| Client retries after a timeout | Idempotency key returns the original reply instead of creating a second hold/booking |
| Gateway sends the same webhook twice | `payments.provider_ref` unique constraint makes the second one a no-op |
| Payment arrives after the hold expired | Booking marked `FAILED` and refunded; seats are not re-assigned |
| Redis restarts and loses data | Holds in Postgres remain correct; sweep releases expired ones; seat-map cache rebuilds on miss |
| API instance crashes mid-request | Postgres transaction rolls back; Redis hold keys expire on their own |

---

## 9. Concurrency strategy experiment

To show *why* the design is built this way, the repo includes four implementations of "book this seat",
benchmarked with the same k6 script (enabled only when `BENCH_MODE=true`, on separate bench tables without
the unique guard, so bugs are visible):

| Strategy | How it works | Expected result |
|---|---|---|
| Naive | `SELECT` status, then `UPDATE` if available | Oversells under load |
| Pessimistic lock | `SELECT ... FOR UPDATE` then `UPDATE` | Correct; slower under contention |
| Optimistic lock | `UPDATE ... WHERE version = $v`, retry on conflict | Correct; many retries when contention is high |
| Redis Lua + Postgres conditional update | The production path above | Correct; fastest, losers rejected in Redis |

The README will publish the measured table: requests/sec, p95 latency, oversold seats, for each strategy.

---

## 10. Folder structure

```
flashbook-engine/
├─ src/
│  ├─ app.ts                 # Express app (routes, middleware)
│  ├─ server.ts              # Starts the API
│  ├─ worker.ts              # Starts BullMQ workers + reconciliation sweep
│  ├─ config/                # env parsing with zod
│  ├─ lib/                   # prisma.ts, redis.ts, queue.ts, logger.ts, metrics.ts
│  │  └─ lua/                # hold-seats.lua, release-seats.lua, rate-limit.lua
│  ├─ middleware/            # auth, rate-limit, idempotency, error-handler, request-id
│  ├─ modules/
│  │  ├─ auth/               # routes, service, schemas
│  │  ├─ catalog/            # venues, events, shows
│  │  ├─ seats/              # seat map + cache
│  │  ├─ holds/              # hold / release
│  │  ├─ bookings/           # checkout
│  │  ├─ payments/           # webhook + mock gateway
│  │  └─ bench/              # 4 concurrency strategies (BENCH_MODE only)
│  └─ jobs/                  # expire-hold job, reconciliation sweep
├─ prisma/                   # schema.prisma, migrations, seed.ts
├─ tests/
│  ├─ unit/
│  ├─ integration/
│  └─ concurrency/           # N parallel requests on one seat -> exactly 1 wins
├─ load-tests/               # k6 scripts + results/
├─ docs/                     # this file, implementation plan, diagrams
├─ monitoring/               # prometheus.yml, grafana dashboard json
├─ docker-compose.yml        # postgres, redis, api, worker (+ prometheus, grafana profile)
├─ Dockerfile                # multi-stage build; same image for api and worker
└─ .github/workflows/ci.yml  # lint, typecheck, tests with postgres + redis services
```
