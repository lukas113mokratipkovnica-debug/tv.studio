#!/usr/bin/env node
// Runs the Playwright functional tests against an isolated test instance:
//   - a fresh SQLite database under var/test/ (deleted afterwards),
//   - the API on TEST_API_PORT (default 18080) and the production build served by
//     `vite preview` on TEST_WEB_PORT (default 14173),
//   - a temporary administrator with a random password that never touches Git.
// Usage (from the repository root): npm run test:e2e [-- extra Playwright arguments]
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { loadEnv, repoRoot } from './lib-env.mjs';

const base = loadEnv();
const apiPort = Number(process.env.TEST_API_PORT || 18080);
const webPort = Number(process.env.TEST_WEB_PORT || 14173);
const runDir = join(repoRoot, 'var', 'test', `e2e-${Date.now()}`);
const api = join(repoRoot, 'server', 'build', 'milf-studios-api');
const demoBuild = join(repoRoot, 'var', 'demo-build');
const adminUser = `e2e-admin-${randomBytes(3).toString('hex')}`;
const adminPassword = randomBytes(18).toString('base64url');

const env = {
  ...base,
  DATABASE_PATH: join(runDir, 'test.sqlite3'),
  API_PORT: String(apiPort),
  PREVIEW_PORT: String(webPort),
  APP_ENV: 'development',
  APP_PUBLIC_URL: `http://127.0.0.1:${webPort}`,
  BIND_ADDRESS: '127.0.0.1',
  TRUST_PROXY: 'true',
  LOG_LEVEL: 'warn',
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, env, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
  return result;
}

async function waitFor(url, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${label} did not start (${url}).`);
}

const children = [];
function cleanup() {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  if (!process.env.KEEP_TEST_DATA) rmSync(runDir, { recursive: true, force: true });
}
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});

let exitCode = 1;
try {
  if (!existsSync(api)) throw new Error('Build the API first: ./scripts/bootstrap.sh');
  if (!existsSync(demoBuild)) throw new Error('Demo media is missing: run ./scripts/bootstrap.sh first.');
  mkdirSync(runDir, { recursive: true });

  if (!process.env.SKIP_BUILD) {
    console.log('Building the production frontend…');
    run('npm', ['run', 'build:web']);
  }

  console.log(`Preparing the isolated test database in ${runDir}`);
  run(api, ['migrate']);
  for (const id of readdirSync(demoBuild)) run(api, ['import', join(demoBuild, id)], { stdio: 'ignore' });
  run(api, ['create-admin', '--username', adminUser, '--password-stdin'], {
    input: `${adminPassword}\n`,
    stdio: ['pipe', 'ignore', 'inherit'],
  });

  const apiProcess = spawn(api, ['serve'], { cwd: repoRoot, env, stdio: 'inherit' });
  children.push(apiProcess);
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, 'Test API');
  const preview = spawn(join(repoRoot, 'node_modules', '.bin', 'vite'), ['preview'], { cwd: repoRoot, env, stdio: 'ignore' });
  children.push(preview);
  await waitFor(`http://127.0.0.1:${webPort}/`, 'Test web server');

  const result = spawnSync(
    join(repoRoot, 'node_modules', '.bin', 'playwright'),
    ['test', '--trace', 'off', ...process.argv.slice(2)],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        BASE_URL: `http://127.0.0.1:${webPort}`,
        API_URL: `http://127.0.0.1:${apiPort}`,
        E2E_ADMIN_USER: adminUser,
        E2E_ADMIN_PASSWORD: adminPassword,
      },
    },
  );
  exitCode = result.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  cleanup();
}
process.exit(exitCode);
