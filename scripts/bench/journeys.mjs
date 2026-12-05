#!/usr/bin/env node
// Measures the viewer journeys in a real browser against a running production build
// (the API serving dist/), on the bench catalog from scripts/bench/seed-catalog.mjs.
//
//   node scripts/bench/journeys.mjs --base=http://127.0.0.1:18600 --label=before [--runs=3]
//
// Profiles (CPU and network are throttled through the Chrome DevTools Protocol):
//   desktop: 1440 x 900, no CPU throttle, 40 Mbps down / 10 Mbps up, 20 ms RTT
//   phone:   iPhone 13 emulation (390 x 664, touch, DPR 3), 4x CPU slowdown,
//            "fast 4G": 9 Mbps down / 1.5 Mbps up, 60 ms RTT
// Journeys:
//   home       cold (new browser context, empty HTTP cache) and warm (same context again):
//              FCP, LCP, hero image ready, primary action ready, requests and bytes
//   intro      first visit: intro start/end, app ready behind it, Skip latency (reported
//              apart from app loading)
//   newVisitor first visit, skip the intro, play the featured film: actions and
//              click-to-first-frame
//   search     open search, type, keystroke-to-results, open the result, play
//   returning  play, seek, close the browser for real (persistent profile), reopen,
//              one action to resume; position accuracy; series: a finished episode and
//              an older tab closing after a newer one
//   interrupt  connection lost for 10 s during playback (with a seek to unbuffered
//              video), then restored: does playback recover by itself, and how fast
//
// Results go to test-results/journeys-<label>.json. WebKit is not installed in this
// workspace, so "phone" is Chromium with iPhone 13 emulation, not Safari.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { chromium, devices } from 'playwright';

import { repoRoot } from '../lib-env.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const base = args.base ?? 'http://127.0.0.1:18600';
const label = args.label ?? 'run';
const RUNS = Number(args.runs ?? 3);
const only = args.only ? new Set(args.only.split(',')) : null;
const FILM = args.film ?? 'big-buck-bunny';
const SERIES = args.series ?? 'northbound-signal';

const PROFILES = {
  desktop: {
    context: { viewport: { width: 1440, height: 900 } },
    cpu: 1,
    network: { latency: 20, downloadThroughput: (40e6 / 8) | 0, uploadThroughput: (10e6 / 8) | 0 },
  },
  phone: {
    context: { ...devices['iPhone 13'] },
    cpu: 4,
    network: { latency: 60, downloadThroughput: (9e6 / 8) | 0, uploadThroughput: (1.5e6 / 8) | 0 },
  },
};
const SEEN = { cookies: [], origins: [{ origin: base, localStorage: [{ name: 'milfStudios.introSeen', value: '1' }] }] };

// Page instrumentation: paint timings, the last deliberate input and the first video frame.
const INSTRUMENT = () => {
  const m = (window.__bench = { input: 0, inputs: 0, frame: 0, frameAt: 0, lcp: 0, fcp: 0, stalls: 0, waiting: 0 });
  const at = () => performance.timeOrigin + performance.now();
  for (const type of ['pointerdown', 'keydown']) {
    addEventListener(type, (e) => {
      if (type === 'keydown' && !['Enter', ' '].includes(e.key)) return;
      m.input = at();
      m.inputs++;
    }, true);
  }
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') m.fcp = e.startTime; }).observe({ type: 'paint', buffered: true });
  } catch {}
  const hook = (v) => {
    if (v.__bench) return;
    v.__bench = true;
    v.addEventListener('waiting', () => { if (m.frame) { m.stalls++; m.waiting = at(); } });
    v.addEventListener('playing', () => {
      const mark = () => { if (!m.frame) { m.frame = at(); m.frameAt = v.currentTime; } };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(mark); else mark();
    });
  };
  new MutationObserver(() => document.querySelectorAll('video').forEach(hook)).observe(document, { subtree: true, childList: true });
};

async function throttle(page, profile) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile.network });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  const traffic = { requests: 0, bytes: 0, cached: 0 };
  cdp.on('Network.responseReceived', (e) => {
    traffic.requests++;
    if (e.response.fromDiskCache || e.response.fromMemoryCache) traffic.cached++;
  });
  cdp.on('Network.loadingFinished', (e) => { traffic.bytes += e.encodedDataLength; });
  return { cdp, traffic };
}

