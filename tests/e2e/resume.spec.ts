import { expect, test, type Page } from '@playwright/test';

import { clickControl, noHorizontalScroll, OWNER_PASSWORD, signInApi, waitForPlayback } from './helpers';

// Returning viewers: what is resumed, how progress survives other tabs, finished episodes,
// lost connections, and catalog entries that cannot be played yet.
const PROGRESS_KEY = 'milf-studios:progress:v1';

const progress = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}') as Record<string, { position: number; updatedAt: number; upNext?: boolean }>, PROGRESS_KEY);

async function seek(page: Page, seconds: number) {
  await page.evaluate((s) => {
    const v = document.querySelector('video')!;
    v.currentTime = s;
  }, seconds);
}

test.describe('Returning viewer', () => {
  test('a finished episode puts the next one first: one action plays it', async ({ page }) => {
    await page.goto('/watch/northbound-signal?episode=northbound-signal-s01e01');
    await waitForPlayback(page, 1);
    const duration = await page.evaluate(() => document.querySelector('video')!.duration);
    // Into the end credits (the last 15 s count as finished), without waiting for "ended".
    await seek(page, duration - 6);
    await waitForPlayback(page, duration - 5);
    await page.goto('/');
    const hero = page.getByTestId('hero');
    await expect(hero).toContainText('Northbound Signal');
    await expect(hero).toContainText('S1:E2');
    const play = page.getByTestId('watch-now');
    await expect(play).toHaveAttribute('data-kind', 'next');
    await expect(play).toContainText('Play Next Episode');
    await play.click();
    await expect(page).toHaveURL(/episode=northbound-signal-s01e02/);
    await expect(page.getByTestId('episode-label')).toHaveText('S1:E2 The Relay Tower');
    // Starts at the beginning, not at a stale position.
    const t = await waitForPlayback(page, 0.5);
    expect(t).toBeLessThan(10);
  });

  test('an older tab closing later never overwrites newer progress', async ({ context }) => {
    const older = await context.newPage();
    await older.goto('/watch/the-glass-harbor');
    await waitForPlayback(older, 6);
    await clickControl(older, 'play-pause'); // Paused, left open.

    const newer = await context.newPage();
    await newer.goto('/watch/paper-lanterns');
    await waitForPlayback(newer, 6);
    await clickControl(newer, 'play-pause');
    await newer.close({ runBeforeUnload: true });

    // The older tab closes last; its exit save must keep its older "watched at" time.
    await older.close({ runBeforeUnload: true });
    const home = await context.newPage();
    await home.goto('/');
    await expect(home.getByTestId('hero')).toContainText('Paper Lanterns');
    await expect(home.getByTestId('row-continue-watching').getByTestId('continue-card')).toContainText('The Glass Harbor');

    // The glass harbor kept the position it was paused at.
    const kept = (await progress(home))['the-glass-harbor'];
    expect(kept.position).toBeGreaterThan(5);
  });

  test('Continue Watching shows the episode, progress and time left, and resumes in one action', async ({ page }) => {
    await page.goto('/watch/northbound-signal?episode=northbound-signal-s01e02');
    await waitForPlayback(page, 7);
    await clickControl(page, 'play-pause');
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 6);
    await clickControl(page, 'play-pause');
    await page.goto('/');
    const card = page.getByTestId('row-continue-watching').getByTestId('continue-card');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Northbound Signal');
    await expect(card).toContainText('S1:E2');
    await expect(card).toContainText('The Relay Tower');
    await expect(card).toContainText(/min left/);
    await expect(card.locator('[data-testid=progress-line]')).toHaveCount(1);
    await card.getByRole('link').click();
    await expect(page).toHaveURL(/episode=northbound-signal-s01e02/);
    await expect(page.getByTestId('resume-notice')).toContainText('Resumed at 0:0');
  });

  test('the resume hero appears before the catalog loads, and Resume works at once', async ({ page }) => {
    await page.goto('/watch/the-glass-harbor');
    await waitForPlayback(page, 6);
    await clickControl(page, 'play-pause');
    // The catalog answers slowly: the hero must not wait for it.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/catalog/home', async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto('/');
    await expect(page.getByTestId('hero')).toContainText('The Glass Harbor');
    await expect(page.getByTestId('watch-now')).toContainText('Resume');
    await page.getByTestId('watch-now').click();
    await expect(page).toHaveURL(/\/watch\/the-glass-harbor$/);
    release();
    await waitForPlayback(page, 6);
  });

  test('a lost connection during playback recovers by itself from the same moment', async ({ page, context }) => {
    const ids = new Set<string>();
    page.on('request', (r) => {
      if (r.url().endsWith('/api/playback/events') && r.method() === 'POST') {
        const body = r.postDataJSON() as { type: string; playbackId: string };
        if (body.type === 'start') ids.add(body.playbackId);
      }
    });
    await page.goto('/watch/the-glass-harbor?engine=hls.js');
    await waitForPlayback(page, 3);
    await context.setOffline(true);
    // Jump past what is buffered so the player has to fetch while offline.
    const duration = await page.evaluate(() => document.querySelector('video')!.duration);
    await seek(page, duration - 18);
    await expect(page.getByTestId('player-error')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('player-error')).toContainText(/Connection lost|offline/i);
    await expect(page.getByTestId('try-again')).toBeVisible();
    await context.setOffline(false);
    // No click: playback continues near where it stopped.
    await expect(page.getByTestId('player')).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
    const t = await page.evaluate(() => document.querySelector('video')!.currentTime);
    expect(t).toBeGreaterThan(duration - 25);
    // One playback start for the analytics, not one per retry.
    expect(ids.size).toBe(1);
  });
});

test.describe('Catalog-only titles', () => {
  test('are marked before the click and have no play action', async ({ page, request }) => {
    const session = await signInApi(request, OWNER_PASSWORD);
    const headers = { 'X-CSRF-Token': session.csrfToken };
    const id = `listed-only-${Date.now()}`;
    const created = await request.post('/api/owner/titles', {
      headers,
      data: { id, kind: 'movie', name: 'Listed Only Film', synopsis: 'In the catalog, no video yet.', year: 2025 },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const published = await request.patch(`/api/owner/titles/${id}`, { headers, data: { status: 'published', runtimeMinutes: 90 } });
    expect(published.ok(), await published.text()).toBe(true);
    await page.goto('/browse?type=movie');
    const card = page.locator('.poster-card', { has: page.locator(`[data-title-id="${id}"]`) });
    await expect(card).toHaveAttribute('data-available', 'false');
    await expect(card.getByTestId('not-available-badge')).toHaveText('Coming soon');
    await expect(card.getByTestId('poster-play')).toHaveCount(0);
    // Playable films keep their play action.
    await expect(page.locator('.poster-card[data-available="true"]').first().getByTestId('poster-play')).toHaveCount(1);
    // Search says so too.
    await page.getByTestId('nav-search').click();
    await page.getByTestId('header-search-input').fill('Listed Only');
    const result = page.getByTestId('header-search-result').filter({ hasText: 'Listed Only Film' });
    await expect(result).toHaveAttribute('data-available', 'false');
    await expect(result).toContainText('Coming soon');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.keyboard.press('Escape');
    await noHorizontalScroll(page);
    await request.delete(`/api/owner/titles/${id}`, { headers, data: { confirmName: 'Listed Only Film' } });
  });
});
