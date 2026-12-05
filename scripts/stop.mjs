#!/usr/bin/env node
// Stops a development stack started with `npm run dev` (for example, in another terminal).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from './lib-env.mjs';

const pidFile = join(repoRoot, 'var', 'run', 'dev-stack.pid');
if (!existsSync(pidFile)) {
  console.log('MILF Studios is not running (no var/run/dev-stack.pid).');
  process.exit(0);
}
const pid = Number(readFileSync(pidFile, 'utf8'));
try {
  process.kill(pid, 'SIGTERM');
} catch {
  rmSync(pidFile, { force: true });
  console.log('MILF Studios was not running; removed the stale PID file.');
  process.exit(0);
}
for (let i = 0; i < 50; i++) {
  try {
    process.kill(pid, 0);
  } catch {
    console.log('MILF Studios stopped.');
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 100));
}
console.error(`Process ${pid} did not stop in 5 seconds. Stop it manually with: kill ${pid}`);
process.exit(1);
