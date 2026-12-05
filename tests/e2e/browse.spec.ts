import { expect, test } from '@playwright/test';

test.describe('Browsing', () => {
  test('home page shows the featured title, Movies, and TV Shows', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('MILF Studios');
    expect(await page.getAttribute('html', 'lang')).toBe('en-US');
    const hero = page.getByTestId('hero');
    await expect(hero.getByRole('heading', { level: 1 })).toHaveText('The Glass Harbor');
    await expect(hero.getByText(/abandoned harbor/)).toBeVisible();
    await expect(page.getByTestId('watch-now')).toHaveText(/Watch Now/);
    await expect(page.getByRole('heading', { name: 'Movies' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'TV Shows' })).toBeVisible();
    // No playback history yet, so no Continue Watching row.
    await expect(page.getByTestId('row-continue-watching')).toHaveCount(0);
    await expect(page.getByText('Developed by Lucas Advanced Technologies')).toBeVisible();
  });

  test('images reserve space, the featured image loads first, and posters lazy-load', async ({ page }) => {
    await page.goto('/');
    const heroImage = page.locator('.hero__image');
    await expect(heroImage).toHaveAttribute('fetchpriority', 'high');
    await expect(heroImage).toHaveAttribute('loading', 'eager');
    await expect(heroImage).toHaveAttribute('srcset', /1920w/);
    const poster = page.locator('.poster-card__image').first();
    await expect(poster).toHaveAttribute('loading', 'lazy');
    await expect(poster).toHaveAttribute('width', '480');
    await expect(poster).toHaveAttribute('height', '720');
    await expect(poster).toHaveAttribute('srcset', /240w/);
    // The frame keeps its 2:3 box before the image loads.
    const box = await page.locator('.poster-card__frame').first().boundingBox();
    expect(box && Math.abs(box.height / box.width - 1.5)).toBeLessThan(0.02);
    // No layout shift while the page settles.
    const shift = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let total = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
              if (!entry.hadRecentInput) total += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
          setTimeout(() => resolve(total), 1500);
        }),
    );
    expect(shift).toBeLessThan(0.1);
  });

  test('search finds titles by name and by episode name', async ({ page }) => {
    await page.goto('/browse');
    await page.getByTestId('search-input').fill('relay tower');
    await expect(page).toHaveURL(/q=relay\+tower/);
    await expect(page.getByTestId('results').getByTestId('poster-card')).toHaveCount(1);
    await expect(page.getByTestId('results')).toContainText('Northbound Signal');
    await page.getByTestId('search-input').fill('glass');
    await expect(page.getByTestId('results')).toContainText('The Glass Harbor');
    await page.getByTestId('search-input').fill('zzzz no match');
    await expect(page.getByText('No titles match “zzzz no match”.')).toBeVisible();
  });

  test('filters by type and genre', async ({ page }) => {
    await page.goto('/browse');
    await page.getByTestId('type-series').click();
    await expect(page).toHaveURL(/type=series/);
    await expect(page.getByTestId('results').getByTestId('poster-card')).toHaveCount(2);
    await page.getByTestId('type-movie').click();
    await expect(page.getByTestId('results').getByTestId('poster-card')).toHaveCount(3);
    await page.getByTestId('genre-select').selectOption('Mystery');
    await expect(page.getByTestId('results').getByTestId('poster-card')).toHaveCount(1);
    await expect(page.getByTestId('results')).toContainText('The Glass Harbor');
    await page.getByTestId('type-all').click();
    await expect(page.getByTestId('results').getByTestId('poster-card')).toHaveCount(2);
    await expect(page.getByTestId('result-count')).toHaveText('2 titles');
  });

  test('header navigation opens Movies and TV Shows', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'TV Shows' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('TV Shows');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Movies' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Movies');
    // Admin links never appear in public navigation.
    await expect(page.locator('a[href*="admin"]')).toHaveCount(0);
  });

  test('rows support keyboard navigation', async ({ page }) => {
    await page.goto('/');
    const first = page.getByTestId('row-movies').getByTestId('poster-card').first();
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('row-movies').getByTestId('poster-card').nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('row-movies').getByTestId('poster-card').last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/title\/the-glass-harbor$/);
  });

  test('title page shows details and seasons', async ({ page }) => {
    await page.goto('/title/northbound-signal');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Northbound Signal');
    await expect(page.getByTestId('episode-link')).toHaveCount(2);
    await expect(page.getByTestId('episode-link').nth(1)).toContainText('2. The Relay Tower');
    await expect(page.getByTestId('play-button')).toHaveText(/Play Episode 1/);
  });

  test('unknown pages and titles show a friendly message', async ({ page }) => {
    await page.goto('/title/does-not-exist');
    await expect(page.getByText('We could not find that title.')).toBeVisible();
    await page.goto('/nowhere');
    await expect(page.getByText('This page does not exist.')).toBeVisible();
  });
});