async function newPage(browser, profile, { seen = true } = {}) {
  const ctx = await browser.newContext({ ...profile.context, storageState: seen ? SEEN : undefined });
  await ctx.addInitScript(INSTRUMENT);
  const page = await ctx.newPage();
  const t = await throttle(page, profile);
  return { ctx, page, ...t };
}

const bench = (page) => page.evaluate(() => ({ ...window.__bench, now: performance.timeOrigin + performance.now(), origin: performance.timeOrigin }));
const median = (xs) => {
  const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.floor((s.length - 1) / 2)]) : null;
};

/** Waits until the hero's image has loaded and the primary action is visible. */
async function heroReady(page) {
  await page.getByTestId('watch-now').waitFor({ state: 'visible', timeout: 60_000 });
  return page.evaluate(async () => {
    const img = document.querySelector('[data-testid="hero"] img');
    if (img && !img.complete) await new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource');
    const home = res.find((r) => r.name.includes('/api/catalog/home'));
    const imgRes = img && (res.find((r) => r.name === img.currentSrc) ?? res.find((r) => /backdrop-\d+\.jpg/.test(r.name)));
    return {
      heroImage: imgRes ? Math.round(imgRes.responseEnd) : null,
      ready: Math.round(performance.now()),
      domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
      homeApi: home ? Math.round(home.responseEnd - home.startTime) : null,
      homeApiEnd: home ? Math.round(home.responseEnd) : null,
      js: res.filter((r) => r.initiatorType === 'script' || r.name.endsWith('.js')).length,
    };
  });
}

/** Waits for the first rendered video frame after the last deliberate input. */
async function firstFrame(page, timeout = 60_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const m = await bench(page);
    if (m.frame) return { clickToFrame: Math.round(m.frame - m.input), at: m.frameAt, inputs: m.inputs };
    const status = await page.getByTestId('player').getAttribute('data-status').catch(() => null);
    if (status === 'error') return { error: await page.getByTestId('player-error').textContent().catch(() => 'error') };
    if (Date.now() > end) return { error: `no frame within ${timeout} ms (status ${status})` };
    await page.waitForTimeout(50);
  }
}

const video = (page) => page.evaluate(() => {
  const v = document.querySelector('video');
  return v ? { t: v.currentTime, paused: v.paused, readyState: v.readyState, buffered: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0, duration: v.duration } : null;
});
const progress = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('milf-studios:progress:v1') || '{}'));

// ---------------------------------------------------------------------------------------
const results = {
  label,
  base,
  startedAt: new Date().toISOString(),
  conditions: {
    commit: execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim(),
    dirty: execSync('git status --porcelain -- web server', { cwd: repoRoot }).toString().trim() !== '',
    build: 'production (npm run build; API serves dist/ with WEB_ROOT)',
    browser: `Chromium ${chromium.name()} (Playwright), headless`,
    host: `${cpus().length} vCPU ${cpus()[0].model}, ${Math.round(totalmem() / 1e9)} GB RAM, no cgroup CPU/memory limit`,
    profiles: Object.fromEntries(Object.entries(PROFILES).map(([k, p]) => [k, { viewport: p.context.viewport, cpuSlowdown: p.cpu, network: { rttMs: p.network.latency, downMbps: (p.network.downloadThroughput * 8) / 1e6, upMbps: (p.network.uploadThroughput * 8) / 1e6 } }])),
    runs: RUNS,
    note: 'WebKit is not installed in this workspace; phone = Chromium with iPhone 13 emulation.',
  },
  journeys: {},
};
const browser = await chromium.launch();
const run = (name) => !only || only.has(name);

