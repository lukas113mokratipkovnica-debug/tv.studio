import { expect, test, request as playwrightRequest } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USER, API_URL, letterCenter, signInApi, stats, waitForPlayback } from './helpers';

test.describe('Hidden admin entrance (desktop mouse and keyboard)', () => {
  test('the wordmark reads as one word with natural spacing', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wordmark')).toHaveText('MILF Studios');
    // Same width and baseline as the same text rendered as one plain run.
    const result = await page.evaluate(() => {
      const mark = document.querySelector('[data-testid=wordmark]') as HTMLElement;
      const plain = document.createElement('span');
      plain.className = 'wordmark';
      plain.textContent = 'MILF Studios';
      plain.style.position = 'absolute';
      plain.style.visibility = 'hidden';
      mark.parentElement!.appendChild(plain);
      const a = mark.getBoundingClientRect();
      const b = plain.getBoundingClientRect();
      plain.remove();
      const l = document.querySelector('[data-testid=wordmark-mil]')!.getBoundingClientRect();
      const f = document.querySelector('[data-testid=wordmark-f]')!.getBoundingClientRect();
      return { markWidth: a.width, plainWidth: b.width, milBottom: l.bottom, fBottom: f.bottom, fTop: f.top, milTop: l.top };
    });
    expect(Math.abs(result.markWidth - result.plainWidth)).toBeLessThan(1);
    // F's box is taller (bigger touch target) but centered on the same line box.
    expect(Math.abs((result.fTop + result.fBottom) / 2 - (result.milTop + result.milBottom) / 2)).toBeLessThan(1.5);
  });

  test('a single click on F does nothing', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.mouse.click(f.x, f.y);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/\/browse$/);
  });

  test('double-clicking M, I, L, or Studios never opens the admin area', async ({ page }) => {
    await page.goto('/browse');
    for (const index of [0, 1, 2]) {
      const p = await letterCenter(page, '[data-testid=wordmark-mil]', index);
      await page.mouse.dblclick(p.x, p.y);
      await page.waitForTimeout(400);
      await expect(page).not.toHaveURL(/\/admin/);
    }
    for (const index of [0, 3, 6]) {
      const p = await letterCenter(page, '[data-testid=wordmark-studios]', index);
      await page.mouse.dblclick(p.x, p.y);
      await page.waitForTimeout(400);
      await expect(page).not.toHaveURL(/\/admin/);
    }
  });

  test('double-clicking F opens admin sign-in', async ({ page }) => {
    await page.goto('/');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.mouse.dblclick(f.x, f.y);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId('admin-signin')).toBeVisible();
  });

  test('keyboard: focus F and press Enter or Space', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('wordmark-f').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto('/');
    await expect(page.getByTestId('hero')).toBeVisible();
    // Tab order: skip link, MIL (home link), then F.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('wordmark-f')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page).toHaveURL(/\/admin$/);
  });
});

test.describe('Administrator authentication', () => {
  test('wrong password is rejected; correct password opens the dashboard; sign-out works', async ({ page, context }) => {
    await page.goto('/admin');
    await page.getByLabel('Username').fill(ADMIN_USER);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page.getByTestId('signin-error')).toHaveText('The username or password is incorrect.');

    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page.getByTestId('admin-dashboard')).toBeVisible();
    await expect(page.getByText(`Signed in as ${ADMIN_USER}`)).toBeVisible();

    const cookie = (await context.cookies()).find((c) => c.name === 'milf_admin_session');
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Strict');
    expect(cookie?.secure).toBe(false); // Secure is enabled with APP_ENV=production.

    // A signed-in administrator goes straight to the dashboard from the F.
    await page.goto('/');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.mouse.dblclick(f.x, f.y);
    await expect(page.getByTestId('admin-dashboard')).toBeVisible();

    await page.getByTestId('sign-out').click();
    await expect(page.getByTestId('admin-signin')).toBeVisible();
    expect((await page.request.get('/api/admin/session')).status()).toBe(401);
    await page.reload();
    await expect(page.getByTestId('admin-signin')).toBeVisible();
  });

  test('every admin endpoint rejects unauthorized requests', async ({ request }) => {
    for (const path of ['/api/admin/session', '/api/admin/stats?range=7d', '/api/admin/live']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(401);
      expect((await response.json()).error.code).toBe('unauthorized');
    }
    expect((await request.post('/api/admin/sign-out', { data: {} })).status()).toBe(401);
    // A forged cookie is not accepted either.
    const forged = await request.get('/api/admin/stats', { headers: { Cookie: 'milf_admin_session=forged-token' } });
    expect(forged.status()).toBe(401);
  });

  test('state changes need the CSRF token and an allowed origin', async ({ request }) => {
    const csrf = await signInApi(request);
    expect((await request.post('/api/admin/sign-out', { data: {} })).status()).toBe(403);
    expect(
      (await request.post('/api/admin/sign-out', { data: {}, headers: { 'X-CSRF-Token': 'wrong' } })).status(),
    ).toBe(403);
    const crossSite = await request.post('/api/admin/sign-out', {
      data: {},
      headers: { 'X-CSRF-Token': csrf, Origin: 'https://evil.example' },
    });
    expect(crossSite.status()).toBe(403);
    expect((await crossSite.json()).error.code).toBe('forbidden_origin');
    const crossSiteSignIn = await request.post('/api/admin/sign-in', {
      data: { username: ADMIN_USER, password: ADMIN_PASSWORD },
      headers: { Origin: 'https://evil.example' },
    });
    expect(crossSiteSignIn.status()).toBe(403);
    // Still signed in; the real sign-out succeeds.
    expect((await request.get('/api/admin/session')).status()).toBe(200);
    expect((await request.post('/api/admin/sign-out', { data: {}, headers: { 'X-CSRF-Token': csrf } })).status()).toBe(200);
    expect((await request.get('/api/admin/session')).status()).toBe(401);
  });

  test('sign-in is rate limited', async () => {
    // Talk to the API directly with a unique client address (TRUST_PROXY=true in tests).
    const api = await playwrightRequest.newContext({ baseURL: API_URL });
    const headers = { 'X-Forwarded-For': `203.0.113.${Math.floor(Math.random() * 200) + 1}` };
    for (let i = 0; i < 5; i++) {
      const r = await api.post('/api/admin/sign-in', { data: { username: ADMIN_USER, password: `wrong-${i}` }, headers });
      expect(r.status()).toBe(401);
    }
    const blocked = await api.post('/api/admin/sign-in', { data: { username: ADMIN_USER, password: ADMIN_PASSWORD }, headers });
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
    await api.dispose();
  });
});

