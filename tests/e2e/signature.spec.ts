import { expect, test, type Page } from '@playwright/test';

import { noHorizontalScroll } from './helpers';

// The recurring lower-left studio signature (web/src/lib/signature.ts,
// web/src/components/StudioSignature.tsx). Time is driven by Playwright's fake clock, and
// Math.random is pinned to 0.5, so the delays are exact:
//   first wait 60 + 0.5 × 30 = 75 s; later waits 5 + 0.5 × 3 = 6.5 min.
const FIRST_WAIT = 75_000;
const NEXT_WAIT = 390_000;
const TYPING = ('Developed by Lucas'.length + 'Special credits to MILF Community'.length) * 55 + 650; // 3 405 ms
const HOLD = 120_000;

const sig = (page: Page) => page.getByTestId('studio-signature');
const attr = (page: Page, name: string) => sig(page).getAttribute(name);
const remaining = async (page: Page) => Number(await attr(page, 'data-remaining'));

async function setup(page: Page, path = '/') {
  await page.addInitScript(() => {
    Math.random = () => 0.5;
  });
  await page.clock.install();
  await page.goto(path);
  await expect(sig(page)).toHaveCount(1);
}

/** Advances eligible browsing time, as a visitor would spend it. */
async function browse(page: Page, ms: number) {
  await page.clock.runFor(ms);
}

/** Advances in 100 ms steps until the signature reaches `phase`; returns the time used. */
async function until(page: Page, phase: string, limit: number) {
  for (let used = 0; used <= limit; used += 100) {
    if ((await attr(page, 'data-phase')) === phase) return used;
    await page.clock.runFor(100);
  }
  throw new Error(`phase ${phase} not reached within ${limit} ms (now ${await attr(page, 'data-phase')})`);
}

