#!/usr/bin/env node
/**
 * Runs one k6 scenario end to end and saves the result:
 *   1. starts the built API (dist/server.js) on PORT 3100 with load-test settings,
 *      unless --base-url points at one that is already running (e.g. nginx + 2 instances)
 *   2. builds a fresh fixture with prepare.ts (WIPES the database in DATABASE_URL)
 *   3. runs k6, natively if installed, otherwise in Docker (grafana/k6)
 *   4. runs the invariant checker (or reads /bench/stats for the strategy experiment)
 *   5. writes load-tests/results/<time>-<scenario>.json with the k6 summary and machine specs
 *
 * Usage (after `npm run build`, with Postgres and Redis up):
 *   node load-tests/run.mjs <seat-map|contention|full-flow|strategies> [options]
 *     --vus N --seats N --users N --rate N --duration 30s
 *     --strategy naive|pessimistic|optimistic|redis-lua   (strategies; default: all four)
 *     --k6 auto|native|docker   --base-url http://host:port   --no-save
 *     --docker-network NAME --k6-base-url URL   (k6 in Docker joins a compose network and
 *       targets URL there, e.g. http://nginx; --base-url stays the host's view for checks)
 *     --label text   (added to the result file name and record, e.g. before-fix)
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const PORT = 3100;
const TREND_STATS = 'avg,min,med,max,p(90),p(95),p(99)';
const STRATEGIES = ['naive', 'pessimistic', 'optimistic', 'redis-lua'];

/** Per-scenario defaults; any of them can be overridden from the command line. */
const SCENARIOS = {
  'seat-map': { seats: 500, users: 1, rate: 500, duration: '30s' },
  contention: { seats: 100, vus: 2000 },
  'full-flow': { seats: 5000, vus: 100, duration: '60s' },
  strategies: { seats: 100, vus: 2000 },
};

/** Settings for the API under test. The load comes from one IP, so rate limits must be off. */
const SERVER_ENV = {
  PORT: String(PORT),
  LOG_LEVEL: 'warn',
  BENCH_MODE: 'true',
  RATE_LIMIT_ENABLED: 'false',
  MOCK_GATEWAY_DELAY_MS: '200',
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vus: { type: 'string' },
    seats: { type: 'string' },
    users: { type: 'string' },
    rate: { type: 'string' },
    duration: { type: 'string' },
    strategy: { type: 'string' },
    k6: { type: 'string', default: 'auto' },
    'base-url': { type: 'string' },
    'docker-network': { type: 'string' },
    'k6-base-url': { type: 'string' },
    'no-save': { type: 'boolean', default: false },
    label: { type: 'string' },
  },
});

const scenario = positionals[0];
if (!scenario || !(scenario in SCENARIOS)) {
  console.error(`usage: node load-tests/run.mjs <${Object.keys(SCENARIOS).join('|')}> [options]`);
  process.exit(2);
}
const params = { ...SCENARIOS[scenario] };
for (const key of ['vus', 'seats', 'users', 'rate', 'duration']) {
  if (values[key] !== undefined) params[key] = values[key];
}
params.users ??= params.vus; // one user per VU unless told otherwise

const log = (msg) => console.log(`[run] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// The API under test

async function waitForHealth(baseUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  throw new Error(`API at ${baseUrl} did not become healthy`);
}

/**
 * k6 runs for longer than the server's keep-alive timeout, so the socket fetch kept from the
 * health check may already be closed; retry instead of failing the whole run on that.
 */
async function getJson(url, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= attempts) throw err;
      await sleep(500);
    }
  }
}

async function startServer() {
  if (!existsSync(join(ROOT, 'dist/server.js'))) {
    throw new Error('dist/server.js not found: run `npm run build` first');
  }
  const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'dist/server.js'], {
    cwd: ROOT,
    env: { ...process.env, ...SERVER_ENV },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const baseUrl = `http://localhost:${PORT}`;
  await waitForHealth(baseUrl);
  log(`API started on ${baseUrl} (pid ${child.pid})`);
  return { baseUrl, stop: () => child.kill() };
}

// ---------------------------------------------------------------------------------------------
// Helpers that run TypeScript from the repo (prepare.ts, the invariant checker)

