import { expect, test, type Page } from '@playwright/test';

import { noHorizontalScroll, openPrivateAccess } from './helpers';

// Floating header, header search, and scroll reveal (desktop Chromium; touch and narrow
// screens are covered in header-mobile.spec.ts).

const masthead = (page: Page) => page.getByTestId('masthead');

async function headerShown(page: Page) {
  // Wait for the slide to finish, then report whether the bar is on screen.
  await page.waitForTimeout(350);
  return masthead(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.bottom > 0 && getComputedStyle(el).opacity === '1';
  });
}

async function wheel(page: Page, dy: number, steps = 1) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, dy / steps);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(120);
}

test.describe('Floating header', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('shows on entry, hides on a deliberate scroll down, returns on scroll up, never shifts content', async ({ page }) => {
    await page.goto('/');
    await page.mouse.move(720, 600);
    expect(await headerShown(page)).toBe(true);
    const heroTop = async () => page.getByTestId('hero').evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const before = await heroTop();

    // Near the top it stays.
    await wheel(page, 40);
    expect(await headerShown(page)).toBe(true);
    // A deliberate scroll down hides it.
    await wheel(page, 500, 5);
    await expect(masthead(page)).toHaveAttribute('data-hidden', '');
    expect(await headerShown(page)).toBe(false);
    // A tiny upward correction does not bring it back…
    await wheel(page, -6);
    expect(await headerShown(page)).toBe(false);
    // …a real upward scroll does, promptly.
    await wheel(page, -60, 2);
    expect(await headerShown(page)).toBe(true);
    // Rapid direction changes end in the right state.
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, 200);
      await page.mouse.wheel(0, -200);
    }
    await wheel(page, 400, 4);
    expect(await headerShown(page)).toBe(false);
    // The header is fixed: hiding it never moved the page.
    expect(await heroTop()).toBe(before);
    // Back at the top it is always visible.
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await headerShown(page)).toBe(true);
  });

  test('keyboard focus inside a hidden header brings it back', async ({ page }) => {
    await page.goto('/');
    await page.mouse.move(720, 600);
    await wheel(page, 600, 6);
    expect(await headerShown(page)).toBe(false);
    await page.getByTestId('nav-films').focus();
    expect(await headerShown(page)).toBe(true);
  });

  test('the header keeps a thin silver edge and sits inside the safe area inset', async ({ page }) => {
    await page.goto('/');
    const bar = page.locator('.masthead__bar');
    const style = await bar.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { border: cs.borderTopWidth, backdrop: cs.backdropFilter, top: el.getBoundingClientRect().top, left: el.getBoundingClientRect().left };
    });
    expect(style.border).toBe('1px');
    expect(style.backdrop).toContain('blur');
    expect(style.top).toBeGreaterThan(0);
    expect(style.left).toBeGreaterThan(0);
  });
});

