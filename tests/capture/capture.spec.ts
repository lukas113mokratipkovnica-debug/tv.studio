import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { chromium, devices, test, type Browser, type Page } from '@playwright/test';

import { openPrivatePanel } from './panel';

// Captures comparable screenshots (390 px and 1440 px) and mobile loading metrics under
// fixed, throttled conditions. Output: docs/screenshots/<CAPTURE_LABEL>/.
const label = process.env.CAPTURE_LABEL ?? 'current';
const out = join(process.cwd(), 'docs', 'screenshots', label);
const base = process.env.BASE_URL ?? 'http://127.0.0.1:18080';
mkdirSync(out, { recursive: true });

const SERIES = 'northbound-signal';
const MOVIE = 'the-glass-harbor';

const viewports = {
  '390': { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } },
  '1440': { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
} as const;

/** Waits for playback past `seconds`, pressing the big play button if autoplay was blocked. */
async function playPast(page: Page, seconds: number) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => (document.querySelector('video')?.currentTime ?? 0) > s, seconds)) return;
    const tap = page.getByTestId('tap-to-play');
    if (await tap.isVisible().catch(() => false)) await tap.click().catch(() => {});
    await page.waitForTimeout(250);
  }
  throw new Error(`Video did not play past ${seconds}s`);
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForTimeout(600);
}

async function capturePublic(browser: Browser, width: keyof typeof viewports) {
  const context = await browser.newContext({ ...viewports[width], locale: 'en-US', timezoneId: 'UTC' });
  const page = await context.newPage();
  // Seed a resume point so Continue Watching is visible.
  await page.goto(`${base}/watch/${MOVIE}`);
  await playPast(page, 6);
  await page.goto(`${base}/`);
  await settle(page);
  await page.screenshot({ path: join(out, `home-${width}.png`) });
  await page.screenshot({ path: join(out, `home-${width}-full.png`), fullPage: true });
  await page.goto(`${base}/title/${SERIES}`);
  await settle(page);
  await page.screenshot({ path: join(out, `title-${width}.png`) });
  await page.screenshot({ path: join(out, `title-${width}-full.png`), fullPage: true });
  await page.goto(`${base}/watch/${SERIES}?episode=northbound-signal-s01e01`);
  await playPast(page, 2);
  await page.mouse.move(200, 200);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `player-${width}.png`) });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await context.close();
  return overflow;
}

async function captureDashboards(browser: Browser, width: keyof typeof viewports) {
  for (const role of ['owner', 'moderator'] as const) {
    const context = await browser.newContext({ ...viewports[width], locale: 'en-US', timezoneId: 'UTC' });
    const page = await context.newPage();
    const opened = await openPrivatePanel(page, base, role);
    if (opened) {
      await settle(page);
      await page.screenshot({ path: join(out, `${role}-dashboard-${width}.png`) });
      await page.screenshot({ path: join(out, `${role}-dashboard-${width}-full.png`), fullPage: true });
    }
    await context.close();
  }
}

