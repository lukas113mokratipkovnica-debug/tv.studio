import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The first-visit intro (web/src/lib/intro.ts, web/src/intro/). Runs in the desktop
// project and in the iPhone 13 profile (Chromium with touch emulation; see
// playwright.config.ts). Every test here starts with an empty browser profile.
test.use({ storageState: { cookies: [], origins: [] } });

const KEY = 'milfStudios.introSeen';
const MOVIE = '/title/the-glass-harbor';

/** Records every intro overlay that is ever inserted, and intro chunk requests. */
async function watchIntro(context: BrowserContext) {
  const sceneRequests: string[] = [];
  context.on('request', (request) => {
    if (/\/assets\/scene-[^/]+\.(js|css)$/.test(request.url())) sceneRequests.push(request.url());
  });
  await context.addInitScript(() => {
    const seen = { overlays: 0 };
    (window as unknown as { __intro: typeof seen }).__intro = seen;
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.classList.contains('intro')) seen.overlays++;
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
  return { sceneRequests };
}

const overlaysSeen = (page: Page) => page.evaluate(() => (window as unknown as { __intro: { overlays: number } }).__intro.overlays);
const isTouch = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches);

async function doubleActivateF(page: Page) {
  const box = await page.getByTestId('wordmark-f').boundingBox();
  if (!box) throw new Error('F not found');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (await isTouch(page)) {
    await page.touchscreen.tap(x, y);
    await page.waitForTimeout(120);
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.dblclick(x, y);
  }
}

