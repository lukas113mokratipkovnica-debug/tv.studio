import { expect, test, type Page } from '@playwright/test';

import { letterCenter, noHorizontalScroll } from './helpers';

// Header search and scrolling by touch (mobile-touch-emulated project: iPhone 13 profile).

async function boxes(page: Page) {
  return page.evaluate(() => {
    const rect = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
    };
    return {
      viewport: document.documentElement.clientWidth,
      field: rect('[data-testid=header-search-field]'),
      input: rect('[data-testid=header-search-input]'),
      clear: rect('[data-testid=header-search-clear]'),
      close: rect('[data-testid=header-search-close]'),
    };
  });
}

for (const width of [320, 390]) {
  test(`search fits at ${width} px: input, clear and close, no overlap, no horizontal scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/');
    await page.getByTestId('nav-search').tap();
    const input = page.getByTestId('header-search-input');
    await expect(input).toBeFocused();
    // The wordmark steps aside while the field uses the width of the bar.
    await expect(page.getByTestId('wordmark')).toBeHidden();
    await input.fill('lanterns');
    await expect(page.getByTestId('header-search-result')).toHaveCount(1);
    await page.waitForTimeout(400);
    const b = await boxes(page);
    expect(b.field!.left).toBeGreaterThanOrEqual(0);
    expect(b.field!.right).toBeLessThanOrEqual(b.viewport);
    expect(b.input!.width).toBeGreaterThan(100);
    expect(b.input!.right).toBeLessThanOrEqual(b.clear!.left + 0.5);
    expect(b.clear!.right).toBeLessThanOrEqual(b.close!.left + 0.5);
    expect(b.close!.right).toBeLessThanOrEqual(b.field!.right + 0.5);
    // Results stay on screen below the bar.
    const panel = (await page.getByTestId('header-search-panel').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(width);
    await noHorizontalScroll(page);

    // Close, then the hidden F works again by double-tap.
    await page.getByTestId('header-search-close').tap();
    await expect(page.getByTestId('nav-search')).toBeFocused();
    await expect(page.getByTestId('wordmark')).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const f = await letterCenter(page, '[data-testid=wordmark-f]', 0);
    await page.touchscreen.tap(f.x, f.y);
    await page.waitForTimeout(120);
    await page.touchscreen.tap(f.x, f.y);
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
  });
}

test('a tapped result opens the title; tapping outside closes search', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-search').tap();
  await page.getByTestId('header-search-input').fill('north');
  await expect(page.getByTestId('header-search-result')).toHaveCount(1);
  await page.touchscreen.tap(195, 330); // Artwork, not a link.
  await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
  await page.getByTestId('nav-search').tap();
  await expect(page.getByTestId('header-search-input')).toHaveValue('north');
  await page.getByTestId('header-search-result').tap();
  await expect(page).toHaveURL(/\/title\/northbound-signal$/);
});

test('header hides while scrolling down and returns on the way up', async ({ page }) => {
  await page.goto('/');
  const header = page.getByTestId('masthead');
  for (const y of [100, 300, 500, 700]) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(60);
  }
  await expect(header).toHaveAttribute('data-hidden', '');
  // A few pixels of jitter (or rubber-banding) do not bring it back.
  await page.evaluate(() => window.scrollTo(0, window.scrollY - 4));
  await page.waitForTimeout(80);
  await expect(header).toHaveAttribute('data-hidden', '');
  await page.evaluate(() => window.scrollTo(0, window.scrollY - 40));
  await expect(header).not.toHaveAttribute('data-hidden');
});

test('posters show their title and a play action without hover', async ({ page }) => {
  await page.goto('/');
  const card = page.getByTestId('row-films').locator('.poster-card').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator('.poster-card__name')).toBeVisible();
  const play = card.getByTestId('poster-play');
  await expect(play).toBeVisible();
  const box = (await play.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  await play.tap();
  await expect(page).toHaveURL(/\/watch\//);
});
