#!/usr/bin/env node
// Runs the Playwright functional tests against an isolated test instance:
//   - a fresh SQLite database and media library under var/test/ (deleted afterwards),
//   - the API on TEST_API_PORT (default 18080) serving the production build itself
//     (WEB_ROOT), so the tests run under the real security headers and CSP,
//   - random owner and moderator passwords, provisioned through the private console
//     commands on standard input. They exist only in this process's environment.
// Usage (from the repository root): npm run test:e2e [-- extra Playwright arguments]
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { loadEnv, repoRoot } from './lib-env.mjs';

const base = loadEnv();
const apiPort = Number(process.env.TEST_API_PORT || 18080);
const runDir = join(repoRoot, 'var', 'test', `e2e-${Date.now()}`);
const api = join(repoRoot, 'server', 'build', 'milf-studios-api');
const demoBuild = join(repoRoot, 'var', 'demo-build');
const ownerPassword = `own-${randomBytes(18).toString('base64url')}`;
const moderatorPassword = `mod-${randomBytes(18).toString('base64url')}`;
// A fictional HTTPS origin that the browser tests serve with request interception, used
// to check owner-supplied remote sources under the Content Security Policy.
const remoteOrigin = 'https://media.e2e.test';

const env = {
  ...base,
  DATABASE_PATH: join(runDir, 'test.sqlite3'),
  MEDIA_ROOT: join(runDir, 'media'),
  API_PORT: String(apiPort),
  APP_ENV: 'development',
  APP_PUBLIC_URL: `http://127.0.0.1:${apiPort}`,
  WEB_ROOT: join(repoRoot, 'dist'),
  MEDIA_ALLOWED_ORIGINS: remoteOrigin,
  BIND_ADDRESS: '127.0.0.1',
  TRUST_PROXY: 'true',
  LOG_LEVEL: 'warn',
  // The daily catalog check never runs on its own during tests; retries are immediate.
  DISCOVERY_SCHEDULE_ENABLED: 'false',
  DISCOVERY_RETRY_BASE_MS: '0',
  // No artwork provider in tests: nothing reaches TMDB from a test run.
  TMDB_READ_ACCESS_TOKEN: '',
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
  run(api, ['set-owner-password', '--password-stdin'], { input: `${ownerPassword}\n`, stdio: ['pipe', 'ignore', 'inherit'] });
  run(api, ['set-moderator-password', '--password-stdin'], {
    input: `${moderatorPassword}\n`,
    stdio: ['pipe', 'ignore', 'inherit'],
  });

  const apiProcess = spawn(api, ['serve'], { cwd: repoRoot, env, stdio: 'inherit' });
  children.push(apiProcess);
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, 'Test API');
  await waitFor(`http://127.0.0.1:${apiPort}/`, 'Test web app');

  const result = spawnSync(
    join(repoRoot, 'node_modules', '.bin', 'playwright'),
    ['test', '--trace', 'off', ...process.argv.slice(2)],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        BASE_URL: `http://127.0.0.1:${apiPort}`,
        E2E_OWNER_PASSWORD: ownerPassword,
        E2E_MODERATOR_PASSWORD: moderatorPassword,
        E2E_REMOTE_ORIGIN: remoteOrigin,
        E2E_API_BIN: api,
        E2E_DATABASE_PATH: env.DATABASE_PATH,
        E2E_MEDIA_ROOT: env.MEDIA_ROOT,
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