for (const [pname, profile] of Object.entries(PROFILES)) {
  const J = (results.journeys[pname] = {});

  // --- Home: cold and warm --------------------------------------------------------------
  if (run('home')) {
    const cold = [];
    const warm = [];
    for (let i = 0; i < RUNS; i++) {
      const { ctx, page, traffic } = await newPage(browser, profile);
      await page.goto(base + '/');
      const r = await heroReady(page);
      await page.waitForTimeout(1500);
      const b = await bench(page);
      cold.push({ ...r, fcp: Math.round(b.fcp), lcp: Math.round(b.lcp), requests: traffic.requests, kB: Math.round(traffic.bytes / 1024) });
      // Warm: a later visit in the same browser (HTTP cache kept).
      const page2 = await ctx.newPage();
      const t2 = await throttle(page2, profile);
      await page2.goto(base + '/');
      const r2 = await heroReady(page2);
      await page2.waitForTimeout(1500);
      const b2 = await bench(page2);
      warm.push({ ...r2, fcp: Math.round(b2.fcp), lcp: Math.round(b2.lcp), requests: t2.traffic.requests, fromCache: t2.traffic.cached, kB: Math.round(t2.traffic.bytes / 1024) });
      await ctx.close();
    }
    const summarize = (xs) => Object.fromEntries(Object.keys(xs[0]).map((k) => [k, median(xs.map((x) => x[k]))]));
    J.home = { cold: summarize(cold), warm: summarize(warm), samples: { cold, warm } };
    console.log(pname, 'home', JSON.stringify(J.home.cold), JSON.stringify(J.home.warm));
  }

  // --- First visit: intro, then the featured film -------------------------------------
  if (run('intro')) {
    const natural = [];
    for (let i = 0; i < Math.min(RUNS, 2); i++) {
      const { ctx, page } = await newPage(browser, profile, { seen: false });
      const t0 = Date.now();
      await page.goto(base + '/');
      await page.getByTestId('intro').waitFor({ timeout: 20_000 });
      const shown = Date.now() - t0;
      await page.getByTestId('watch-now').waitFor({ state: 'attached', timeout: 60_000 });
      const appBehind = Date.now() - t0;
      await page.getByTestId('intro').waitFor({ state: 'detached', timeout: 30_000 });
      natural.push({ introShown: shown, appReadyBehindIntro: appBehind, introEnded: Date.now() - t0 });
      await ctx.close();
    }
    const skip = [];
    for (let i = 0; i < RUNS; i++) {
      const { ctx, page } = await newPage(browser, profile, { seen: false });
      await page.goto(base + '/');
      await page.getByTestId('intro').waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      const t = Date.now();
      await page.keyboard.press('Escape');
      await page.getByTestId('intro').waitFor({ state: 'detached', timeout: 10_000 });
      skip.push(Date.now() - t);
      await ctx.close();
    }
    J.intro = { natural: { introShown: median(natural.map((x) => x.introShown)), appReadyBehindIntro: median(natural.map((x) => x.appReadyBehindIntro)), introEnded: median(natural.map((x) => x.introEnded)) }, skipToGone: median(skip) };
    console.log(pname, 'intro', JSON.stringify(J.intro));
  }

  if (run('newVisitor')) {
    const xs = [];
    for (let i = 0; i < RUNS; i++) {
      const { ctx, page } = await newPage(browser, profile, { seen: false });
      await page.goto(base + '/');
      await page.getByTestId('intro').waitFor({ timeout: 20_000 });
      await page.keyboard.press('Escape');
      await page.getByTestId('intro').waitFor({ state: 'detached' });
      await heroReady(page);
      const hero = await page.getByTestId('hero').locator('h1').textContent();
      const kind = await page.getByTestId('watch-now').getAttribute('data-kind');
      const before = (await bench(page)).inputs;
      await page.getByTestId('watch-now').click();
      // A title page in between means a second deliberate action.
      if (!/\/watch\//.test(page.url())) {
        await page.waitForTimeout(200);
        if (!/\/watch\//.test(page.url())) await page.getByTestId('play-button').click();
      }
      const f = await firstFrame(page);
      xs.push({ hero, kind, actions: (f.inputs ?? 0) - before, ...f });
      await ctx.close();
    }
    J.newVisitor = { hero: xs[0].hero, kind: xs[0].kind, actions: xs[0].actions, clickToFrame: median(xs.map((x) => x.clickToFrame)), samples: xs };
    console.log(pname, 'newVisitor', JSON.stringify(J.newVisitor));
  }

  // --- Search -----------------------------------------------------------------------------
  if (run('search')) {
    const xs = [];
    for (let i = 0; i < RUNS; i++) {
      const { ctx, page } = await newPage(browser, profile);
      await page.goto(base + '/');
      await heroReady(page);
      const before = (await bench(page)).inputs;
      const icon = page.getByTestId('nav-search');
      if (pname === 'phone') await icon.tap(); else await icon.click();
      const input = page.getByTestId('header-search-input');
      await input.waitFor({ state: 'visible' });
      const focused = await input.evaluate((el) => el === document.activeElement);
      // Typing: a first word, a correction, then the real query.
      const perKey = [];
      for (const ch of 'bunny') {
        // Keystroke to results for that text on screen (includes the client debounce).
        const typed = (await input.inputValue()) + ch;
        const response = page.waitForResponse((r) => r.url().includes('/api/catalog/titles?') && new URL(r.url()).searchParams.get('q') === typed, { timeout: 15_000 }).catch(() => null);
        const t = Date.now();
        await page.keyboard.type(ch);
        await response;
        await page.waitForFunction(() => {
          const list = document.querySelector('[data-testid="header-search-results"]');
          return list && !list.classList.contains('is-stale');
        }, null, { timeout: 15_000, polling: 16 }).catch(() => null);
        perKey.push(Date.now() - t);
        await page.waitForTimeout(250);
      }
      const t = Date.now();
      const result = page.getByTestId('header-search-result').filter({ hasText: /Big Buck Bunny/ }).first();
      await result.waitFor({ state: 'visible', timeout: 15_000 });
      const lastKeyToResult = Date.now() - t;
      const count = await page.getByTestId('header-search-result').count();
      if (pname === 'phone') await result.tap(); else await result.click();
      await page.waitForURL(/\/(title|watch)\//);
      if (/\/title\//.test(page.url())) {
        const play = page.getByTestId('play-button');
        await play.waitFor({ state: 'visible' });
        if (pname === 'phone') await play.tap(); else await play.click();
      }
      const f = await firstFrame(page);
      xs.push({ focusedOnOpen: focused, perKey, lastKeyToResult, results: count, actions: (f.inputs ?? 0) - before, ...f });
      await ctx.close();
    }
    J.search = {
      focusedOnOpen: xs.every((x) => x.focusedOnOpen),
      keystrokeToResultsMedian: median(xs.flatMap((x) => x.perKey)),
      keystrokeToResultsMax: Math.max(...xs.flatMap((x) => x.perKey)),
      lastKeyToResult: median(xs.map((x) => x.lastKeyToResult)),
      actionsIncludingTyping: xs[0].actions,
      clickToFrame: median(xs.map((x) => x.clickToFrame)),
      samples: xs,
    };
    console.log(pname, 'search', JSON.stringify({ ...J.search, samples: undefined }));
  }

  // --- Returning viewer: real browser close and reopen ---------------------------------
  if (run('returning')) {
    const dir = mkdtempSync(join(tmpdir(), 'milf-bench-profile-'));
    const open = async () => {
      const ctx = await chromium.launchPersistentContext(dir, { ...profile.context });
      await ctx.addInitScript(INSTRUMENT);
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await throttle(page, profile);
      return { ctx, page };
    };
    const R = {};
    try {
      // First session: the film, watched to 7:00.
      let { ctx, page } = await open();
      await page.goto(base + '/');
      await page.getByTestId('intro').waitFor({ timeout: 20_000 }).then(() => page.keyboard.press('Escape')).catch(() => {});
      await page.goto(`${base}/watch/${FILM}`);
      await firstFrame(page);
      await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 420; });
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > 424 && !v.paused; }, null, { timeout: 60_000 });
      const left = (await video(page)).t;
      await ctx.close(); // Real close: pagehide, then the browser exits.
      ({ ctx, page } = await open());
      const t0 = Date.now();
      await page.goto(base + '/');
      await heroReady(page);
      const heroAfterReopen = Date.now() - t0;
      const hero = { heading: await page.getByTestId('hero').locator('h1').textContent(), action: (await page.getByTestId('watch-now').innerText()).replace(/\s+/g, ' ').trim() };
      const before = (await bench(page)).inputs;
      await page.getByTestId('watch-now').click();
      const f = await firstFrame(page);
      R.film = { leftAt: Math.round(left * 10) / 10, hero, heroAfterReopen, actions: (f.inputs ?? 0) - before, clickToFrame: f.clickToFrame, resumedAt: f.at != null ? Math.round(f.at * 10) / 10 : null, error: f.error };
      R.film.offBySeconds = R.film.resumedAt != null ? Math.round(Math.abs(R.film.resumedAt - left) * 10) / 10 : null;
      await ctx.close();

      // Series: finish episode 2 (play into the end credits), close, reopen.
      ({ ctx, page } = await open());
      await page.goto(`${base}/title/${SERIES}`);
      await page.getByTestId('episode-link').nth(1).click();
      await firstFrame(page);
      const ep2 = new URL(page.url()).searchParams.get('episode');
      await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = Math.max(0, v.duration - 6); });
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > v.duration - 3; }, null, { timeout: 30_000 });
      await page.waitForTimeout(500);
      await ctx.close();
      ({ ctx, page } = await open());
      await page.goto(base + '/');
      await heroReady(page);
      const sHero = { heading: await page.getByTestId('hero').locator('h1').textContent(), action: (await page.getByTestId('watch-now').innerText()).replace(/\s+/g, ' ').trim(), kind: await page.getByTestId('watch-now').getAttribute('data-kind'), href: await page.getByTestId('watch-now').getAttribute('href') };
      const cw = await page.getByTestId('continue-card').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
      R.seriesFinished = { finished: ep2, hero: sHero, continueWatching: cw, expected: 'next episode (S1:E3) offered with one action' };
      await ctx.close();

      // Stale tab: tab A plays the film, tab B then plays the series; A closes last.
      ({ ctx, page } = await open());
      const a = page;
      await a.goto(`${base}/watch/${FILM}`);
      await firstFrame(a);
      await a.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 100; });
      await a.waitForTimeout(3000);
      await a.evaluate(() => document.querySelector('video').pause());
      const b = await ctx.newPage();
      await throttle(b, profile);
      await b.goto(`${base}/title/${SERIES}`);
      await b.getByTestId('episode-link').first().click();
      await firstFrame(b);
      await b.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 30; });
      await b.waitForTimeout(3000);
      const newest = new URL(b.url()).searchParams.get('episode');
      await b.close();
      await a.close({ runBeforeUnload: true }); // The older tab closes last.
      await ctx.close();
      ({ ctx, page } = await open());
      await page.goto(base + '/');
      await heroReady(page);
      const href = await page.getByTestId('watch-now').getAttribute('href');
      R.staleTab = { newestWatched: newest, heroHref: href, correct: href?.includes(newest ?? '###') ?? false };
      await ctx.close();
    } catch (e) {
      R.error = String(e).slice(0, 400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    J.returning = R;
    console.log(pname, 'returning', JSON.stringify(R));
  }

  // --- Interrupted viewer -----------------------------------------------------------------
  if (run('interrupt')) {
    const out = {};
    for (const [name, path] of [['mp4', `/watch/${FILM}`], ['hls', '/watch/the-glass-harbor']]) {
      const { ctx, page, cdp } = await newPage(browser, profile);
      try {
        await page.goto(base + path);
        const f = await firstFrame(page);
        if (f.error) throw new Error(f.error);
        await page.waitForTimeout(3000);
        const s0 = await video(page);
        await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await ctx.setOffline(true);
        // Jump past what is buffered, so the player must fetch while offline.
        await page.evaluate((to) => { document.querySelector('video').currentTime = to; }, Math.min(s0.buffered + 30, (s0.duration || 120) - 20));
        await page.waitForTimeout(10_000);
        const during = await page.getByTestId('player').getAttribute('data-status');
        const errorText = await page.getByTestId('player-error').textContent().catch(() => null);
        await ctx.setOffline(false);
        await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile.network });
        const back = Date.now();
        const t1 = (await video(page)).t;
        let recovered = null;
        for (let w = 0; w < 30_000; w += 250) {
          const v = await video(page);
          if (v && !v.paused && v.t > t1 + 1) { recovered = Date.now() - back; break; }
          await page.waitForTimeout(250);
        }
        const status = await page.getByTestId('player').getAttribute('data-status');
        out[name] = { statusWhileOffline: during, messageWhileOffline: errorText?.trim() ?? null, recoveredWithoutActionMs: recovered, statusAfter: status, stalls: (await bench(page)).stalls };
      } catch (e) {
        out[name] = { error: String(e).slice(0, 300) };
      }
      await ctx.close();
    }
    J.interrupt = out;
    console.log(pname, 'interrupt', JSON.stringify(out));
  }
}
await browser.close();
results.finishedAt = new Date().toISOString();
mkdirSync(join(repoRoot, 'test-results'), { recursive: true });
const file = join(repoRoot, 'test-results', `journeys-${label}.json`);
writeFileSync(file, JSON.stringify(results, null, 2));
console.log('wrote', file);
