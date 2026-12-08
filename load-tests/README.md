# Load tests

k6 scripts that measure the API under flash-sale load, plus a runner that checks the data
afterwards. Results that go in the main README are saved in `results/`.

| Script          | What it does                                                                                  | Default load                  |
| --------------- | --------------------------------------------------------------------------------------------- | ----------------------------- |
| `seat-map.js`   | Read-heavy: users refreshing the seat map of one hot show (`GET /shows/:id/seats`)            | 500 req/s for 30 s, 500 seats |
| `contention.js` | Every VU races for one seat (`(VU - 1) % seats`); exactly one winner per seat checks out      | 2,000 VUs, 100 seats          |
| `full-flow.js`  | Real buyers: seat map → hold 1-2 seats → checkout → wait for the payment webhook to confirm   | 100 VUs for 60 s, 5,000 seats |
| `strategies.js` | The locking-strategy experiment: the contention load against one `/bench/:strategy` at a time | 2,000 VUs, 100 seats, ×4      |

## Running

Postgres and Redis must be up (`docker compose up -d --wait`), and the API built (`npm run build`).

```bash
npm run load-test -- contention
npm run load-test -- strategies                       # all four strategies, one after another
npm run load-test -- full-flow --vus 200 --duration 2m
npm run load-test -- seat-map --rate 1000 --no-save   # try a setting without saving a result
```

**The runner wipes the database in `DATABASE_URL`** (like `npm run seed`) to build a fresh fixture,
so the checks afterwards describe only this run. Re-seed with `npm run seed` when you are done.

For each run, `run.mjs`:

1. starts `dist/server.js` on port 3100 with `RATE_LIMIT_ENABLED=false` (all the load comes from
   one IP), `BENCH_MODE=true` and a 200 ms mock-gateway delay. Pass `--base-url` to test an API
   that is already running instead, e.g. two instances behind nginx.
2. runs `prepare.ts`: a venue and show with `--seats` seats and `--users` users with signed JWTs,
   written to `.fixture.json`.
3. runs k6: the `k6` binary if it is installed, otherwise the `grafana/k6` Docker image
   (`--k6 native|docker` to choose). From Docker, the API is reached at `host.docker.internal`.
4. runs the invariant checker (`npm run check:invariants`); for `strategies`, reads `/bench/stats`
   (bookings, seats sold, oversold) after each strategy.
5. saves `results/<time>-<scenario>.json`: parameters, machine (CPU, threads, RAM, OS), the k6
   summary, a headline row (req/s, p95, p99, failed rate, server errors) and the checks.

Exit code 1 means an invariant broke. Crossed k6 thresholds are reported in the k6 output and in
the saved result, but do not fail the run.

## Notes on the numbers

- Native k6 gives cleaner latency numbers than k6 in Docker Desktop, where every connection goes
  through the VM's port forwarding. The saved result records which one was used (`k6Runner`).
- The load generator and the API share one machine, so they compete for CPU.
- `contention` and `strategies` use `per-vu-iterations` (one attempt per VU): they measure how a
  burst is resolved, not a sustained rate. `seat-map` and `full-flow` measure sustained load.

## Two instances behind nginx

`docker compose --profile scale` builds the API image and runs it behind nginx on port 8080.
Run k6 on the same Docker network so it does not go through Docker Desktop's host port
forwarding, which refuses connections beyond a few hundred at once:

```bash
export API_NODE_ENV=test API_BENCH_MODE=true API_RATE_LIMIT_ENABLED=false API_MOCK_GATEWAY_DELAY_MS=200
docker compose --profile scale up -d --build --scale api=2 --wait
npm run load-test -- contention --label docker-api-x2 \
  --base-url http://localhost:8080 --docker-network flashbook-engine_default --k6-base-url http://nginx
```

`API_NODE_ENV=test` only exists to allow `BENCH_MODE`, which is refused in production. Stop the
stack with `docker compose --profile scale stop api worker nginx` before running `npm test`.