test.describe('Header search', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('opens to the left from the icon, keeps the logo still, and finds titles live', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByTestId('nav-search');
    await expect(trigger).toHaveAccessibleName('Search');
    const icon = (await trigger.boundingBox())!;
    expect(icon.width).toBeGreaterThanOrEqual(44);
    expect(icon.height).toBeGreaterThanOrEqual(44);
    const logoBefore = (await page.getByTestId('wordmark').boundingBox())!;

    await trigger.click();
    const input = page.getByTestId('header-search-input');
    await expect(input).toBeFocused();
    await page.waitForTimeout(400);
    const field = (await page.getByTestId('header-search-field').boundingBox())!;
    // Right edge anchored at the icon's right edge; the field extends to the left.
    expect(Math.abs(field.x + field.width - (icon.x + icon.width))).toBeLessThanOrEqual(2);
    expect(field.x).toBeLessThan(icon.x - 200);
    const logoAfter = (await page.getByTestId('wordmark').boundingBox())!;
    expect(logoAfter.x).toBe(logoBefore.x);
    await expect(page.getByTestId('wordmark')).toBeVisible();

    await input.fill('glass');
    await expect(page.getByTestId('header-search-result')).toHaveCount(1);
    await expect(page.getByTestId('header-search-result')).toContainText('The Glass Harbor');
    await expect(page.getByTestId('header-search-status')).toHaveText('1 result');
    // Keyboard selection through the listbox.
    await input.press('ArrowDown');
    const firstId = await page.getByTestId('header-search-result').getAttribute('id');
    await expect(input).toHaveAttribute('aria-activedescendant', firstId!);
    await expect(page.getByTestId('header-search-result')).toHaveAttribute('aria-selected', 'true');
    await input.press('ArrowDown');
    await expect(page.getByTestId('header-search-all')).toHaveAttribute('aria-selected', 'true');
    await input.press('ArrowUp');
    await input.press('Enter');
    await expect(page).toHaveURL(/\/title\/the-glass-harbor$/);
    // A new page closes search.
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    await noHorizontalScroll(page);
  });

  test('empty results, clear, Escape returns focus to the icon, and a click outside closes', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-search').click();
    const input = page.getByTestId('header-search-input');
    await input.fill('zzzz no such film');
    await expect(page.getByTestId('header-search-status')).toHaveText('No titles match “zzzz no such film”.');
    await page.getByTestId('header-search-clear').click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(page.getByTestId('header-search-panel')).toBeHidden();

    await page.keyboard.press('Escape');
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    await expect(page.getByTestId('nav-search')).toBeFocused();
    await expect(page.getByTestId('nav-search')).toHaveAttribute('aria-expanded', 'false');

    await page.getByTestId('nav-search').click();
    await expect(input).toBeFocused();
    await page.mouse.click(700, 600);
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    // Closed, the field is inert: Tab never lands in it.
    await expect(page.getByTestId('header-search-field')).toHaveAttribute('inert', '');
  });

  test('older responses never replace results for a newer query; slow searches say so', async ({ page }) => {
    await page.route(/\/api\/catalog\/titles\?/, async (route) => {
      const q = new URL(route.request().url()).searchParams.get('q');
      if (q === 'quiet') await new Promise((r) => setTimeout(r, 1500));
      if (q === 'lanterns') await new Promise((r) => setTimeout(r, 3200));
      try {
        await route.continue();
      } catch {
        // The app aborted the request.
      }
    });
    await page.goto('/');
    await page.getByTestId('nav-search').click();
    const input = page.getByTestId('header-search-input');
    await input.fill('quiet');
    await page.waitForTimeout(400); // The slow request is in flight.
    await input.fill('glass');
    await expect(page.getByTestId('header-search-result')).toContainText('The Glass Harbor');
    await page.waitForTimeout(1600); // Long after the stale response would have arrived.
    await expect(page.getByTestId('header-search-result')).toHaveCount(1);
    await expect(page.getByTestId('header-search-result')).toContainText('The Glass Harbor');

    await input.fill('lanterns');
    await expect(page.getByTestId('header-search-status')).toHaveText('Searching…');
    await expect(page.getByTestId('header-search-status')).toHaveText('Still searching…', { timeout: 4000 });
    await expect(page.getByTestId('header-search-result')).toContainText('Paper Lanterns', { timeout: 6000 });
  });

  test('hover opens without focus; icon, field and results keep it open; leaving closes it', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByTestId('nav-search');
    const icon = (await trigger.boundingBox())!;
    await trigger.hover();
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(1);
    // Hover never steals focus.
    await expect(page.getByTestId('header-search-input')).not.toBeFocused();
    await page.waitForTimeout(400);
    const field = (await page.getByTestId('header-search-field').boundingBox())!;
    expect(Math.abs(field.x + field.width - (icon.x + icon.width))).toBeLessThanOrEqual(1);
    // The icon did not move and sits at the right end of the open field.
    const iconOpen = (await trigger.boundingBox())!;
    expect(iconOpen).toEqual(icon);
    expect(iconOpen.x).toBeGreaterThan(field.x + field.width - 50);
    // Move across the field: still open.
    await page.mouse.move(field.x + 30, field.y + field.height / 2, { steps: 6 });
    await page.waitForTimeout(500);
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(1);
    // Leave: it closes, and the page never scrolled sideways.
    await page.mouse.move(400, 600, { steps: 4 });
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    await noHorizontalScroll(page);

    // Click into it, type, and move down into the results: stays open.
    await trigger.hover();
    await page.getByTestId('header-search-input').click();
    await page.keyboard.type('glass');
    const result = page.getByTestId('header-search-result').first();
    await expect(result).toBeVisible();
    const panel = (await page.getByTestId('header-search-panel').boundingBox())!;
    // The results share the field's fixed right edge.
    expect(Math.abs(panel.x + panel.width - (icon.x + icon.width))).toBeLessThanOrEqual(1);
    const r = (await result.boundingBox())!;
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 8 });
    await page.waitForTimeout(500);
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(1);
    await page.mouse.move(300, 700, { steps: 4 });
    await page.waitForTimeout(500);
    // Typed and focused: leaving with the pointer does not close it; Escape does.
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    // The header stayed visible throughout.
    await expect(page.getByTestId('masthead')).not.toHaveAttribute('data-hidden', /.*/);
  });

  test('rapid open and close leaves one consistent state and no stuck focus', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByTestId('nav-search');
    for (let i = 0; i < 6; i++) {
      await trigger.click();
      await page.keyboard.press('Escape');
    }
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.getByTestId('header-search-field')).toHaveAttribute('inert', '');
    for (let i = 0; i < 5; i++) {
      await trigger.hover();
      await page.mouse.move(400, 600);
    }
    await page.waitForTimeout(600);
    await expect(page.locator('.masthead-search.is-open')).toHaveCount(0);
    await trigger.click();
    await expect(page.getByTestId('header-search-input')).toBeFocused();
    await noHorizontalScroll(page);
  });

  test('the hidden F still opens Private Access after search closes', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-search').click();
    await page.getByTestId('header-search-input').fill('glass');
    await page.keyboard.press('Escape');
    await openPrivateAccess(page);
    await page.keyboard.press('Escape');
    // A single click on F does nothing.
    await page.getByTestId('wordmark-f').click();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
  });
});