test.describe('Dashboard and analytics', () => {
  test('deduplicates starts and does not inflate watch time', async ({ request }) => {
    await signInApi(request);
    const before = await stats(request);
    const playbackId = `dedupe-${Date.now()}`;
    const event = (type: string) =>
      request.post('/api/playback/events', {
        data: { type, playbackId, viewerId: 'e2e-viewer-0001', titleId: 'paper-lanterns' },
      });
    expect((await (await event('start')).json()).status).toBe('recorded');
    expect((await (await event('start')).json()).status).toBe('duplicate');
    await Promise.all([event('heartbeat'), event('heartbeat'), event('heartbeat')]);
    await event('pause');
    expect((await (await event('pause')).json()).status).toBe('duplicate');
    const errorEvent = { type: 'error', playbackId, viewerId: 'e2e-viewer-0001', titleId: 'paper-lanterns', errorCode: 'media_network' };
    await request.post('/api/playback/events', { data: errorEvent });
    await request.post('/api/playback/events', { data: errorEvent });
    const after = await stats(request);
    expect(after.playbackStarts - before.playbackStarts).toBe(1);
    expect(after.playbackErrors - before.playbackErrors).toBe(1);
    // Only a fraction of a second elapsed, so watch time must not jump.
    expect(after.secondsWatched - before.secondsWatched).toBeLessThanOrEqual(2);
    // Invalid events are rejected.
    const bad = await request.post('/api/playback/events', { data: { type: 'start', playbackId: 'x', viewerId: 'y', titleId: 'z' } });
    expect(bad.status()).toBe(400);
  });

  test('real playback is recorded and Watching Now updates live', async ({ page, request }) => {
    await signInApi(request);
    const before = await stats(request);
    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 2);
    await expect.poll(async () => (await stats(request)).playbackStarts - before.playbackStarts).toBe(1);
    expect((await (await request.get('/api/admin/live')).json()).watchingNow).toBeGreaterThanOrEqual(1);
    await page.evaluate(() => document.querySelector('video')!.pause());
    await expect.poll(async () => (await (await request.get('/api/admin/live')).json()).watchingNow).toBe(0);
    const after = await stats(request);
    expect(after.secondsWatched - before.secondsWatched).toBeGreaterThanOrEqual(1);
    expect(after.secondsWatched - before.secondsWatched).toBeLessThanOrEqual(10);
    expect(after.topTitles.some((t: { titleId: string }) => t.titleId === 'paper-lanterns')).toBe(true);
  });

  test('dashboard shows the four metrics, chart, top titles, and range filters', async ({ page }) => {
    await page.goto('/admin');
    await page.getByLabel('Username').fill(ADMIN_USER);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    for (const id of ['stat-watching-now', 'stat-playback-starts', 'stat-hours-watched', 'stat-playback-errors']) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    await expect(page.getByTestId('stat-watching-now')).toContainText('Watching Now');
    await expect(page.getByText('Watch time per day')).toBeVisible();
    await expect(page.getByTestId('top-titles')).toContainText('Paper Lanterns');
    await page.getByTestId('range-24h').click();
    await expect(page.getByText('Watch time per hour')).toBeVisible();
    await expect(page.getByTestId('stat-playback-starts')).toContainText('Last 24 hours');
    await page.getByTestId('range-30d').click();
    await expect(page.getByTestId('stat-playback-starts')).toContainText('Last 30 days');
    await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex, nofollow');
  });
});
