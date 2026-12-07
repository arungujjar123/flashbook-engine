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
npm run dev                   # API on http://localhost:3000
curl localhost:3000/health
```

Postgres is published on **5433** so it does not clash with a Postgres already installed on 5432.

## Scripts

| Script                                                        | What it does                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| `npm run dev`                                                 | Start the API with hot reload                                 |
| `npm run build` / `npm start`                                 | Compile to `dist/` and run it                                 |
| `npm test`                                                    | Jest tests (the health test needs Postgres and Redis running) |
| `npm run lint` / `npm run typecheck` / `npm run format:check` | What CI runs                                                  |

`npm test` runs Jest with `--experimental-vm-modules` because the Prisma 7 client loads its query
engine through a dynamic `import()`.
