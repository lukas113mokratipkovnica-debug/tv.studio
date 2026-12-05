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

// Returning-visitor state: the first-visit intro (milfStudios.introSeen) would otherwise
// cover the page. Reduced motion shows every shelf at once instead of revealing it on
// scroll, so a full-page capture has no soft rows below the fold.
const returning = {
  storageState: { cookies: [], origins: [{ origin: new URL(base).origin, localStorage: [{ name: 'milfStudios.introSeen', value: '1' }] }] },
  reducedMotion: 'reduce',
};

// Scroll through the page so lazy posters load before a full-page capture.
async function settle(page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
}

const browser = await chromium.launch();
try {
  const desktop = await (await browser.newContext({ ...returning, viewport: { width: 1440, height: 900 } })).newPage();
  const shots = [
    ['home', '/', '[data-testid=hero]'],
    ['browse', '/browse', '[data-testid=results]'],
    ['title', '/title/northbound-signal', '[data-testid=episode-list]'],
    ['private-access', '/admin', '[data-testid=private-access-password], [data-testid=panel-locked]'],
  ];
  for (const [name, path, selector] of shots) {
    await desktop.goto(base + path);
    await desktop.waitForSelector(selector, { timeout: 15000 });
    await settle(desktop);
    await desktop.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    console.log(`Saved test-results/screenshots/${name}.png`);
  }
  await desktop.goto(`${base}/watch/the-glass-harbor`);
  // Press the big play button if the browser blocked autoplay, then wait for playback.
  for (let i = 0; i < 80; i++) {
    if (await desktop.evaluate(() => (document.querySelector('video')?.currentTime ?? 0) > 2)) break;
    const tap = desktop.locator('[data-testid=tap-to-play]');
    if (await tap.isVisible().catch(() => false)) await tap.click().catch(() => {});
    await desktop.waitForTimeout(250);
  }
  await desktop.screenshot({ path: join(out, 'watch.png') });
  console.log('Saved test-results/screenshots/watch.png');

  const phone = await (await browser.newContext({ ...devices['iPhone 13'], ...returning })).newPage();
  await phone.goto(base + '/');
  await phone.waitForSelector('[data-testid=hero]');
  await settle(phone);
  await phone.screenshot({ path: join(out, 'home-phone.png'), fullPage: true });
  console.log('Saved test-results/screenshots/home-phone.png');
} finally {
  await browser.close();
}
