import { expect, test } from '@playwright/test';

import { videoTime, waitForPlayback } from './helpers';

test.describe('Playback', () => {
  test('home → Watch Now plays the featured movie and time advances', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('watch-now').click();
    await expect(page).toHaveURL(/\/watch\/the-glass-harbor$/);
    const first = await waitForPlayback(page, 1);
    await page.waitForTimeout(2000);
    const later = await videoTime(page);
    expect(later - first).toBeGreaterThan(1.5);
    await expect(page.getByTestId('player')).toHaveAttribute('data-engine', /native-hls|hls\.js/);
    await expect(page.getByTestId('player')).toHaveAttribute('data-status', 'playing');
  });

  test('hls.js is downloaded on demand and plays the HLS stream', async ({ page }) => {
    const hlsChunks: string[] = [];
    page.on('request', (request) => {
      if (/\/assets\/hls[^/]*\.js$/.test(request.url())) hlsChunks.push(request.url());
    });
    await page.goto('/');
    await expect(page.getByTestId('hero')).toBeVisible();
    expect(hlsChunks).toHaveLength(0);
    await page.goto('/watch/the-glass-harbor?engine=hls.js');
    await waitForPlayback(page, 2);
    await expect(page.getByTestId('player')).toHaveAttribute('data-engine', 'hls.js');
    expect(hlsChunks.length).toBeGreaterThan(0);
  });

  test('MP4 playback works for titles without HLS', async ({ page }) => {
    await page.goto('/watch/midnight-orchard');
    await waitForPlayback(page, 2);
    await expect(page.getByTestId('player')).toHaveAttribute('data-engine', 'mp4');
  });

  test('English captions are available and can be turned off', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor');
    await waitForPlayback(page, 1);
    const track = await page.evaluate(() => {
      const t = document.querySelector('video')!.textTracks[0];
      return { kind: t.kind, language: t.language, label: t.label, mode: t.mode };
    });
    expect(track).toEqual({ kind: 'captions', language: 'en-US', label: 'English', mode: 'showing' });
    await page.getByTestId('captions-toggle').click();
    await expect(page.getByTestId('captions-toggle')).toHaveText('Captions Off');
    expect(await page.evaluate(() => document.querySelector('video')!.textTracks[0].mode)).toBe('hidden');
  });

  test('fullscreen toggles the player', async ({ page }) => {
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 0.5);
    await page.getByTestId('fullscreen-toggle').click();
    await expect(page.getByTestId('fullscreen-toggle')).toHaveText('Exit Fullscreen');
    expect(await page.evaluate(() => document.fullscreenElement?.getAttribute('data-testid'))).toBe('player');
    await page.getByTestId('fullscreen-toggle').click();
    await expect(page.getByTestId('fullscreen-toggle')).toHaveText('Fullscreen');
  });

  test('resumes where the viewer left off and shows Continue Watching', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor');
    await waitForPlayback(page, 7);
    await page.evaluate(() => document.querySelector('video')!.pause());
    const leftAt = await videoTime(page);
    await page.goto('/');
    const card = page.getByTestId('row-continue-watching').getByTestId('continue-card');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('The Glass Harbor');
    await card.click();
    await expect(page.getByTestId('resume-notice')).toContainText('Resumed at 0:0');
    const resumed = await waitForPlayback(page, leftAt - 1);
    expect(resumed).toBeGreaterThanOrEqual(leftAt - 1);
    // Progress survives a full reload because it is stored on the device.
    await page.reload();
    await expect(page.getByTestId('resume-notice')).toBeVisible();
  });

  test('changing episodes from the title page', async ({ page }) => {
    await page.goto('/title/northbound-signal');
    await page.getByTestId('episode-link').nth(1).click();
    await expect(page).toHaveURL(/episode=northbound-signal-s01e02/);
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    await waitForPlayback(page, 1);
    await page.getByRole('link', { name: 'Back to title details' }).click();
    await page.getByTestId('episode-link').first().click();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E1 Static on the Line');
    await waitForPlayback(page, 1);
  });

  test('next episode button and up-next after an episode ends', async ({ page }) => {
    await page.goto('/watch/northbound-signal?episode=northbound-signal-s01e01');
    await waitForPlayback(page, 0.5);
    await expect(page.getByTestId('next-episode')).toHaveCount(0);
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = v.duration - 3;
    });
    await expect(page.getByTestId('next-episode')).toBeVisible();
    await expect(page.getByTestId('up-next')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('up-next')).toContainText('S1:E2 The Relay Tower');
    await page.getByTestId('play-next-now').click();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    await waitForPlayback(page, 1);
    // The last episode has no next episode.
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = v.duration - 3;
    });
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('next-episode')).toHaveCount(0);
  });

  test('Try Again recovers after a playback error', async ({ page }) => {
    await page.route('**/media/library/midnight-orchard/video.mp4', (route) => route.abort('connectionreset'));
    await page.goto('/watch/midnight-orchard');
    await expect(page.getByTestId('player-error')).toBeVisible();
    await expect(page.getByTestId('player-error')).toContainText('Something went wrong');
    await page.unroute('**/media/library/midnight-orchard/video.mp4');
    await page.getByTestId('try-again').click();
    await expect(page.getByTestId('player-error')).toHaveCount(0);
    await waitForPlayback(page, 1);
  });
});
