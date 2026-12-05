import { expect, test, type Page } from '@playwright/test';

import { letterCenter, waitForPlayback } from './helpers';

// Runs in the "mobile-touch-emulated" project: iPhone 13 viewport, touch events, and a
// mobile user agent (on Chromium unless MOBILE_BROWSER=webkit and WebKit is installed).

async function doubleTap(page: Page, x: number, y: number, gapMs = 120) {
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(gapMs);
  await page.touchscreen.tap(x, y);
}

test.describe('Touch (emulated mobile)', () => {
  test('page zoom stays enabled', async ({ page }) => {
    await page.goto('/');
    const viewport = await page.getAttribute('meta[name=viewport]', 'content');
    expect(viewport).not.toMatch(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?![.\d])/);
    // Double-tap zoom is disabled only on the F.
    expect(await page.$eval('[data-testid=wordmark-f]', (el) => getComputedStyle(el).touchAction)).toBe('manipulation');
    expect(await page.$eval('body', (el) => getComputedStyle(el).touchAction)).toBe('auto');
  });

  test('double-tap on F opens the admin area', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await doubleTap(page, f.x, f.y);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId('admin-signin')).toBeVisible();
  });

  test('a single tap on F does nothing', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.touchscreen.tap(f.x, f.y);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/\/browse$/);
  });

  test('two slow taps on F do not count as a double-tap', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await doubleTap(page, f.x, f.y, 700);
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/browse$/);
  });

  test('double-tapping M, I, L, or Studios never opens the admin area', async ({ page }) => {
    for (const [selector, index] of [
      ['[data-testid=wordmark-mil]', 0],
      ['[data-testid=wordmark-mil]', 1],
      ['[data-testid=wordmark-mil]', 2],
      ['[data-testid=wordmark-studios]', 0],
      ['[data-testid=wordmark-studios]', 4],
    ] as const) {
      await page.goto('/browse');
      const p = await letterCenter(page, selector, index);
      await doubleTap(page, p.x, p.y);
      await page.waitForTimeout(500);
      await expect(page, `${selector} #${index}`).not.toHaveURL(/\/admin/);
    }
  });

  test('the F touch target does not overlap neighboring letters', async ({ page }) => {
    await page.goto('/');
    const f = await page.getByTestId('wordmark-f').boundingBox();
    const l = await letterCenter(page, '[data-testid=wordmark-mil]', 2);
    const s = await letterCenter(page, '[data-testid=wordmark-studios]', 0);
    expect(f).not.toBeNull();
    expect(l.x + l.width / 2).toBeLessThanOrEqual(f!.x + 0.5);
    expect(s.x - s.width / 2).toBeGreaterThanOrEqual(f!.x + f!.width - 0.5);
  });

  test('rows scroll horizontally with a swipe', async ({ page }) => {
    await page.goto('/');
    const track = page.getByTestId('row-movies').locator('.row__track');
    await track.scrollIntoViewIfNeeded();
    await expect(track).toBeVisible();
    const box = (await track.boundingBox())!;
    // Drag a finger from right to left with raw touch events (Chrome DevTools Protocol).
    const session = await page.context().newCDPSession(page);
    const y = Math.round(box.y + box.height / 2);
    const startX = Math.round(box.x + box.width * 0.8);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] });
    for (let i = 1; i <= 10; i++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX - i * 20, y }] });
      await page.waitForTimeout(16);
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => track.evaluate((el) => el.scrollLeft)).toBeGreaterThan(20);
  });

  test('tap to open a title and play it', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('row-tv-shows').getByTestId('poster-card').first().tap();
    await expect(page).toHaveURL(/\/title\/northbound-signal$/);
    await page.getByTestId('play-button').tap();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E1 Static on the Line');
    const tapToPlay = page.getByTestId('tap-to-play');
    if (await tapToPlay.isVisible().catch(() => false)) await tapToPlay.tap();
    await waitForPlayback(page, 1);
  });
});