test.describe('First-visit intro', () => {
  test('plays once on the home page, locks the page, and unlocks itself at 10 s', async ({ page, context }) => {
    const watch = await watchIntro(context);
    const started = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const intro = page.getByTestId('intro');
    await expect(intro).toBeVisible();
    // The flag is stored as soon as the intro starts.
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).not.toBeNull();
    await expect(intro).toHaveClass(/intro--ready/);
    expect(watch.sceneRequests.length).toBeGreaterThan(0);

    // The requested page loads underneath, but is inert.
    await expect(page.getByTestId('hero')).toBeAttached();
    expect(await page.evaluate(() => document.getElementById('root')!.inert)).toBe(true);
    // Silent: the scene has no audio or video elements.
    expect(await page.locator('.intro audio, .intro video').count()).toBe(0);

    // Background cannot scroll (wheel, keyboard, touch) or take focus.
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 900);
    await page.keyboard.press('PageDown');
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      const inPage = await page.evaluate(() => document.getElementById('root')!.contains(document.activeElement));
      expect(inPage).toBe(false);
    }

    // The decorative scene cannot open Private Access, and neither can the real F under the glass.
    await doubleActivateF(page);
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);

    const heroBefore = await page.getByTestId('hero').boundingBox();
    // Unlocks automatically at the 10-second deadline.
    await expect(intro).toHaveCount(0, { timeout: 14_000 });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThan(9_000);
    expect(elapsed).toBeLessThan(13_000);
    expect(await page.evaluate(() => document.documentElement.dataset.introEnded)).toBe('deadline');
    expect(await page.evaluate(() => document.getElementById('root')!.inert)).toBe(false);
    // No layout shift or scroll jump on release.
    expect(await page.getByTestId('hero').boundingBox()).toEqual(heroBefore);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Normal scrolling and focus are back.
    if (await isTouch(page)) {
      await page.evaluate(() => window.scrollBy(0, 400));
    } else {
      await page.mouse.wheel(0, 600);
    }
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500); // Let the masthead settle after the scroll.
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.getElementById('root')!.contains(document.activeElement))).toBe(true);

    // The focused "Skip to content" link appears over the header; drop focus first.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // The real header F still opens Private Access.
    await doubleActivateF(page);
    await expect(page.getByTestId('private-access-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('private-access-dialog')).toHaveCount(0);
    if (!(await isTouch(page))) {
      await page.getByTestId('wordmark-f').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('private-access-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
    }

    // Retired: refresh, a new tab in the same profile, and navigation never show it again.
    await page.reload();
    await expect(page.getByTestId('hero')).toBeVisible();
    const fresh = await context.newPage();
    await fresh.goto(MOVIE);
    await expect(fresh.getByTestId('play-button')).toBeVisible();
    await fresh.waitForTimeout(700);
    expect(await overlaysSeen(page)).toBe(0);
    expect(await overlaysSeen(fresh)).toBe(0);
    const requestsAfterFirstVisit = watch.sceneRequests.length;
    await fresh.goto('/');
    await fresh.waitForTimeout(500);
    expect(await overlaysSeen(fresh)).toBe(0);
    expect(watch.sceneRequests.length).toBe(requestsAfterFirstVisit);
  });

  test('direct title entry plays over the title page; refresh halfway retires it', async ({ page, context }) => {
    const watch = await watchIntro(context);
    await page.goto(MOVIE, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('intro')).toBeVisible();
    await expect(page.getByTestId('play-button')).toBeAttached();
    await page.waitForTimeout(5_000);
    const before = watch.sceneRequests.length;
    await page.reload();
    await expect(page.getByTestId('play-button')).toBeVisible();
    await page.waitForTimeout(600);
    expect(await overlaysSeen(page)).toBe(0);
    expect(watch.sceneRequests.length).toBe(before);
    // Interaction works at once after the refresh.
    await page.getByTestId('play-button').click();
    await expect(page).toHaveURL(/\/watch\//);
  });

  test('Skip intro (button) releases the page at once', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('intro')).toHaveClass(/intro--ready/);
    if (await isTouch(page)) await page.getByTestId('intro-skip').tap();
    else {
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('intro-skip')).toBeFocused();
      await page.keyboard.press('Enter');
    }
    await expect(page.getByTestId('intro')).toHaveCount(0, { timeout: 1_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.introEnded)).toBe('skip');
    await page.getByRole('link', { name: 'Series' }).first().click();
    await expect(page).toHaveURL(/type=series/);
  });

  test('Escape skips the intro', async ({ page }) => {
    test.skip(await isTouch(page), 'Keyboard check runs in the desktop project.');
    await page.goto('/');
    await expect(page.getByTestId('intro')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('intro')).toHaveCount(0, { timeout: 1_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.introEnded)).toBe('escape');
  });

  test('reduced motion shows a brief static wordmark without throws', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const started = Date.now();
    await page.goto('/');
    await expect(page.getByTestId('intro')).toHaveClass(/intro--reduced/);
    await expect(page.locator('.intro-scene--still')).toBeAttached();
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll('.intro-letter__body')].flatMap((el) => el.getAnimations()).length,
    );
    expect(moving).toBe(0);
    await expect(page.getByTestId('intro')).toHaveCount(0, { timeout: 5_000 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).not.toBeNull();
    await context.close();
  });

  test('blocked localStorage opens the website normally', async ({ page, context }) => {
    await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Blocked', 'SecurityError');
        },
      });
    });
    const watch = await watchIntro(context);
    await page.goto('/');
    await expect(page.getByTestId('hero')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await overlaysSeen(page)).toBe(0);
    expect(watch.sceneRequests).toHaveLength(0);
    await page.getByTestId('hero-details').click();
    await expect(page).toHaveURL(/\/title\//);
  });

  test('a tab that returns from the background after the deadline unlocks at once', async ({ page, context }) => {
    // Background tabs throttle timers; simulate a deadline timer that has not fired yet.
    await context.addInitScript(() => {
      const original = window.setTimeout;
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) =>
        (ms ?? 0) >= 9_000 ? 0 : original(fn, ms, ...rest)) as typeof window.setTimeout;
    });
    await page.goto('/');
    await expect(page.getByTestId('intro')).toBeVisible();
    await page.waitForTimeout(10_300);
    await expect(page.getByTestId('intro')).toBeVisible(); // Timer "throttled".
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('intro')).toHaveCount(0, { timeout: 1_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.introEnded)).toBe('deadline');
  });

  test('autoplay waits on a direct /watch visit, then the video plays', async ({ page }) => {
    test.skip(await isTouch(page), 'Playback is covered in the desktop project.');
    await page.goto('/watch/the-glass-harbor');
    await expect(page.getByTestId('intro')).toBeVisible();
    await page.waitForTimeout(3_000);
    const during = await page.evaluate(() => {
      const v = document.querySelector('video');
      return v ? { paused: v.paused, time: v.currentTime } : null;
    });
    if (during) {
      expect(during.paused).toBe(true);
      expect(during.time).toBeLessThan(0.2);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('intro')).toHaveCount(0);
    const video = page.locator('video');
    // Muted autoplay may still need a gesture in some browsers; the player shows a button.
    if (await video.evaluate((v: HTMLVideoElement) => v.paused)) await page.locator('video').click({ force: true });
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(1);
  });

  test('private access routes never show the intro', async ({ page, context }) => {
    const watch = await watchIntro(context);
    for (const path of ['/owner', '/moderator', '/admin']) {
      await page.goto(path);
      await page.waitForTimeout(300);
    }
    expect(await overlaysSeen(page)).toBe(0);
    expect(watch.sceneRequests).toHaveLength(0);
    // Still a first visit for the public site.
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBeNull();
  });

  test('stays retired after a browser restart with the same profile', async ({ playwright, baseURL }) => {
    const profile = mkdtempSync(join(tmpdir(), 'milf-intro-profile-'));
    try {
      let context = await playwright.chromium.launchPersistentContext(profile, { baseURL });
      let page = context.pages()[0] ?? (await context.newPage());
      await page.goto('/');
      await expect(page.getByTestId('intro')).toBeVisible();
      await page.keyboard.press('Escape');
      await context.close();

      context = await playwright.chromium.launchPersistentContext(profile, { baseURL });
      const watch = await watchIntro(context);
      page = context.pages()[0] ?? (await context.newPage());
      await page.goto('/');
      await expect(page.getByTestId('hero')).toBeVisible();
      await page.waitForTimeout(500);
      expect(await overlaysSeen(page)).toBe(0);
      expect(watch.sceneRequests).toHaveLength(0);
      await context.close();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  test('footer shows both credit lines', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Escape');
    const last = page.getByTestId('footer-community');
    await last.scrollIntoViewIfNeeded();
    await expect(page.getByTestId('footer-developer')).toHaveText('Developed by Lucas');
    await expect(page.getByTestId('footer-developer')).toBeVisible();
    await expect(last).toHaveText('Special credits to MILF Community');
    await expect(last).toBeVisible();
    // Legible: full-size text, never clipped.
    for (const id of ['footer-developer', 'footer-community']) {
      const size = await page.getByTestId(id).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(size).toBeGreaterThanOrEqual(14);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
  });

  test('credits appear in the lower left during the hold and fade with the final reveal', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('intro')).toHaveClass(/intro--ready/);
    const credits = page.getByTestId('intro-credits');
    await expect(credits.locator('p')).toHaveText(['Developed by Lucas', 'Special credits to MILF Community']);
    // Read the timeline at exact moments by seeking every intro animation.
    const at = (ms: number) =>
      page.evaluate((t) => {
        for (const a of document.querySelector('.intro')!.getAnimations({ subtree: true })) {
          a.pause();
          a.currentTime = t;
        }
        const seen = (el: Element) => {
          let o = 1;
          for (let n: Element | null = el; n && !n.classList.contains('intro'); n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
          return Math.round(o * 100) / 100;
        };
        const [one, two] = [...document.querySelectorAll('.intro-credits__line')];
        return { one: seen(one), two: seen(two) };
      }, ms);
    expect(await at(5_600)).toEqual({ one: 0, two: 0 }); // Not before the hold.
    const early = await at(6_500); // The first line leads...
    expect(early.one).toBeGreaterThan(0.6);
    expect(early.two).toBeLessThan(0.05);
    expect(await at(8_000)).toEqual({ one: 1, two: 1 }); // ...both during the hold...
    const late = await at(9_500); // ...and they fade with the wordmark.
    expect(late.one).toBeLessThan(0.1);

    // Lower left, small, clear of Skip; the centre wordmark stays dominant.
    const box = (await credits.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x).toBeLessThan(viewport.width * 0.2);
    expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.75);
    const skip = (await page.getByTestId('intro-skip').boundingBox())!;
    const overlap = box.x < skip.x + skip.width && skip.x < box.x + box.width && box.y < skip.y + skip.height && skip.y < box.y + box.height;
    expect(overlap).toBe(false);
    const sizes = await page.evaluate(() => ({
      credit: parseFloat(getComputedStyle(document.querySelector('.intro-credits')!).fontSize),
      studios: parseFloat(getComputedStyle(document.querySelector('.intro-scene__studios')!).fontSize),
    }));
    expect(sizes.credit).toBeLessThan(sizes.studios);
  });

  test('reduced motion shows the credits complete, without movement', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('intro')).toHaveClass(/intro--ready/);
    await expect(page.getByTestId('intro-credits').locator('p')).toHaveCount(2);
    const lineAnimations = await page.evaluate(() => document.querySelector('.intro-credits__line')!.getAnimations().length);
    expect(lineAnimations).toBe(0);
    await context.close();
  });

  test('footer slogan sits under the wordmark; the old tagline is gone', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Escape');
    const slogan = page.getByTestId('footer-slogan');
    await expect(slogan).toHaveText('Press play. Feel the frame.');
    const mark = (await page.locator('.colophon__mark').boundingBox())!;
    const box = (await slogan.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(mark.y + mark.height - 1);
    await expect(page.getByTestId('footer-copyright')).toHaveText(/^© \d{4} MILF Studios$/);
    await expect(page.locator('body')).not.toContainText('no account needed');
    expect(await page.locator('meta[name=description]').getAttribute('content')).not.toContain('no account');
  });
});