/** Mobile loading metrics: iPhone 13 profile, 4x CPU slowdown, ~1.6 Mbps / 150 ms RTT. */
async function measureHome(browser: Browser) {
  type Run = { fcpMs: number; lcpMs: number; cls: number; loadMs: number; jsFiles: (string | undefined)[]; jsKb: number; cssKb: number; imageKb: number; imageCount: number };
  const runs: Run[] = [];
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(() => {
      const w = window as unknown as { __cls: number; __lcp: number };
      w.__cls = 0;
      w.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
          if (!entry.hadRecentInput) w.__cls += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => {
        const entries = list.getEntries();
        w.__lcp = entries[entries.length - 1].startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForTimeout(4000);
    const metrics = await page.evaluate(() => {
      const w = window as unknown as { __cls: number; __lcp: number };
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0;
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const js = resources.filter((r) => r.name.endsWith('.js'));
      const css = resources.filter((r) => r.name.endsWith('.css'));
      const images = resources.filter((r) => /\.(jpe?g|png|webp|avif)$/.test(r.name));
      const kb = (list: PerformanceResourceTiming[]) => Math.round(list.reduce((s, r) => s + r.encodedBodySize, 0) / 1024);
      return {
        fcpMs: Math.round(fcp),
        lcpMs: Math.round(w.__lcp),
        cls: Number(w.__cls.toFixed(4)),
        loadMs: Math.round(nav.loadEventEnd),
        jsFiles: js.map((r) => r.name.split('/').pop()),
        jsKb: kb(js),
        cssKb: kb(css),
        imageKb: kb(images),
        imageCount: images.length,
      };
    });
    runs.push(metrics);
    await context.close();
  }
  const median = (key: 'fcpMs' | 'lcpMs' | 'cls' | 'loadMs') => [...runs].map((r) => r[key]).sort((a, b) => a - b)[1];
  return {
    conditions: 'iPhone 13 profile (Chromium), 4x CPU slowdown, 1.6 Mbps down / 150 ms RTT, cache disabled, median of 3',
    fcpMs: median('fcpMs'),
    lcpMs: median('lcpMs'),
    cls: median('cls'),
    loadMs: median('loadMs'),
    jsKb: runs[0].jsKb,
    cssKb: runs[0].cssKb,
    imageKb: runs[0].imageKb,
    imageCount: runs[0].imageCount,
    jsFiles: runs[0].jsFiles,
    runs,
  };
}

/**
 * Playback startup: time until the video's first "playing" event, iPhone 13 profile on
 * Chromium with the same throttling as the home metrics, autoplay allowed so only the
 * player's own work is measured. Two paths, median of 3 each:
 *  - cold: open /watch/<movie> directly (includes loading the app),
 *  - inApp: open the title page, then press its primary play button.
 */
async function measurePlaybackStartup() {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const throttle = async (page: Page) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  };
  const record = () => {
    const w = window as unknown as { __playingAt?: number; __pressAt?: number };
    document.addEventListener('playing', () => (w.__playingAt ??= performance.now()), true);
    document.addEventListener('pointerdown', () => (w.__pressAt = performance.now()), true);
  };
  const playingAt = (page: Page) =>
    page.waitForFunction(() => (window as unknown as { __playingAt?: number }).__playingAt, null, { timeout: 60_000 }).then((h) => h.jsonValue() as Promise<number>);
  const cold: number[] = [];
  const inApp: number[] = [];
  let engine: string | null = null;
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
    const page = await context.newPage();
    await page.addInitScript(record);
    await throttle(page);
    await page.goto(`${base}/watch/${MOVIE}`);
    cold.push(Math.round(await playingAt(page)));
    engine = await page.locator('[data-testid=player]').getAttribute('data-engine');
    await context.close();
  }
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
    const page = await context.newPage();
    await page.addInitScript(record);
    await throttle(page);
    await page.goto(`${base}/title/${MOVIE}`);
    await page.getByTestId('play-button').waitFor();
    await page.waitForTimeout(1500);
    await page.getByTestId('play-button').tap();
    const at = await playingAt(page);
    const pressed = await page.evaluate(() => (window as unknown as { __pressAt: number }).__pressAt);
    inApp.push(Math.round(at - pressed));
    await context.close();
  }
  await browser.close();
  const median = (list: number[]) => [...list].sort((a, b) => a - b)[1];
  return {
    conditions: 'iPhone 13 profile (Chromium), 4x CPU slowdown, 1.6 Mbps down / 150 ms RTT, cache disabled, autoplay allowed, median of 3',
    coldStartMs: median(cold),
    inAppStartMs: median(inApp),
    engine,
    runs: { cold, inApp },
  };
}

test('capture screenshots and mobile loading metrics', async () => {
  const browser = await chromium.launch();
  const overflow: Record<string, number> = {};
  for (const width of ['390', '1440'] as const) {
    overflow[width] = await capturePublic(browser, width);
    await captureDashboards(browser, width);
  }
  const metrics = await measureHome(browser);
  const playback = await measurePlaybackStartup();
  writeFileSync(
    join(out, 'metrics.json'),
    JSON.stringify({ label, horizontalOverflowPx: overflow, homeMobile: metrics, playbackStartup: playback }, null, 2),
  );
  console.log(JSON.stringify({ overflow, ...metrics, runs: undefined, playback }, null, 2));
  await browser.close();
});
