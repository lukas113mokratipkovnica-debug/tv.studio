import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { clickControl, MEDIA_ROOT, OWNER_PASSWORD, REMOTE_ORIGIN, signInApi, videoTime, waitForPlayback } from './helpers';

const status = (page: Page) => page.getByTestId('player').getAttribute('data-status');

test.describe('Playback', () => {
  test('home → Watch Now plays the featured movie and time advances', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('watch-now').click();
    await expect(page).toHaveURL(/\/watch\/the-glass-harbor$/);
    const first = await waitForPlayback(page, 1);
    await page.waitForTimeout(2000);
    expect((await videoTime(page)) - first).toBeGreaterThan(1.5);
    await expect(page.getByTestId('player')).toHaveAttribute('data-engine', /native-hls|hls\.js/);
    await expect(page.getByTestId('player')).toHaveAttribute('data-status', 'playing');
  });

  test('the player runs under the Content Security Policy without violations', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
    });
    const response = await page.goto('/watch/the-glass-harbor?engine=hls.js');
    const csp = response!.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(`media-src 'self' blob: ${REMOTE_ORIGIN}`);
    expect(response!.headers()['x-frame-options']).toBe('DENY');
    await waitForPlayback(page, 2);
    // Captions load under the policy too.
    await expect.poll(() => page.evaluate(() => document.querySelector('video')!.textTracks[0]?.cues?.length ?? 0)).toBeGreaterThan(0);
    expect(violations).toEqual([]);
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

  test('seek, pause, and resume with the custom controls', async ({ page }) => {
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 1);
    await clickControl(page, 'play-pause');
    await expect.poll(() => status(page)).toBe('paused');
    const pausedAt = await videoTime(page);
    await page.waitForTimeout(800);
    expect(await videoTime(page)).toBeCloseTo(pausedAt, 1);
    await page.getByTestId('seek').fill('20');
    await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(19.5);
    await clickControl(page, 'play-pause');
    await waitForPlayback(page, 20.5);
    // Keyboard: arrows seek 10 s.
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
    const before = await videoTime(page);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => videoTime(page)).toBeLessThan(before - 5);
  });

  test('captions show cues and can be switched off and on', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor');
    await waitForPlayback(page, 1);
    const track = () =>
      page.evaluate(() => {
        const t = document.querySelector('video')!.textTracks[0];
        return { kind: t.kind, language: t.language, label: t.label, mode: t.mode, cues: t.cues?.length ?? 0 };
      });
    await expect.poll(async () => (await track()).mode).toBe('showing');
    expect(await track()).toMatchObject({ kind: 'captions', language: 'en-US', label: 'English' });
    await expect.poll(async () => (await track()).cues).toBeGreaterThan(0);
    await clickControl(page, 'captions-toggle');
    await page.getByRole('menuitemradio', { name: 'Off' }).click();
    await expect(page.getByTestId('captions-toggle')).toHaveAttribute('data-captions', 'off');
    expect((await track()).mode).toBe('disabled');
    // The choice is remembered for the next video.
    await page.goto('/watch/paper-lanterns');
    await expect(page.getByTestId('captions-toggle')).toHaveAttribute('data-captions', 'off');
    await clickControl(page, 'captions-toggle');
    await page.getByTestId('captions-en-US').click();
    await expect(page.getByTestId('captions-toggle')).toHaveAttribute('data-captions', 'en-US');
  });

  test('fullscreen toggles the player', async ({ page }) => {
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 0.5);
    await clickControl(page, 'fullscreen-toggle');
    await expect(page.getByTestId('fullscreen-toggle')).toHaveAttribute('aria-label', 'Exit full screen');
    expect(await page.evaluate(() => document.fullscreenElement?.getAttribute('data-testid'))).toBe('player');
    await clickControl(page, 'fullscreen-toggle');
    await expect(page.getByTestId('fullscreen-toggle')).toHaveAttribute('aria-label', 'Full screen');
  });

  test('resumes where the viewer left off from Continue Watching, after a refresh too', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor');
    await waitForPlayback(page, 7);
    await clickControl(page, 'play-pause');
    const leftAt = await videoTime(page);
    await page.goto('/');
    // The most recent title is the resume stage at the top (Continue Watching lists older ones).
    const hero = page.getByTestId('hero');
    await expect(hero).toContainText('The Glass Harbor');
    await expect(hero).toContainText(/Stopped at 0:0\d of /);
    await expect(page.getByTestId('row-continue-watching')).toHaveCount(0);
    await expect(page.getByTestId('watch-now')).toHaveText(/Resume/);
    await page.getByTestId('watch-now').click();
    await expect(page.getByTestId('resume-notice')).toContainText('Resumed at 0:0');
    const resumed = await waitForPlayback(page, leftAt - 1);
    expect(resumed).toBeGreaterThanOrEqual(leftAt - 1);
    await page.reload();
    await expect(page.getByTestId('resume-notice')).toBeVisible();
    // After watching something else, the older title moves to the Continue Watching
    // row, where it can be removed.
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 2);
    await clickControl(page, 'play-pause');
    await page.goto('/');
    await expect(page.getByTestId('hero')).toContainText('Paper Lanterns');
    const card = page.getByTestId('row-continue-watching').getByTestId('continue-card');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('The Glass Harbor');
    await card.getByRole('button', { name: /Remove The Glass Harbor/ }).click();
    await expect(page.getByTestId('row-continue-watching')).toHaveCount(0);
  });

  test('journey: TV show → season → episode → next episode changes the media', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('row-series').getByTestId('poster-card').first().click();
    await expect(page).toHaveURL(/\/title\/northbound-signal$/);
    await page.getByTestId('episode-link').first().click();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E1 Static on the Line');
    await waitForPlayback(page, 1);
    const firstSrc = await page.evaluate(() => document.querySelector('video')!.currentSrc);
    await page.getByTestId('watch-next').click();
    await expect(page).toHaveURL(/episode=northbound-signal-s01e02/);
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    await waitForPlayback(page, 1);
    const secondSrc = await page.evaluate(() => document.querySelector('video')!.currentSrc);
    expect(secondSrc).not.toBe(firstSrc);
    expect(secondSrc).toContain('s01e02');
    // Previous goes back; Back from the player returns to the title page.
    await page.getByTestId('watch-previous').click();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E1 Static on the Line');
    await waitForPlayback(page, 6); // Positions under 5 seconds are not worth resuming.
    await page.getByTestId('player-back').click();
    await expect(page).toHaveURL(/\/title\/northbound-signal$/);
    // Returning later: the title page offers to resume the right episode.
    await expect(page.getByTestId('play-button')).toHaveText(/Resume S1:E1/);
  });

  test('up-next after an episode ends, and the title page then offers the next episode', async ({ page }) => {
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
    await page.goto('/title/northbound-signal');
    await expect(page.getByTestId('play-button')).toHaveText(/Play Next Episode\s*S1:E2/);
    await page.getByTestId('play-button').click();
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    await waitForPlayback(page, 1);
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = v.duration - 3;
    });
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('next-episode')).toHaveCount(0);
  });

  test('regression: a missing source says it could not be loaded (not "format not supported"), and Try Again recovers', async ({ page }) => {
    await page.route('**/media/library/midnight-orchard/video.mp4', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/watch/midnight-orchard');
    const error = page.getByTestId('player-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('The video source could not be loaded');
    await expect(error).not.toContainText(/format/i);
    await expect(error).toHaveAttribute('data-code', 'media_source');
    await page.unroute('**/media/library/midnight-orchard/video.mp4');
    await page.getByTestId('try-again').click();
    await expect(error).toHaveCount(0);
    await waitForPlayback(page, 1);
  });

  test('regression: media lost mid-playback is reported as stalled instead of freezing', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor?engine=hls.js&stall=4000');
    await waitForPlayback(page, 1);
    // Every further segment request now hangs.
    await page.route('**/hls/**/*.ts', () => undefined);
    await page.route('**/hls/*.ts', () => undefined);
    await expect(page.getByTestId('player-error')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('player-error')).toHaveAttribute('data-code', /stalled|hls_networkError/);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const lostAt = await videoTime(page);
    await page.getByTestId('try-again').click();
    const resumed = await waitForPlayback(page, Math.max(0, lostAt - 1), 30_000);
    expect(resumed).toBeGreaterThan(Math.max(0, lostAt - 2));
  });

  test('unavailable title and broken links recover with clear actions', async ({ page }) => {
    await page.goto('/watch/no-such-title');
    await expect(page.getByText('This video is not available.')).toBeVisible();
    await page.getByRole('link', { name: 'Go Home' }).click();
    await expect(page.getByTestId('hero')).toBeVisible();
    // A failing API call offers Try Again.
    await page.route('**/api/playback/paper-lanterns*', (route) => route.abort('connectionreset'));
    await page.goto('/watch/paper-lanterns');
    await expect(page.getByTestId('retry')).toBeVisible();
    await page.unroute('**/api/playback/paper-lanterns*');
    await page.getByTestId('retry').click();
    await waitForPlayback(page, 0.5);
  });

  test('owner-assigned remote HTTPS source plays first, under the CSP, with fallback when it is down', async ({ page, request }) => {
    const owner = await signInApi(request, OWNER_PASSWORD);
    const signedUrl = `${REMOTE_ORIGIN}/vod/paper-lanterns/video.mp4?Expires=1999999999&Signature=a%2Fb%3D%3D&Key-Pair-Id=K2E2E`;
    const added = await request.post('/api/owner/sources', {
      data: { titleId: 'paper-lanterns', url: signedUrl, label: 'E2E CDN', position: 1 },
      headers: { 'X-CSRF-Token': owner.csrfToken },
    });
    expect(added.status()).toBe(201);
    const sourceId = (await added.json()).id as number;
    try {
      const playback = await (await request.get('/api/playback/paper-lanterns')).json();
      expect(playback.sources[0]).toMatchObject({ origin: 'remote', url: signedUrl, type: 'mp4' });

      // Serve the "CDN" from the isolated media library with CORS, like a real CDN.
      const body = readFileSync(join(MEDIA_ROOT, 'library', 'paper-lanterns', 'video.mp4'));
      const requested: string[] = [];
      await page.route(`${REMOTE_ORIGIN}/**`, async (route) => {
        requested.push(route.request().url());
        const range = route.request().headers()['range'];
        const m = range && /bytes=(\d+)-(\d*)/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
          await route.fulfill({
            status: 206,
            headers: {
              'Content-Type': 'video/mp4',
              'Content-Range': `bytes ${start}-${end}/${body.length}`,
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*',
            },
            body: body.subarray(start, end + 1),
          });
        } else {
          await route.fulfill({ status: 200, headers: { 'Content-Type': 'video/mp4', 'Access-Control-Allow-Origin': '*' }, body });
        }
      });
      await page.goto('/watch/paper-lanterns');
      await waitForPlayback(page, 1);
      expect(await page.evaluate(() => document.querySelector('video')!.currentSrc)).toBe(signedUrl);
      expect(requested[0]).toBe(signedUrl); // The long encoded link is used exactly as entered.
      await expect(page.getByTestId('player')).toHaveAttribute('data-source-index', '0');

      // CDN down: the player moves to the library source on its own and says so.
      await page.unroute(`${REMOTE_ORIGIN}/**`);
      await page.route(`${REMOTE_ORIGIN}/**`, (route) => route.fulfill({ status: 503, body: '' }));
      await page.goto('/watch/paper-lanterns');
      await expect(page.getByTestId('source-notice')).toContainText('switched to Source 2');
      await waitForPlayback(page, 1);
      await expect(page.getByTestId('player')).toHaveAttribute('data-source-index', '1');
      // Viewers can also pick a source themselves.
      await clickControl(page, 'source-toggle');
      await expect(page.getByTestId('source-option-0')).toContainText('E2E CDN');
    } finally {
      await request.delete(`/api/owner/sources/${sourceId}`, { headers: { 'X-CSRF-Token': owner.csrfToken } });
    }
  });
});