test.describe('Scroll reveal', () => {
  test('incoming shelves start soft, sharpen as they cross the band, and only once', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByTestId('row-series')).toBeAttached();
    // The hero and anything above the band are crisp from the start.
    await expect(page.getByTestId('hero')).not.toHaveAttribute('data-reveal');
    const pending = page.locator('[data-reveal="pending"]');
    expect(await pending.count()).toBeGreaterThan(0);
    const row = page.getByTestId('row-series');
    await expect(row).toHaveAttribute('data-reveal', 'pending');
    // Pending is soft but never blank.
    const opacity = await row.evaluate((el) => Number(getComputedStyle(el).opacity));
    expect(opacity).toBeGreaterThan(0.3);
    // Scrolling it above the band reveals it.
    await row.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 400));
    await expect(row).not.toHaveAttribute('data-reveal', 'pending');
    await expect(row).not.toHaveAttribute('data-reveal', { timeout: 2000 });
    await expect.poll(() => row.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
    // Once per visit: scrolling away and back does not soften it again.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await expect(row).not.toHaveAttribute('data-reveal');
    // The footer credits are never part of the effect.
    await expect(page.locator('.colophon[data-reveal], .colophon [data-reveal]')).toHaveCount(0);
  });

  test('a fast jump to the bottom leaves no soft rows behind', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByTestId('row-series')).toBeAttached();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator('[data-reveal="pending"]')).toHaveCount(0, { timeout: 2000 });
  });

  test('keyboard focus makes a shelf readable at once', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const row = page.getByTestId('row-series');
    await expect(row).toHaveAttribute('data-reveal', 'pending');
    await row.getByTestId('poster-card').first().evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await expect(row).not.toHaveAttribute('data-reveal');
  });

  test('reduced motion: nothing is ever soft', async ({ browser }) => {
    const context = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
      storageState: { cookies: [], origins: [{ origin: new URL(test.info().project.use.baseURL!).origin, localStorage: [{ name: 'milfStudios.introSeen', value: 'x' }] }] },
    });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByTestId('row-series')).toBeAttached();
    await expect(page.locator('[data-reveal]')).toHaveCount(0);
    await context.close();
  });
});

test.describe('No horizontal overflow', () => {
  for (const width of [320, 390, 768, 1440]) {
    test(`public pages at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 700 ? 760 : 900 });
      for (const path of ['/', '/browse?type=movie', '/search?q=a', '/title/northbound-signal', '/title/paper-lanterns', '/watch/paper-lanterns']) {
        await page.goto(path);
        await page.waitForTimeout(300);
        await noHorizontalScroll(page);
      }
    });
  }
});