function runTs(script, args = [], env = {}) {
  return spawnSync(
    process.execPath,
    ['--env-file-if-exists=.env', 'node_modules/tsx/dist/cli.mjs', script, ...args],
    { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' },
  );
}

function prepareFixture() {
  // Tokens must outlive the run; the default JWT lifetime is 15 minutes.
  const res = runTs(
    'load-tests/prepare.ts',
    ['--seats', String(params.seats), '--users', String(params.users)],
    {
      JWT_TTL_SECONDS: '7200',
    },
  );
  if (res.status !== 0) throw new Error(`prepare.ts failed:\n${res.stdout}${res.stderr}`);
  log(res.stdout.trim());
}

function checkInvariants() {
  const res = runTs('scripts/check-invariants.ts');
  const output = `${res.stdout}${res.stderr}`.trim();
  log(`invariants: ${res.status === 0 ? 'all hold' : 'BROKEN'}`);
  if (res.status !== 0) console.error(output);
  return { passed: res.status === 0, output };
}

// ---------------------------------------------------------------------------------------------
// k6: native binary if present, otherwise the official Docker image

function dockerPath() {
  // Docker Desktop on Windows is often not on PATH for non-interactive shells.
  const desktop =
    process.env.LOCALAPPDATA &&
    join(process.env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin');
  return desktop && existsSync(desktop)
    ? `${desktop}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`
    : process.env.PATH;
}

function pickRunner() {
  if (values.k6 !== 'auto') return values.k6;
  return spawnSync('k6', ['version'], { encoding: 'utf8' }).status === 0 ? 'native' : 'docker';
}

function runK6(runner, script, baseUrl, extraEnv, summaryName) {
  const env = {
    BASE_URL: baseUrl,
    SEATS: String(params.seats),
    ...(params.vus && { VUS: String(params.vus) }),
    ...(params.rate && { RATE: String(params.rate) }),
    ...(params.duration && { DURATION: String(params.duration) }),
    ...extraEnv,
  };
  const summaryFile = join(HERE, 'results', 'raw', summaryName);
  mkdirSync(dirname(summaryFile), { recursive: true });

  let command;
  let args;
  if (runner === 'native') {
    command = 'k6';
    args = [
      'run',
      '--summary-trend-stats',
      TREND_STATS,
      '--summary-export',
      summaryFile,
      ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      join(HERE, script),
    ];
  } else {
    // Inside the container, "localhost" is the container itself; the host is host.docker.internal.
    // Or, on a compose network, the API is reached by its service name, skipping the host's
    // port forwarding (which caps throughput on Docker Desktop).
    env.BASE_URL =
      values['k6-base-url'] ??
      baseUrl.replace(/\/\/(localhost|127\.0\.0\.1)/, '//host.docker.internal');
    command = 'docker';
    args = [
      'run',
      '--rm',
      '-i',
      '--add-host=host.docker.internal:host-gateway',
      ...(values['docker-network'] ? ['--network', values['docker-network']] : []),
      '-v',
      `${HERE}:/scripts`,
      '-w',
      '/scripts',
      ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      process.env.K6_IMAGE || 'grafana/k6:latest',
      'run',
      '--summary-trend-stats',
      TREND_STATS,
      '--summary-export',
      `/scripts/results/raw/${summaryName}`,
      `/scripts/${script}`,
    ];
  }

  log(`k6 (${runner}): ${script} ${JSON.stringify(env)}`);
  const res = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, PATH: dockerPath() },
  });
  if (res.error) throw res.error;
  // 99 = thresholds crossed: still a result worth saving.
  if (res.status !== 0 && res.status !== 99) throw new Error(`k6 exited with ${res.status}`);

  const summary = JSON.parse(readFileSync(summaryFile, 'utf8'));
  return { exitCode: res.status, thresholdsPassed: res.status === 0, summary };
}

// ---------------------------------------------------------------------------------------------
// Results

function machine() {
  const cpus = os.cpus();
  return {
    cpu: cpus[0]?.model.trim(),
    threads: cpus.length,
    ramGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    os: `${os.type()} ${os.release()}`,
    node: process.version,
  };
}

/** The handful of numbers that go into the README table. */
function headline(summary) {
  const m = summary.metrics;
  const round = (n) => (n === undefined ? undefined : Math.round(n * 100) / 100);
  return {
    requests: m.http_reqs?.count,
    reqPerSec: round(m.http_reqs?.rate),
    p95Ms: round(m.http_req_duration?.['p(95)']),
    p99Ms: round(m.http_req_duration?.['p(99)']),
    failedRate: round(m.http_req_failed?.value ?? m.http_req_failed?.rate),
    serverErrors: m.server_errors?.count ?? 0,
  };
}

function save(name, record) {
  if (values['no-save']) return;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const suffix = values.label ? `-${values.label.replace(/[^\w.-]+/g, '-')}` : '';
  const file = join(HERE, 'results', `${stamp}-${name}${suffix}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  log(`saved ${file}`);
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const runner = pickRunner();
  const server = values['base-url']
    ? { baseUrl: values['base-url'].replace(/\/$/, ''), stop: () => {} }
    : await startServer();

  try {
    await waitForHealth(server.baseUrl);
    const common = {
      scenario,
      label: values.label,
      params,
      k6Runner: runner,
      baseUrl: server.baseUrl,
      k6BaseUrl: values['k6-base-url'],
      dockerNetwork: values['docker-network'],
      machine: machine(),
    };

    if (scenario === 'strategies') {
      const strategies = values.strategy ? [values.strategy] : STRATEGIES;
      const table = [];
      for (const strategy of strategies) {
        const startedAt = new Date().toISOString();
        const k6 = runK6(
          runner,
          'strategies.js',
          server.baseUrl,
          { STRATEGY: strategy },
          `strategies-${strategy}.json`,
        );
        const stats = await getJson(`${server.baseUrl}/bench/stats`);
        const bench = stats.strategies[strategy];
        const row = { strategy, ...headline(k6.summary), ...bench };
        table.push(row);
        save(`strategies-${strategy}`, {
          ...common,
          strategy,
          startedAt,
          headline: row,
          bench: stats,
          k6,
        });
      }
      console.table(table);
      return;
    }

    prepareFixture();
    const startedAt = new Date().toISOString();
    const k6 = runK6(runner, `${scenario}.js`, server.baseUrl, {}, `${scenario}.json`);
    const invariants = checkInvariants();
    const row = { ...headline(k6.summary), invariantsHold: invariants.passed };
    console.table([row]);
    save(scenario, { ...common, startedAt, headline: row, invariants, k6 });
    if (!invariants.passed) process.exitCode = 1;
  } finally {
    server.stop();
    rmSync(join(HERE, '.fixture.json'), { force: true });
  }
}

main().catch((err) => {
  console.error(`[run] ${err.message}`, err.cause ?? '');
  process.exitCode = 1;
});
