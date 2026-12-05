import { spawnSync } from 'node:child_process';

import { expect, type APIRequestContext, type Page } from '@playwright/test';

// Provided by scripts/run-e2e.mjs; random per run and never written to disk.
export const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD ?? '';
export const MODERATOR_PASSWORD = process.env.E2E_MODERATOR_PASSWORD ?? '';
export const REMOTE_ORIGIN = process.env.E2E_REMOTE_ORIGIN ?? 'https://media.e2e.test';
export const MEDIA_ROOT = process.env.E2E_MEDIA_ROOT ?? '';

/** Signs in through the API and returns the session (including the CSRF token). */
export async function signInApi(request: APIRequestContext, password: string, extraHeaders: Record<string, string> = {}) {
  const response = await request.post('/api/private/sign-in', { data: { password }, headers: extraHeaders });
  expect(response.status(), 'sign-in').toBe(200);
  return (await response.json()) as { role: string; auditId: string; csrfToken: string; home: string };
}

/**
 * Runs a private console command against the isolated test database, passing input on
 * standard input (never as an argument), as an operator would on the server.
 */
export function console_(args: string[], input = '') {
  const result = spawnSync(process.env.E2E_API_BIN ?? '', args, {
    input,
    encoding: 'utf8',
    env: { ...process.env, DATABASE_PATH: process.env.E2E_DATABASE_PATH, MEDIA_ROOT, LOG_LEVEL: 'warn' },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Opens Private Access with a mouse double-click on the F. */
export async function openPrivateAccess(page: Page) {
  const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
  await page.mouse.dblclick(f.x, f.y);
  await expect(page.getByTestId('private-access-dialog')).toBeVisible();
}

export async function enterPassword(page: Page, password: string) {
  await page.getByTestId('private-access-password').fill(password);
  await page.keyboard.press('Enter');
}

/** Presses play when the browser blocked autoplay, then waits for time to advance past `seconds`. */
export async function waitForPlayback(page: Page, seconds: number, timeout = 20_000) {
  const tap = page.getByTestId('tap-to-play');
  const deadline = Date.now() + timeout;
  for (;;) {
    const playing = await page.evaluate((s) => {
      const v = document.querySelector('video');
      return !!v && !v.paused && v.currentTime > s;
    }, seconds);
    if (playing) break;
    if (Date.now() > deadline) throw new Error(`Video did not play past ${seconds}s`);
    const status = await page.getByTestId('player').getAttribute('data-status').catch(() => null);
    if (status === 'needs-gesture' && (await tap.isVisible().catch(() => false))) await tap.click().catch(() => undefined);
    await page.waitForTimeout(200);
  }
  return videoTime(page);
}

/** Controls fade while video plays; a pointer movement over the player brings them back. */
export async function showControls(page: Page) {
  const box = (await page.getByTestId('player').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 5);
}

/** Clicks a player control the way a person would: move the pointer, then click. */
export async function clickControl(page: Page, testId: string) {
  await showControls(page);
  await page.getByTestId(testId).click();
}

export async function videoTime(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('video')!.currentTime);
}

export async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0);
}

/** Center point of character `index` inside the element's text, in page coordinates. */
export async function letterCenter(page: Page, selector: string, index: number) {
  return page.evaluate(
    ({ selector, index }) => {
      const element = document.querySelector(selector)!;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let remaining = index;
      let node = walker.nextNode();
      while (node) {
        const text = node.textContent ?? '';
        const trimmedStart = text.length - text.trimStart().length;
        const visible = text.trim();
        if (remaining < visible.length) {
          const range = document.createRange();
          range.setStart(node, trimmedStart + remaining);
          range.setEnd(node, trimmedStart + remaining + 1);
          const rect = range.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width };
        }
        remaining -= visible.length;
        node = walker.nextNode();
      }
      throw new Error(`No character ${index} in ${selector}`);
    },
    { selector, index },
  );
}
