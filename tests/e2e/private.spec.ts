import { expect, test, request as playwrightRequest } from '@playwright/test';

import {
  console_,
  enterPassword,
  letterCenter,
  MODERATOR_PASSWORD,
  openPrivateAccess,
  OWNER_PASSWORD,
  signInApi,
  clickControl,
  waitForPlayback,
} from './helpers';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:18080';

test.describe('Hidden entrance (desktop mouse and keyboard)', () => {
  test('the wordmark reads as one word with natural spacing', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wordmark')).toHaveText('MILF Studios');
    const result = await page.evaluate(() => {
      const mark = document.querySelector('[data-testid=wordmark]') as HTMLElement;
      // The same wordmark with M, I, L and F as one uninterrupted text run.
      const plain = mark.cloneNode(true) as HTMLElement;
      plain.querySelector('[data-testid=wordmark-mil]')!.textContent = 'MILF';
      plain.querySelector('[data-testid=wordmark-f]')!.remove();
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
    expect(Math.abs((result.fTop + result.fBottom) / 2 - (result.milTop + result.milBottom) / 2)).toBeLessThan(1.5);
  });

  test('a single click on F does nothing', async ({ page }) => {
    await page.goto('/browse');
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.mouse.click(f.x, f.y);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
  });

  test('double-clicking M, I, L, or Studios never opens Private Access', async ({ page }) => {
    await page.goto('/browse');
    for (const [selector, indexes] of [
      ['[data-testid=wordmark-mil]', [0, 1, 2]],
      ['[data-testid=wordmark-studios]', [0, 3, 6]],
    ] as const) {
      for (const index of indexes) {
        const p = await letterCenter(page, selector, index);
        await page.mouse.dblclick(p.x, p.y);
        await page.waitForTimeout(400);
        await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
        if (!page.url().endsWith('/browse')) await page.goto('/browse');
      }
    }
  });

  test('double-clicking F opens one discreet dialog with a single password field and no role choice', async ({ page }) => {
    await page.goto('/');
    await openPrivateAccess(page);
    const dialog = page.getByTestId('private-access-dialog');
    await expect(dialog.getByRole('heading')).toHaveText('Private Access');
    await expect(dialog.locator('input[type=password]')).toHaveCount(1);
    await expect(dialog.locator('input[type=password]')).toHaveAttribute('autocomplete', 'current-password');
    await expect(dialog.getByTestId('private-access-password')).toBeFocused();
    await expect(dialog.locator('select, input[type=radio]')).toHaveCount(0);
    await expect(dialog).not.toContainText(/owner|moderator|role/i);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('keyboard: focus F and press Enter or Space', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('hero')).toBeVisible();
    // Tab order: skip link, MIL (home link), then F.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('wordmark-f')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('wordmark-f')).toBeFocused(); // Focus returns to F.
    await page.keyboard.press('Space');
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
  });
});

test.describe('One entrance, two access levels', () => {
  test('a wrong password gets one generic message; the owner password opens the Owner Panel', async ({ page, context }) => {
    await page.goto('/');
    await openPrivateAccess(page);
    await enterPassword(page, 'definitely-not-the-password');
    await expect(page.getByTestId('private-access-error')).toHaveText('That password did not open Private Access.');
    await expect(page.getByTestId('private-access-password')).toHaveValue('');
    await enterPassword(page, OWNER_PASSWORD);
    await expect(page).toHaveURL(/\/owner$/);
    await expect(page.getByTestId('owner-panel')).toBeVisible();
    await expect(page.getByTestId('session-role')).toHaveText('Owner');
    await expect(page.getByTestId('session-audit-id')).toHaveText(/^OWN-[A-Z0-9]{6}$/);

    const cookie = (await context.cookies()).find((c) => c.name === 'milf_private_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api' });
    // Nothing secret lands in browser storage.
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored).not.toContain(OWNER_PASSWORD);
    expect(stored).not.toMatch(/csrf|session|token/i);
    // Refresh keeps the session; a protected page reloads into the panel.
    await page.reload();
    await expect(page.getByTestId('owner-panel')).toBeVisible();
  });

  test('the moderator password opens the Moderator Panel; owner pages and data stay closed', async ({ page }) => {
    await page.goto('/browse');
    await openPrivateAccess(page);
    await enterPassword(page, MODERATOR_PASSWORD);
    await expect(page).toHaveURL(/\/moderator$/);
    await expect(page.getByTestId('moderator-panel')).toBeVisible();
    await expect(page.getByTestId('session-audit-id')).toHaveText(/^MOD-[A-Z0-9]{6}$/);
    await expect(page.getByTestId('live-card')).toBeVisible();
    await expect(page.getByTestId('incident-queue')).toBeVisible();
    // Visiting the owner address redirects back to the moderator's own panel.
    await page.goto('/owner');
    await expect(page).toHaveURL(/\/moderator$/);
    await expect(page.getByTestId('owner-panel')).toHaveCount(0);
  });

  test('sign out, then Back and refresh show the locked screen, never cached data', async ({ page }) => {
    await page.goto('/');
    await openPrivateAccess(page);
    await enterPassword(page, OWNER_PASSWORD);
    await expect(page.getByTestId('owner-panel')).toBeVisible();
    await page.getByTestId('owner-tab-analytics').click();
    await expect(page.getByTestId('analytics')).toBeVisible();
    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page.getByTestId('panel-locked')).toBeVisible();
    await expect(page.getByTestId('analytics')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('panel-locked')).toBeVisible();
  });

  test('owner revokes all moderator sessions: an open moderator tab locks on its next request', async ({ browser }) => {
    const modContext = await browser.newContext();
    const mod = await modContext.newPage();
    await mod.goto('/moderator');
    await expect(mod.getByTestId('panel-locked')).toBeVisible();
    await enterPassword(mod, MODERATOR_PASSWORD);
    await expect(mod.getByTestId('moderator-panel')).toBeVisible();

    const ownerContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    await owner.goto('/owner');
    await enterPassword(owner, OWNER_PASSWORD);
    await expect(owner.getByTestId('revoke-moderators')).toBeEnabled();
    await owner.getByTestId('revoke-moderators').click();
    await expect(owner.getByTestId('confirm-dialog')).toContainText('signs out');
    await owner.getByTestId('confirm-action').click();
    await expect(owner.getByTestId('revoke-result')).toContainText(/moderator session(s)? ended/);

    // The moderator's next action fails closed and the panel locks with its data removed.
    await mod.getByTestId('incident-filter-all').click();
    await expect(mod.getByTestId('panel-locked')).toBeVisible();
    await expect(mod.getByText('This session has ended.')).toBeVisible();
    await expect(mod.getByTestId('incident-queue')).toHaveCount(0);
    await modContext.close();
    await ownerContext.close();
  });

  test('rotating a password on the server ends that role only; identical passwords are refused', async ({ browser }) => {
    const ownerApi = await playwrightRequest.newContext({ baseURL: BASE });
    const modApi = await playwrightRequest.newContext({ baseURL: BASE });
    await signInApi(ownerApi, OWNER_PASSWORD);
    await signInApi(modApi, MODERATOR_PASSWORD);

    // Same as the owner password: refused, nothing changes.
    const same = console_(['set-moderator-password', '--password-stdin'], `${OWNER_PASSWORD}\n`);
    expect(same.status).not.toBe(0);
    expect(same.stderr).toContain('must be different');
    expect((await modApi.get('/api/private/session')).status()).toBe(200);
    // Passwords are never accepted as arguments.
    const asArgument = console_(['set-moderator-password', '--password', 'Argument-Password-1']);
    expect(asArgument.status).not.toBe(0);

    // Rotate the moderator password.
    const rotated = `${MODERATOR_PASSWORD}-rotated`;
    expect(console_(['set-moderator-password', '--password-stdin'], `${rotated}\n`).status).toBe(0);
    expect((await modApi.get('/api/private/session')).status()).toBe(401);
    expect((await ownerApi.get('/api/private/session')).status()).toBe(200);
    expect((await modApi.post('/api/private/sign-in', { data: { password: MODERATOR_PASSWORD } })).status()).toBe(401);
    const page = await (await browser.newContext()).newPage();
    await page.goto('/moderator');
    await enterPassword(page, rotated);
    await expect(page.getByTestId('moderator-panel')).toBeVisible();

    // Put the original back for the remaining tests (this also ends the session above).
    expect(console_(['set-moderator-password', '--password-stdin'], `${MODERATOR_PASSWORD}\n`).status).toBe(0);
    await page.getByTestId('incident-filter-open').click();
    await expect(page.getByTestId('panel-locked')).toBeVisible();

    // The activity log records the rotation and revocations by access level, not by person.
    const audit = await (await ownerApi.get('/api/owner/audit')).json();
    const actions = audit.items.map((e: { action: string; role: string }) => `${e.role}:${e.action}`);
    expect(actions).toContain('console:credential.rotated');
    expect(JSON.stringify(audit)).not.toContain(MODERATOR_PASSWORD);
    await ownerApi.dispose();
    await modApi.dispose();
  });

  test('access status is visible on the server console', async () => {
    const status = console_(['access-status']);
    expect(status.status).toBe(0);
    expect(status.stdout).toMatch(/owner/i);
    expect(status.stdout).toMatch(/moderator/i);
    expect(status.stdout).not.toContain(OWNER_PASSWORD);
  });
});

