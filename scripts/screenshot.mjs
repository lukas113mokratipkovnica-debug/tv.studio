#!/usr/bin/env node
// Saves screenshots of the running site (npm run dev) to test-results/screenshots/, so
// you can see the pages when the site runs somewhere your browser cannot reach (for
// example, the Claude Code cloud workspace).
// Usage (from the repository root, while `npm run dev` is running): npm run screenshot
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { chromium, devices } from '@playwright/test';

import { loadEnv, repoRoot } from './lib-env.mjs';

const env = loadEnv();
const base = process.env.SCREENSHOT_URL || `http://127.0.0.1:${env.WEB_PORT || 5173}`;
const out = join(repoRoot, 'test-results', 'screenshots');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const shots = [
    ['home', '/', '[data-testid=hero]'],
    ['browse', '/browse', '[data-testid=results]'],
    ['title', '/title/northbound-signal', '[data-testid=episode-list]'],
    ['admin-sign-in', '/admin', '[data-testid=admin-signin], [data-testid=admin-dashboard]'],
  ];
  for (const [name, path, selector] of shots) {
    await desktop.goto(base + path);
    await desktop.waitForSelector(selector, { timeout: 15000 });
    await desktop.waitForTimeout(500);
    await desktop.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    console.log(`Saved test-results/screenshots/${name}.png`);
  }
  await desktop.goto(`${base}/watch/the-glass-harbor`);
  await desktop.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 2, null, { timeout: 20000 });
  await desktop.screenshot({ path: join(out, 'watch.png') });
  console.log('Saved test-results/screenshots/watch.png');

  const phone = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
  await phone.goto(base + '/');
  await phone.waitForSelector('[data-testid=hero]');
  await phone.waitForTimeout(500);
  await phone.screenshot({ path: join(out, 'home-phone.png'), fullPage: true });
  console.log('Saved test-results/screenshots/home-phone.png');
} finally {
  await browser.close();
}
