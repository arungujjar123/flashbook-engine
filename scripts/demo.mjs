// One-command local demo: `npm install && npm run demo`.
// Starts Postgres and Redis in Docker, applies migrations, seeds demo data (this resets the
// database), builds the demo UI once, and runs the API with the holds worker in the same process
// on http://localhost:3000.
import { spawnSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';

const run = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (!existsSync('.env')) {
  copyFileSync('.env.example', '.env');
  console.log('created .env from .env.example');
}
run('docker', ['compose', 'up', '-d', '--wait', 'postgres', 'redis']);
run('npx', ['prisma', 'migrate', 'deploy']);
run('npm', ['run', 'seed']);
// The API serves the demo UI from web/dist; build it the first time.
if (!existsSync('web/dist/index.html')) run('npm', ['run', 'web:build']);

console.log(
  '\nUI on http://localhost:3000, API docs on http://localhost:3000/docs (Ctrl+C to stop)\n',
);
const api = spawn('npx', ['tsx', '--env-file-if-exists=.env', 'src/server.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, RUN_WORKER_IN_API: 'true' },
});
api.on('exit', (code) => process.exit(code ?? 0));