test.describe('Server-side permissions', () => {
  const ownerReads = ['/api/owner/overview', '/api/owner/stats?range=7d', '/api/owner/audit', '/api/owner/titles', '/api/owner/titles/paper-lanterns', '/api/owner/titles/paper-lanterns/delete-preview'];
  const sharedReads = ['/api/private/session', '/api/ops/live', '/api/ops/incidents?status=all'];

  test('signed out: every private read and write is refused', async () => {
    const anon = await playwrightRequest.newContext({ baseURL: BASE });
    for (const path of [...ownerReads, ...sharedReads]) {
      const r = await anon.get(path);
      expect(r.status(), path).toBe(401);
      expect(r.headers()['cache-control']).toContain('no-store');
    }
    expect((await anon.post('/api/owner/sessions/revoke-moderators', { data: {} })).status()).toBe(401);
    expect((await anon.patch('/api/owner/titles/paper-lanterns', { data: { status: 'draft' } })).status()).toBe(401);
    expect((await anon.post('/api/ops/incidents/1', { data: { action: 'acknowledge' } })).status()).toBe(401);
    const forged = await anon.get('/api/owner/overview', { headers: { Cookie: 'milf_private_session=forged-token' } });
    expect(forged.status()).toBe(401);
    // The pre-Private-Access admin API no longer exists.
    expect((await anon.get('/api/admin/stats')).status()).toBe(404);
    await anon.dispose();
  });

  test('moderator: shared reads only, no owner data or actions, fewer fields', async () => {
    const mod = await playwrightRequest.newContext({ baseURL: BASE });
    const session = await signInApi(mod, MODERATOR_PASSWORD, {});
    expect(session.role).toBe('moderator');
    expect(session.home).toBe('/moderator');
    for (const path of sharedReads) expect((await mod.get(path)).status(), path).toBe(200);
    for (const path of ownerReads) expect((await mod.get(path)).status(), path).toBe(403);
    const headers = { 'X-CSRF-Token': session.csrfToken };
    const writes = [
      mod.post('/api/owner/sessions/revoke-moderators', { data: {}, headers }),
      mod.patch('/api/owner/titles/paper-lanterns', { data: { status: 'draft' }, headers }),
      mod.delete('/api/owner/titles/paper-lanterns', { data: { confirmName: 'Paper Lanterns' }, headers }),
      mod.post('/api/owner/sources', { data: { titleId: 'paper-lanterns', url: 'https://media.e2e.test/x.mp4' }, headers }),
      mod.post('/api/owner/titles', { data: { id: 'x', kind: 'movie', name: 'X', synopsis: 'X', year: 2020 }, headers }),
    ];
    for (const r of await Promise.all(writes)) expect(r.status()).toBe(403);
    // Moderators never see raw viewer error text or internal IDs.
    const incidents = await (await mod.get('/api/ops/incidents?status=all')).json();
    for (const item of incidents.items) {
      expect(item).not.toHaveProperty('sampleMessage');
      expect(item).not.toHaveProperty('titleId');
    }
    // A redirect target outside the moderator panel is ignored.
    const next = await mod.post('/api/private/sign-in', { data: { password: MODERATOR_PASSWORD, next: '/owner' } });
    expect((await next.json()).home).toBe('/moderator');
    await mod.dispose();
  });

  test('moderators can acknowledge and resolve reports with a short note', async () => {
    // A viewer's playback error opens a report.
    const viewer = await playwrightRequest.newContext({ baseURL: BASE });
    const playbackId = `perm-${Date.now()}`;
    await viewer.post('/api/playback/events', {
      data: { type: 'error', playbackId, viewerId: 'e2e-viewer-0002', titleId: 'quiet-hours', episodeId: 'quiet-hours-s01e01', errorCode: 'media_network', errorMessage: 'Viewer text' },
    });
    const mod = await playwrightRequest.newContext({ baseURL: BASE });
    const session = await signInApi(mod, MODERATOR_PASSWORD);
    const list = await (await mod.get('/api/ops/incidents?status=open')).json();
    const report = list.items.find((i: { titleName: string; code: string }) => i.titleName === 'Quiet Hours' && i.code === 'media_network');
    expect(report).toBeTruthy();
    const headers = { 'X-CSRF-Token': session.csrfToken };
    const ack = await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'acknowledge', note: 'Checking the CDN.' }, headers });
    expect(ack.status()).toBe(200);
    expect(await ack.json()).toMatchObject({ status: 'acknowledged', note: 'Checking the CDN.', acknowledgedBy: expect.stringMatching(/^moderator MOD-/) });
    const tooLong = await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'note', note: 'x'.repeat(501) }, headers });
    expect(tooLong.status()).toBe(400);
    const resolve = await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'resolve' }, headers });
    expect((await resolve.json()).status).toBe('resolved');
    const again = await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'acknowledge' }, headers });
    expect(again.status()).toBe(409);
    // Missing CSRF token or a foreign origin is refused.
    expect((await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'reopen' } })).status()).toBe(403);
    const foreign = await mod.post(`/api/ops/incidents/${report.id}`, { data: { action: 'reopen' }, headers: { ...headers, Origin: 'https://evil.example' } });
    expect(foreign.status()).toBe(403);
    await mod.dispose();
    await viewer.dispose();
  });

  test('sign-in is same-origin only and rate limited', async () => {
    const api = await playwrightRequest.newContext({ baseURL: BASE });
    const crossSite = await api.post('/api/private/sign-in', { data: { password: OWNER_PASSWORD }, headers: { Origin: 'https://evil.example' } });
    expect(crossSite.status()).toBe(403);
    const headers = { 'X-Forwarded-For': `203.0.113.${Math.floor(Math.random() * 200) + 1}` };
    for (let i = 0; i < 5; i++) {
      const r = await api.post('/api/private/sign-in', { data: { password: `wrong-password-${i}` }, headers });
      expect(r.status()).toBe(401);
      expect((await r.json()).error.message).toBe('That password did not open Private Access.');
    }
    const blocked = await api.post('/api/private/sign-in', { data: { password: OWNER_PASSWORD }, headers });
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
    await api.dispose();
  });

  test('analytics: deduplicated starts, no inflated watch time, live viewers update', async ({ page }) => {
    const owner = await playwrightRequest.newContext({ baseURL: BASE });
    await signInApi(owner, OWNER_PASSWORD);
    const stats = async () => (await owner.get('/api/owner/stats?range=24h')).json();
    const live = async () => (await (await owner.get('/api/ops/live')).json()).watchingNow as number;
    const before = await stats();
    const playbackId = `dedupe-${Date.now()}`;
    const event = (type: string) =>
      owner.post('/api/playback/events', { data: { type, playbackId, viewerId: 'e2e-viewer-0001', titleId: 'paper-lanterns' } });
    expect((await (await event('start')).json()).status).toBe('recorded');
    expect((await (await event('start')).json()).status).toBe('duplicate');
    await event('pause');
    const mid = await stats();
    expect(mid.playbackStarts - before.playbackStarts).toBe(1);
    expect(mid.secondsWatched - before.secondsWatched).toBeLessThanOrEqual(2);

    await page.goto('/watch/paper-lanterns');
    await waitForPlayback(page, 2);
    await expect.poll(live).toBeGreaterThanOrEqual(1);
    const whilePlaying = await live();
    await clickControl(page, 'play-pause');
    // Pausing ends this viewer's live session at once (other test sessions may still be open).
    await expect.poll(live).toBeLessThan(whilePlaying);
    const after = await stats();
    expect(after.topTitles.some((t: { titleId: string }) => t.titleId === 'paper-lanterns')).toBe(true);
    await owner.dispose();
  });

  test('private responses are never stored by shared caches', async () => {
    const owner = await playwrightRequest.newContext({ baseURL: BASE });
    await signInApi(owner, OWNER_PASSWORD);
    const r = await owner.get('/api/owner/overview');
    expect(r.headers()['cache-control']).toMatch(/no-store/);
    expect(r.headers()['cache-control']).toMatch(/private/);
    expect(r.headers()['vary'] ?? '').toMatch(/Cookie/i);
    const html = await owner.get('/owner');
    expect(html.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(html.headers()['x-content-type-options']).toBe('nosniff');
    await owner.dispose();
  });

  test('built assets are sent gzip-compressed to browsers that accept it', async () => {
    // Regression: the API served dist/ uncompressed (344 kB of JavaScript on the wire).
    const client = await playwrightRequest.newContext({ baseURL: BASE });
    const index = await (await client.get('/')).text();
    const script = /src="(\/assets\/index-[^"]+\.js)"/.exec(index)?.[1];
    expect(script, 'entry script in index.html').toBeTruthy();
    const gzip = await fetch(`${BASE}${script}`, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(gzip.headers.get('content-encoding')).toBe('gzip');
    expect(gzip.headers.get('vary')).toMatch(/Accept-Encoding/i);
    expect(gzip.headers.get('content-type')).toMatch(/javascript/);
    const identity = await fetch(`${BASE}${script}`, { headers: { 'Accept-Encoding': 'identity' } });
    expect(identity.headers.get('content-encoding')).toBeNull();
    expect(identity.headers.get('vary')).toMatch(/Accept-Encoding/i);
    // fetch() decodes gzip, so both bodies are the same script.
    expect(await gzip.text()).toBe(await identity.text());
    await client.dispose();
  });
});
