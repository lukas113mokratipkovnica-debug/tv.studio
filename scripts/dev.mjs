#!/usr/bin/env node
// Starts the full development stack: the C++ API (port API_PORT) and the Vite dev
// server (port WEB_PORT), which proxies /api and /media to the API.
// Usage (from the repository root): npm run dev      Stop with Ctrl+C or `npm run stop`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadEnv, repoRoot } from './lib-env.mjs';

const env = loadEnv();
const apiBinary = join(repoRoot, 'server', 'build', 'milf-studios-api');
const host = env.BIND_ADDRESS || '127.0.0.1';
const apiPort = Number(env.API_PORT || 8080);
const webPort = Number(env.WEB_PORT || 5173);
const pidFile = join(repoRoot, 'var', 'run', 'dev-stack.pid');

if (!existsSync(join(repoRoot, '.env'))) {
  console.error('No .env file found. Run ./scripts/bootstrap.sh first.');
  process.exit(1);
}
if (!existsSync(join(repoRoot, 'node_modules', '.bin', 'vite'))) {
  console.error('Frontend dependencies are missing. Run ./scripts/bootstrap.sh (or npm ci) first.');
  process.exit(1);
}

// Rebuild the API if sources changed (CMake builds incrementally, so this is quick).
console.log('Building the API (incremental)…');
const build = spawnSync('cmake', ['--build', join(repoRoot, 'server', 'build'), '-j'], { stdio: 'inherit' });
if (build.status !== 0 || !existsSync(apiBinary)) {
  console.error('The API build failed. Run ./scripts/bootstrap.sh to configure the build first.');
  process.exit(1);
}

mkdirSync(join(repoRoot, 'var', 'run'), { recursive: true });
writeFileSync(pidFile, String(process.pid));

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  rmSync(pidFile, { force: true });
  setTimeout(() => process.exit(code), 500).unref();
  Promise.all(children.map((c) => (c.exitCode !== null ? null : new Promise((r) => c.once('exit', r))))).then(() =>
    process.exit(code),
  );
}

function start(name, command, args) {
  const child = spawn(command, args, { cwd: repoRoot, env, stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`${name} stopped (${signal ?? `exit code ${code}`}); stopping the rest of the stack.`);
      shutdown(code || 1);
    }
  });
  children.push(child);
  return child;
}

async function waitForApi() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${apiPort}/api/health`);
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

start('API', apiBinary, ['serve']);
if (!(await waitForApi())) {
  console.error(`The API did not start on port ${apiPort}. Is another program using it? Try: npm run stop`);
  shutdown(1);
} else {
  start('Vite', join(repoRoot, 'node_modules', '.bin', 'vite'), []);
  console.log(`\nMILF Studios is starting at http://${host}:${webPort}  (API on port ${apiPort}). Press Ctrl+C to stop.\n`);
}
