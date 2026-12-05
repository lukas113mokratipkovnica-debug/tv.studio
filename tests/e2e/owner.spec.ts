import { expect, test, type Page } from '@playwright/test';

import { enterPassword, MODERATOR_PASSWORD, OWNER_PASSWORD, REMOTE_ORIGIN } from './helpers';

async function ownerPanel(page: Page, tab?: string) {
  await page.goto(tab ? `/owner?tab=${tab}` : '/owner');
  await enterPassword(page, OWNER_PASSWORD);
  await expect(page.getByTestId('owner-panel')).toBeVisible();
}

test.describe('Owner Panel', () => {
  test('overview shows live, reports, access, catalog, and system health', async ({ page }) => {
    await ownerPanel(page);
    for (const id of ['live-card', 'reports-summary', 'access-card', 'catalog-health', 'system-health']) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    await expect(page.getByTestId('watching-now')).toContainText('viewers');
    await expect(page.getByTestId('system-health')).toContainText(REMOTE_ORIGIN);
  });

  test('analytics: chart with units, ranges, table view, and top titles', async ({ page }) => {
    await ownerPanel(page, 'analytics');
    await expect(page.getByText(/Watch time per day \((hours|minutes|seconds), UTC\)/)).toBeVisible();
    await page.getByTestId('range-24h').click();
    await expect(page.getByText(/Watch time per hour/)).toBeVisible();
    await expect(page.getByTestId('hours-watched')).toContainText('last 24 hours');
    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(page.locator('.chart + table, figure table')).toBeVisible();
    await page.getByTestId('range-30d').click();
    await expect(page.getByTestId('hours-watched')).toContainText('last 30 days');
  });

  test('catalog: create a draft series, add an episode with a remote source and captions, publish, then delete with the stated effect', async ({ page }) => {
    await ownerPanel(page, 'catalog');
    await page.getByRole('button', { name: 'New Title' }).click();
    const form = page.getByTestId('new-title-form');
    await form.getByLabel('Type').selectOption('series');
    await form.getByLabel('Name').fill('E2E Harbor Lights');
    await form.getByLabel('Synopsis').fill('A test series created by the browser tests.');
    await form.getByRole('button', { name: 'Create Draft' }).click();
    await expect(page.getByTestId('title-editor')).toBeVisible();
    await expect(page.getByTestId('title-status')).toHaveText('Draft');

    // Drafts are invisible to viewers.
    expect((await page.request.get('/api/catalog/titles/e2e-harbor-lights')).status()).toBe(404);

    const episode = page.getByTestId('new-episode-form');
    await episode.getByLabel('Name').fill('Pilot');
    await episode.getByLabel('Runtime (minutes)').fill('42');
    await episode.getByLabel('Synopsis').fill('The first light comes on.');
    await episode.getByRole('button', { name: 'Add Episode' }).click();
    const editor = page.getByTestId('episode-editor').first();
    await expect(editor).toContainText('S1:E1');
    await expect(editor).toContainText('No source');
    await editor.locator('summary').click();

    // An unapproved origin is refused with a clear message.
    await editor.getByTestId('source-url').fill('https://evil.example/video.m3u8');
    await editor.getByTestId('source-add').click();
    await expect(editor.locator('.inline-error')).toContainText('is not in MEDIA_ALLOWED_ORIGINS');
    const longUrl = `${REMOTE_ORIGIN}/hls/pilot/master.m3u8?token=${'a%2Fb%3D'.repeat(200)}`;
    await editor.getByTestId('source-url').fill(longUrl);
    await editor.getByTestId('source-add').click();
    await expect(editor.getByTestId('source-row')).toHaveCount(1);
    await expect(editor.getByTestId('source-row')).toContainText('Remote');

    await editor.getByTestId('caption-file').setInputFiles({
      name: 'pilot.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello from the harbor.\n'),
    });
    await editor.getByTestId('caption-upload').click();
    await expect(editor.locator('.chip-list')).toContainText('English');

    await page.getByTestId('toggle-publish').click();
    await expect(page.getByTestId('title-status')).toHaveText('Published');
    const playback = await (await page.request.get('/api/playback/e2e-harbor-lights?episode=e2e-harbor-lights-s01e01')).json();
    expect(playback.sources[0].url).toBe(longUrl);
    expect(playback.captions[0].url).toMatch(/\.vtt$/);

    await page.getByTestId('delete-title').click();
    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog.getByTestId('delete-effect')).toContainText('1 episode(s)');
    await expect(dialog.getByTestId('delete-effect')).toContainText('1 video source(s)');
    await expect(dialog.getByTestId('delete-effect')).toContainText('1 caption track(s)');
    await expect(dialog.getByTestId('confirm-action')).toBeDisabled();
    await dialog.getByTestId('confirm-input').fill('E2E Harbor');
    await expect(dialog.getByTestId('confirm-action')).toBeDisabled();
    await dialog.getByTestId('confirm-input').fill('E2E Harbor Lights');
    await dialog.getByTestId('confirm-action').click();
    await expect(page.getByTestId('catalog-manager')).toBeVisible();
    expect((await page.request.get('/api/catalog/titles/e2e-harbor-lights')).status()).toBe(404);
  });

  test('unpublishing hides a title from viewers until it is published again', async ({ page }) => {
    await ownerPanel(page, 'catalog');
    await page.locator('[data-testid=catalog-open][data-title-id=quiet-hours]').click();
    await page.getByTestId('toggle-publish').click();
    await expect(page.getByTestId('title-status')).toHaveText('Draft');
    expect((await page.request.get('/api/playback/quiet-hours')).status()).toBe(404);
    await page.getByTestId('toggle-publish').click();
    await expect(page.getByTestId('title-status')).toHaveText('Published');
    expect((await page.request.get('/api/catalog/titles/quiet-hours')).status()).toBe(200);
  });

  test('activity shows actions by access level with session IDs', async ({ page }) => {
    await ownerPanel(page, 'activity');
    await expect(page.getByTestId('activity-table')).toContainText('Owner');
    await expect(page.getByTestId('activity-table')).toContainText(/OWN-[A-Z0-9]{6}/);
    await expect(page.getByTestId('activity')).toContainText('never an individual person');
  });
});

