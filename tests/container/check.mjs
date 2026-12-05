#!/usr/bin/env node
// Browser checks against a running production container (see scripts/verify-container.sh).
// Usage: BASE_URL=http://127.0.0.1:10000 OWNER_PASSWORD_FILE=<file> node tests/container/check.mjs <phase>
//   phase "first": sign in as owner through the F, make an owner edit, delete a demo title.
//   phase "after-restart": confirm the edit, the deletion and the password survived.
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:10000';
const password = readFileSync(process.env.OWNER_PASSWORD_FILE, 'utf8').trim();
const phase = process.argv[2];
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  storageState: { cookies: [], origins: [{ origin: base, localStorage: [{ name: 'milfStudios.introSeen', value: 'check' }] }] },
});
const page = await context.newPage();

async function signIn() {
  await page.goto(base + '/');
  const f = page.getByTestId('wordmark-f');
  await f.dblclick();
  await page.getByTestId('private-access-password').fill(password);
  await page.getByTestId('private-access-password').press('Enter');
  await page.waitForURL(/\/owner/, { timeout: 15_000 });
}

async function ownerFetch(method, path, body) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const session = await (await fetch('/api/private/session')).json();
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.text() };
    },
    { method, path, body },
  );
}

try {
  if (phase === 'first') {
    await signIn();
    check('owner signs in through the F (double-click)', page.url().endsWith('/owner'));
    const edit = await ownerFetch('PATCH', '/api/owner/titles/paper-lanterns', { name: 'Paper Lanterns (Owner Cut)' });
    check('owner edit saved', edit.status === 200, `HTTP ${edit.status}`);
    const del = await ownerFetch('DELETE', '/api/owner/titles/quiet-hours', { confirmName: 'Quiet Hours' });
    check('demo title deleted by owner', del.status === 200 || del.status === 204, `HTTP ${del.status}`);
    // Playback history and analytics: play a film for a few seconds.
    await page.goto(base + '/watch/the-glass-harbor');
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 3, null, { timeout: 30_000 });
    check('demo film plays from the container disk', true);
    await page.goto(base + '/');
  } else {
    await signIn();
    check('owner password survived the restart', page.url().endsWith('/owner'));
    const home = await (await fetch(base + '/api/catalog/home')).json();
    const ids = JSON.stringify(home);
    check('owner edit survived', ids.includes('Paper Lanterns (Owner Cut)'));
    check('deleted demo title was not re-imported', !ids.includes('"quiet-hours"'));
    check('other demo titles still present', ids.includes('the-glass-harbor') && ids.includes('northbound-signal'));
    const stats = await ownerFetch('GET', '/api/owner/stats');
    check('analytics kept the playback start', stats.status === 200 && /"playbackStarts":\s*[1-9]/.test(stats.body), `HTTP ${stats.status}`);
  }
} catch (error) {
  check(`phase ${phase} completed`, false, String(error).slice(0, 200));
} finally {
  await browser.close();
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
