import { expect, test } from '@playwright/test';

import { noHorizontalScroll, waitForPlayback } from './helpers';

test.describe('Browsing', () => {
  test('home page shows the featured title, Films, and Series', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('MILF Studios');
    expect(await page.getAttribute('html', 'lang')).toBe('en-US');
    const hero = page.getByTestId('hero');
    await expect(hero.getByRole('heading', { level: 1 })).toHaveText('The Glass Harbor');
    await expect(hero.getByText(/abandoned harbor/)).toBeVisible();
    await expect(page.getByTestId('watch-now')).toHaveText(/Watch Now/);
    await expect(page.getByTestId('browse-path')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Films', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Series', exact: true })).toBeVisible();
    // No playback history yet, so no Continue Watching row.
    await expect(page.getByTestId('row-continue-watching')).toHaveCount(0);
    await expect(page.getByTestId('footer-developer')).toHaveText('Developed by Lucas');
    await expect(page.getByTestId('footer-community')).toHaveText('Special credits to MILF Community');
    // The community credit is the very last line of the footer.
    expect(await page.locator('.colophon__inner > :last-child').getAttribute('data-testid')).toBe('footer-community');
    await expect(page.getByText(/Lucas Advanced Technologies|MILF COMMUNITY/)).toHaveCount(0);
  });

  test('images reserve space, the featured image loads first, and posters lazy-load', async ({ page }) => {
    await page.goto('/');
    const heroImage = page.locator('.stage__image');
    await expect(heroImage).toHaveAttribute('fetchpriority', 'high');
    expect(await heroImage.getAttribute('loading')).not.toBe('lazy');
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

  test('header navigation opens Films and Series', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main', exact: true });
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(0);
    await page.getByTestId('nav-series').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Series');
    await expect(page.getByTestId('nav-series')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('nav-films')).not.toHaveAttribute('aria-current', 'page');
    await page.getByTestId('nav-films').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Films');
    // Private Access is never linked from public pages.
    for (const path of ['/', '/browse', '/search', '/title/northbound-signal']) {
      await page.goto(path);
      await expect(page.getByTestId('hero').or(page.locator('h1')).first()).toBeVisible();
      await expect(page.locator('a[href*="admin"], a[href^="/owner"], a[href^="/moderator"]')).toHaveCount(0);
    }
  });

  test('rows support keyboard navigation', async ({ page }) => {
    await page.goto('/');
    const first = page.getByTestId('row-films').getByTestId('poster-card').first();
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('row-films').getByTestId('poster-card').nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('row-films').getByTestId('poster-card').last()).toBeFocused();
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
    await expect(page.getByTestId('play-button')).toHaveText(/Play S1:E1/);
    await expect(page.getByTestId('play-detail')).toContainText('Static on the Line');
    await expect(page.getByTestId('season-select')).toHaveCount(0); // One season: shown as a label.
  });

  test('journey: home → search → movie details → playback', async ({ page }) => {
    await page.goto('/');
    // Header search: the field opens in place with the cursor in it.
    await page.getByTestId('nav-search').click();
    await expect(page.getByTestId('header-search-input')).toBeFocused();
    await page.getByTestId('header-search-input').fill('orchard');
    await expect(page.getByTestId('header-search-result')).toHaveCount(1);
    // Enter with no result highlighted opens the full results page.
    await page.getByTestId('header-search-input').press('Enter');
    await expect(page).toHaveURL(/\/search\?q=orchard$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Results for “orchard”');
    await page.getByTestId('results').getByTestId('poster-card').first().click();
    await expect(page).toHaveURL(/\/title\/midnight-orchard$/);
    await expect(page.getByTestId('play-button')).toHaveText(/Watch Now/);
    await page.getByTestId('play-button').click();
    await expect(page).toHaveURL(/\/watch\/midnight-orchard$/);
    const first = await waitForPlayback(page, 1);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => document.querySelector('video')!.currentTime)).toBeGreaterThan(first + 1);
    // Back returns to the search results with the query intact.
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=orchard$/);
    await expect(page.getByTestId('search-input')).toHaveValue('orchard');
  });

  test('desktop pages have no horizontal scroll at 1440 px', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const path of ['/', '/search?q=a', '/title/northbound-signal', '/watch/paper-lanterns']) {
      await page.goto(path);
      await page.waitForTimeout(400);
      await noHorizontalScroll(page);
    }
  });

  test('unknown pages and titles show a friendly message', async ({ page }) => {
    await page.goto('/title/does-not-exist');
    await expect(page.getByText('We could not find that title.')).toBeVisible();
    await page.goto('/nowhere');
    await expect(page.getByText('This page does not exist.')).toBeVisible();
  });
});

test.describe('Series size and synopsis on the title page', () => {
  async function withTitle(page: import('@playwright/test').Page, change: (title: Record<string, unknown>) => void) {
    await page.route(/\/api\/catalog\/titles\/quiet-hours$/, async (route) => {
      const response = await route.fetch();
      const title = await response.json();
      change(title);
      await route.fulfill({ response, json: title });
    });
    await page.goto('/title/quiet-hours');
    await expect(page.getByTestId('title-facts')).toBeVisible();
  }

  test('known episodes show their count; never "0 seasons, 0 episodes"', async ({ page }) => {
    await page.goto('/title/quiet-hours');
    await expect(page.getByTestId('title-facts')).toContainText('1 season, 2 episodes');
    await expect(page.getByTestId('title-availability')).toHaveCount(0);
  });

  test('a series without an episode list says so instead of zero counts', async ({ page }) => {
    await withTitle(page, (t) => {
      t.seasons = [];
      t.seasonCount = 0;
      t.episodeCount = 0;
      t.playableEpisodeCount = 0;
    });
    await expect(page.getByTestId('title-facts')).toContainText('Episodes not listed yet');
    await expect(page.getByTestId('title-facts')).not.toContainText('0 seasons');
  });

  test('known episodes that cannot be played yet are labelled as such', async ({ page }) => {
    await withTitle(page, (t) => {
      for (const s of t.seasons as { episodes: { available: boolean }[] }[]) for (const e of s.episodes) e.available = false;
    });
    await expect(page.getByTestId('title-facts')).toContainText('1 season, 2 episodes');
    await expect(page.getByTestId('title-availability')).toHaveText('No episodes are playable yet.');
  });

  test('Read More appears only when the synopsis is actually cut off', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await withTitle(page, (t) => {
      t.synopsis = 'A short synopsis that fits on one line.';
    });
    await expect(page.getByTestId('synopsis-toggle')).toHaveCount(0);

    await page.unrouteAll();
    await page.setViewportSize({ width: 320, height: 700 });
    await withTitle(page, (t) => {
      t.synopsis = 'Night after night the archive lights come on by themselves. '.repeat(8);
    });
    const toggle = page.getByTestId('synopsis-toggle');
    await expect(toggle).toHaveText('Read More');
    await toggle.click();
    await expect(toggle).toHaveText('Show Less');
    const clipped = await page.getByTestId('synopsis').evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    expect(clipped).toBe(false);
  });
});