test.describe('Studio signature', () => {
  test('full cycle: waits, types both lines, holds two minutes, fades in 400 ms, then waits again', async ({ page }) => {
    await setup(page);
    await expect(sig(page)).toHaveAttribute('aria-hidden', 'true');
    expect(await sig(page).evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
    expect(await sig(page).evaluate((el) => getComputedStyle(el).position)).toBe('fixed');

    await browse(page, FIRST_WAIT - 2_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'off');
    await expect(sig(page)).toHaveAttribute('data-phase', 'waiting');

    // Typing starts: the first line appears letter by letter with a soft cursor.
    await browse(page, 2_000 + 600);
    await expect(sig(page)).toHaveAttribute('data-phase', 'typing');
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    const partial = await page.locator('.studio-signature__line--1 .studio-signature__text').textContent();
    expect(partial!.length).toBeGreaterThan(0);
    expect('Developed by Lucas'.startsWith(partial!)).toBe(true);
    expect(partial!.length).toBeLessThan('Developed by Lucas'.length);
    await expect(page.locator('.studio-signature__cursor')).toHaveCount(1);
    await expect(page.locator('.studio-signature__line--2 .studio-signature__text')).toHaveText('');

    // Then the second line; the cursor disappears when typing finishes.
    await browse(page, TYPING);
    await expect(sig(page)).toHaveAttribute('data-phase', 'holding');
    await expect(page.locator('.studio-signature__line--1 .studio-signature__text')).toHaveText('Developed by Lucas');
    await expect(page.locator('.studio-signature__line--2 .studio-signature__text')).toHaveText('Special credits to MILF Community');
    await expect(page.locator('.studio-signature__cursor')).toHaveCount(0);

    // Held for two minutes (within one scheduler tick).
    await browse(page, HOLD - 2_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    const held = HOLD - 2_000 + (await until(page, 'fading', 4_000));
    expect(Math.abs(held - HOLD)).toBeLessThanOrEqual(1_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'fading');
    expect(await sig(page).evaluate((el) => getComputedStyle(el).transitionDuration)).toContain('0.4s');

    // After the 400 ms fade a new random wait (5-8 min) begins.
    const fade = await until(page, 'waiting', 2_000);
    expect(fade).toBeLessThanOrEqual(1_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'off');
    await expect(sig(page)).toHaveAttribute('data-cycle', '1');
    const next = await remaining(page);
    expect(next).toBeGreaterThan(NEXT_WAIT - 1_500);
    expect(next).toBeLessThanOrEqual(NEXT_WAIT);

    // The second appearance comes after that wait, not before.
    await browse(page, NEXT_WAIT - 5_000);
    await expect(sig(page)).toHaveAttribute('data-phase', 'waiting');
    await browse(page, 6_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
  });

  test('pauses for a hidden tab, open search and a dialog, and never fires missed cycles at once', async ({ page }) => {
    await setup(page);
    await browse(page, 30_000);
    const before = await remaining(page);

    // Hidden tab: the clock stops.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await browse(page, 20 * 60_000);
    await expect(sig(page)).toHaveAttribute('data-blocked', 'hidden-tab');
    expect(Math.abs((await remaining(page)) - before)).toBeLessThanOrEqual(1_000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await browse(page, 1_000);
    await expect(sig(page)).not.toHaveAttribute('data-blocked', /.+/);
    // Coming back resumes where it was: no burst of appearances.
    await expect(sig(page)).toHaveAttribute('data-cycle', '0');
    await expect(sig(page)).toHaveAttribute('data-phase', 'waiting');

    // Active search pauses it too.
    await page.getByTestId('nav-search').click();
    await browse(page, 1_000);
    await expect(sig(page)).toHaveAttribute('data-blocked', 'search');
    const duringSearch = await remaining(page);
    await browse(page, 5 * 60_000);
    expect(Math.abs((await remaining(page)) - duringSearch)).toBeLessThanOrEqual(1_000);
    await page.keyboard.press('Escape');
    await browse(page, 1_000);
    await expect(sig(page)).not.toHaveAttribute('data-blocked', /.+/);

    // An open dialog (Private Access) pauses it.
    const f = await page.getByTestId('wordmark-f').boundingBox();
    await page.mouse.dblclick(f!.x + f!.width / 2, f!.y + f!.height / 2);
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
    await browse(page, 1_000);
    await expect(sig(page)).toHaveAttribute('data-blocked', 'dialog');
    await page.keyboard.press('Escape');
    await browse(page, 1_000);
    await expect(sig(page)).not.toHaveAttribute('data-blocked', /.+/);
  });

  test('one instance across route changes; the clock keeps running; playback hides it at once', async ({ page }) => {
    await setup(page);
    await browse(page, 40_000);
    const start = await remaining(page);
    for (const [link, url] of [
      ['nav-films', /type=movie/],
      ['nav-series', /type=series/],
      ['nav-films', /type=movie/],
    ] as const) {
      await page.getByTestId(link).click();
      await expect(page).toHaveURL(url);
      await browse(page, 2_000);
    }
    // Client navigation never restarts the scheduler: the 6 s spent above were counted.
    await expect(sig(page)).toHaveCount(1);
    const after = await remaining(page);
    expect(start - after).toBeGreaterThanOrEqual(5_000);
    expect(start - after).toBeLessThanOrEqual(7_000);
    await page.goto('/title/the-glass-harbor'); // A full reload starts a fresh visit...
    await expect(sig(page)).toHaveCount(1);
    await page.getByTestId('nav-series').click(); // ...and client navigation keeps it.
    await expect(sig(page)).toHaveCount(1);
    await expect(page.locator('.studio-signature')).toHaveCount(1);
    expect(start).toBeLessThan(FIRST_WAIT);

    // Let it appear (home is long, so the footer credits are out of view), then start
    // playback: it disappears immediately and the clock stops.
    await page.goto('/');
    await browse(page, FIRST_WAIT + 1_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    await page.getByTestId('watch-now').click();
    await expect(page).toHaveURL(/\/watch\//);
    await browse(page, 600);
    await expect(sig(page)).toHaveAttribute('data-state', 'off');
    await expect(sig(page)).toHaveAttribute('data-blocked', /player|playback/);
    await expect(page.locator('.studio-signature')).toHaveCount(1);
  });

  test('steps aside when the footer credits are in view, and stays off private panels', async ({ page }) => {
    await setup(page);
    await browse(page, FIRST_WAIT + TYPING + 1_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    await page.getByTestId('footer-community').scrollIntoViewIfNeeded();
    await browse(page, 300);
    await expect(sig(page)).toHaveAttribute('data-footer', 'true');
    await expect(sig(page)).toHaveAttribute('data-state', 'off');
    await page.evaluate(() => window.scrollTo(0, 0));
    await browse(page, 300);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    await noHorizontalScroll(page);

    await page.goto('/owner');
    await browse(page, 10 * 60_000);
    await expect(page.locator('.studio-signature[data-state="on"]')).toHaveCount(0);
  });

  test('reduced motion shows the complete lines without typing', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setup(page);
    await browse(page, FIRST_WAIT + 600);
    await expect(sig(page)).toHaveAttribute('data-phase', 'holding');
    await expect(page.locator('.studio-signature__line--2 .studio-signature__text')).toHaveText('Special credits to MILF Community');
    await expect(page.locator('.studio-signature__cursor')).toHaveCount(0);
  });

  test('fits on a 320 px phone above the title page action dock, inside the safe area', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await setup(page, '/title/the-glass-harbor');
    await browse(page, FIRST_WAIT + TYPING + 1_000);
    await expect(sig(page)).toHaveAttribute('data-state', 'on');
    const box = (await sig(page).boundingBox())!;
    const dock = (await page.getByTestId('title-actions').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(dock.y);
    // Taps reach what is underneath.
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid=studio-signature]') === null, [box.x + 10, box.y + 10]);
    expect(hit).toBe(true);
    await noHorizontalScroll(page);
  });
});
