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
```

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
| GET    | `/health`                                        | none  | Postgres and Redis checks                       |

Errors always look like `{ "error": { "code", "message", "details?", "requestId" } }`.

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
