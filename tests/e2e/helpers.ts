import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:18080';
export const ADMIN_USER = process.env.E2E_ADMIN_USER ?? '';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/** Signs in through the frontend origin and returns the CSRF token. */
export async function signInApi(request: APIRequestContext): Promise<string> {
  const response = await request.post('/api/admin/sign-in', {
    data: { username: ADMIN_USER, password: ADMIN_PASSWORD },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).csrfToken as string;
}

export async function stats(request: APIRequestContext, range = '24h') {
  const response = await request.get(`/api/admin/stats?range=${range}`);
  expect(response.status()).toBe(200);
  return response.json();
}

/** Waits until the page's video has played past `seconds`. */
export async function waitForPlayback(page: Page, seconds: number, timeout = 20_000) {
  await page.waitForFunction(
    (s) => {
      const v = document.querySelector('video');
      return !!v && !v.paused && v.currentTime > s;
    },
    seconds,
    { timeout },
  );
  return page.evaluate(() => document.querySelector('video')!.currentTime);
}

export async function videoTime(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('video')!.currentTime);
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
