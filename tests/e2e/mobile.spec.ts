import { expect, test, type Page } from '@playwright/test';

import { enterPassword, letterCenter, MODERATOR_PASSWORD, noHorizontalScroll, OWNER_PASSWORD, waitForPlayback } from './helpers';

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

  test('double-tap on F opens Private Access; owner and moderator panels work by touch', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await doubleTap(page, f.x, f.y);
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
    await enterPassword(page, MODERATOR_PASSWORD);
    await expect(page.getByTestId('moderator-panel')).toBeVisible();
    await noHorizontalScroll(page);
    await page.getByTestId('incident-filter-all').tap();
    await expect(page.getByTestId('incident-filter-all')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('sign-out').tap();
    await expect(page).toHaveURL(/\/$/);

    const f2 = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await doubleTap(page, f2.x, f2.y);
    await enterPassword(page, OWNER_PASSWORD);
    await expect(page.getByTestId('owner-panel')).toBeVisible();
    for (const tab of ['analytics', 'reports', 'catalog', 'activity']) {
      await page.getByTestId(`owner-tab-${tab}`).tap();
      await page.waitForTimeout(300);
      await noHorizontalScroll(page);
    }
    await page.getByTestId('sign-out').tap();
  });

  test('a single tap on F does nothing', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.touchscreen.tap(f.x, f.y);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
  });

  test('two slow taps on F do not count as a double-tap', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await doubleTap(page, f.x, f.y, 700);
    await page.waitForTimeout(500);
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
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
      await expect(page.getByTestId('private-access-dialog'), `${selector} #${index}`).toHaveCount(0);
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
    const track = page.getByTestId('row-films').locator('.row__track');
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
    await page.getByTestId('row-series').getByTestId('poster-card').first().tap();
    await expect(page).toHaveURL(/\/title\/northbound-signal$/);
    await page.getByTestId('play-button').tap();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E1 Static on the Line');
    await waitForPlayback(page, 1);
    // Video first: the player sits at the top, full width, with nothing above it.
    const stage = (await page.locator('.watch__stage').boundingBox())!;
    expect(stage.y).toBeLessThanOrEqual(1);
    expect(stage.width).toBeGreaterThanOrEqual(389);
    // Every control fits inside the screen.
    const bar = (await page.locator('.player__bar').boundingBox())!;
    for (const button of await page.locator('.player__bar > *:visible').all()) {
      const b = (await button.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
    }
    // Regression: captions were drawn under the control bar on a phone. While the
    // controls are shown (always when paused), cues sit above the bar.
    await page.evaluate(() => document.querySelector('video')!.pause());
    await expect
      .poll(() =>
        page.evaluate(() => {
          const track = Array.from(document.querySelector('video')!.textTracks).find((t) => t.mode === 'showing');
          const cue = track?.cues?.[0] as VTTCue | undefined;
          return cue ? { line: cue.line, snap: cue.snapToLines } : null;
        }),
      )
      .toMatchObject({ snap: false });
    const cueLine = await page.evaluate(() => {
      const track = Array.from(document.querySelector('video')!.textTracks).find((t) => t.mode === 'showing')!;
      return (track.cues![0] as VTTCue).line as number;
    });
    const video = (await page.locator('video').boundingBox())!;
    const controls = (await page.getByTestId('player-controls').boundingBox())!;
    expect(video.y + (video.height * cueLine) / 100).toBeLessThanOrEqual(controls.y + 1);
    // Next episode by touch changes the media.
    const firstSrc = await page.evaluate(() => document.querySelector('video')!.currentSrc);
    await page.getByTestId('watch-next').tap();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    await waitForPlayback(page, 1);
    expect(await page.evaluate(() => document.querySelector('video')!.currentSrc)).not.toBe(firstSrc);
  });

  test('journey: home → search → movie → play by touch, no horizontal scroll at 390 px', async ({ page }) => {
    await page.goto('/');
    await noHorizontalScroll(page);
    await page.getByTestId('nav-search').tap();
    await expect(page.getByTestId('header-search-input')).toBeFocused();
    await page.getByTestId('header-search-input').fill('lanterns');
    await expect(page.getByTestId('header-search-result')).toHaveCount(1);
    await noHorizontalScroll(page);
    await page.getByTestId('header-search-result').tap();
    await expect(page.getByTestId('title-page')).toBeVisible();
    await noHorizontalScroll(page);
    await page.getByTestId('play-button').tap();
    await waitForPlayback(page, 1);
    await noHorizontalScroll(page);
    // The masthead navigation stays in reach at 390 px.
    await page.goto('/');
    await expect(page.getByTestId('masthead')).not.toHaveAttribute('data-hidden');
    await expect(page.getByTestId('nav-films')).toBeVisible();
    await expect(page.getByTestId('nav-series')).toBeVisible();
  });
});