test.describe('Moderator Panel', () => {
  test('a playback failure appears in the queue and can be acknowledged with a note, then resolved', async ({ page, request }) => {
    await request.post('/api/playback/events', {
      data: { type: 'error', playbackId: `mod-ui-${Date.now()}`, viewerId: 'e2e-viewer-0003', titleId: 'paper-lanterns', errorCode: 'stalled', errorMessage: 'stalled' },
    });
    await page.goto('/moderator');
    await enterPassword(page, MODERATOR_PASSWORD);
    const item = page.getByTestId('incident').filter({ hasText: 'Paper Lanterns' }).filter({ hasText: 'Playback stalled' });
    await expect(item).toBeVisible();
    await expect(item).toContainText('Began');
    await item.getByTestId('incident-add-note').click();
    await item.getByTestId('incident-note-input').fill('Looking into the stream host.');
    await item.getByTestId('incident-save-note').click();
    await expect(item.getByTestId('incident-note')).toContainText('Looking into the stream host.');
    await item.getByTestId('incident-acknowledge').click();
    await expect(page.getByTestId('incident').filter({ hasText: 'Looking into the stream host.' })).toHaveAttribute('data-status', 'acknowledged');
    await page.getByTestId('incident').filter({ hasText: 'Looking into the stream host.' }).getByTestId('incident-resolve').click();
    await page.getByTestId('incident-filter-resolved').click();
    await expect(page.getByTestId('incident').filter({ hasText: 'Looking into the stream host.' })).toHaveAttribute('data-status', 'resolved');
    // No owner sections are rendered for moderators.
    await expect(page.locator('[data-testid^=owner-tab-]')).toHaveCount(0);
  });
});
