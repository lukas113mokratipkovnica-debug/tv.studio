import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, test, type APIRequestContext } from '@playwright/test';

import { enterPassword, MEDIA_ROOT, OWNER_PASSWORD, REMOTE_ORIGIN, signInApi, waitForPlayback } from './helpers';

// Catalog Sync end to end: an import goes to the review queue, a draft stays private, and
// an episode published after the three checks appears in search, on the home page and on
// its series page, and plays. Runs serially: it changes the shared test catalog and
// removes what it added at the end.

test.describe.configure({ mode: 'serial' });

const CSV = [
  'id,type,title,year,series_id,series_title,season,episode,episode_title,release_date,source_url',
  'tmdb:movie:990001,movie,E2E Drift Line,2026,,,,,,2026-11-28,https://listing.example/movie/990001-e2e-drift-line-2026',
  'tmdb:series:990002:s1e3,episode,,,tmdb:series:990002,Northbound Signal,1,3,Lantern Relay,2026-12-01,',
].join('\n');

/**
 * Fixture: the demo series was published when the test catalog was imported, minutes
 * ago. "New Episodes" lists episodes published at least an hour after their series, so
 * the series' publication time is moved back two hours for this test, then restored.
 */
function shiftSeriesPublication(hours: number) {
  const db = new DatabaseSync(process.env.E2E_DATABASE_PATH ?? '');
  try {
    db.prepare("UPDATE titles SET published_at = published_at + ? WHERE id = 'northbound-signal'").run(hours * 3_600_000);
  } finally {
    db.close();
  }
}

async function owner(request: APIRequestContext) {
  const session = await signInApi(request, OWNER_PASSWORD);
  return { 'X-CSRF-Token': session.csrfToken };
}

async function itemId(request: APIRequestContext, q: string) {
  const list = await (await request.get(`/api/ops/sync/items?q=${encodeURIComponent(q)}`)).json();
  expect(list.items.length, `candidate "${q}"`).toBe(1);
  return list.items[0].id as number;
}

test('import twice, keep drafts private, publish a checked episode, then play it from its series page', async ({ page, request }) => {
  const headers = await owner(request);

  // 1. Import: one new movie, one new episode of a series that is already in the catalog.
  const first = await request.post('/api/owner/sync/import', { data: CSV, headers: { ...headers, 'Content-Type': 'text/csv' } });
  expect(first.status()).toBe(200);
  const run = (await first.json()).run;
  expect(run).toMatchObject({ status: 'succeeded', newMovies: 1, newEpisodes: 1 });
  // The same import again creates nothing.
  const second = (await (await request.post('/api/owner/sync/import', { data: CSV, headers: { ...headers, 'Content-Type': 'text/csv' } })).json()).run;
  expect(second).toMatchObject({ newMovies: 0, newSeries: 0, newEpisodes: 0, unchanged: 2 });

  const movieItem = await itemId(request, 'E2E Drift Line');
  const episodeItem = await itemId(request, 'Lantern Relay');
  const episodeDetail = await (await request.get(`/api/owner/sync/items/${episodeItem}`, { headers })).json();
  expect(episodeDetail.matchedTitleId).toBe('northbound-signal'); // Attached to the existing series.

  // 2. Drafts: invisible to viewers.
  const movieDraft = await (await request.post(`/api/owner/sync/items/${movieItem}/draft`, { data: {}, headers })).json();
  const episodeDraft = await (await request.post(`/api/owner/sync/items/${episodeItem}/draft`, { data: {}, headers })).json();
  const movieId = movieDraft.draftTitleId as string;
  const episodeId = episodeDraft.draftEpisodeId as string;
  expect(episodeId).toBe('northbound-signal-s01e03');
  shiftSeriesPublication(-2);
  try {
    expect((await request.get(`/api/catalog/titles/${movieId}`)).status()).toBe(404);
    expect((await (await request.get('/api/catalog/titles?q=Drift%20Line')).json()).total).toBe(0);
    expect((await (await request.get('/api/catalog/titles?q=Lantern%20Relay')).json()).total).toBe(0);
    const before = await (await request.get('/api/catalog/titles/northbound-signal')).json();
    expect(before.seasons[0].episodes.map((e: { id: string }) => e.id)).not.toContain(episodeId);
    expect((await request.post(`/api/owner/sync/items/${episodeItem}/publish`, { headers })).status()).toBe(409);

    // 3. The three checks: approved source, confirmed permission, playback check.
    const sourceUrl = `${REMOTE_ORIGIN}/vod/northbound-signal/s01e03.mp4`;
    const added = await request.post('/api/owner/sources', {
      data: { titleId: 'northbound-signal', episodeId, url: sourceUrl, label: 'E2E CDN' },
      headers,
    });
    expect(added.status()).toBe(201);
    // The response is the owner's title detail; find the new source under its episode.
    const detail = (await added.json()) as { seasons: { episodes: { id: string; sources: { id: number; url?: string; path?: string }[] }[] }[] };
    const sourceId = detail.seasons.flatMap((season) => season.episodes).find((e) => e.id === episodeId)!.sources[0].id;
    expect(
      (await request.post('/api/owner/publication/rights', {
        data: { titleId: 'northbound-signal', episodeId, confirmed: true, note: 'E2E licence' },
        headers,
      })).status(),
    ).toBe(200);
    expect(
      (await request.post('/api/owner/publication/playback-check', { data: { titleId: 'northbound-signal', episodeId, sourceId }, headers })).status(),
    ).toBe(200);
    expect((await request.post(`/api/owner/sync/items/${episodeItem}/publish`, { headers })).status()).toBe(200);

    // 4. Visible at once (no rebuild or restart): search, home "New Episodes", series page.
    const found = await (await request.get('/api/catalog/titles?q=Lantern%20Relay')).json();
    expect(found.items.map((t: { id: string }) => t.id)).toEqual(['northbound-signal']);
    const home = await (await request.get('/api/catalog/home')).json();
    expect(home.newEpisodes[0]).toMatchObject({ id: episodeId, titleId: 'northbound-signal' });
    // Revalidation: an unchanged home page answers 304, a changed one does not.
    const etag = (await request.get('/api/catalog/home')).headers()['etag'];
    expect((await request.get('/api/catalog/home', { headers: { 'If-None-Match': etag } })).status()).toBe(304);

    const body = readFileSync(join(MEDIA_ROOT, 'library', 'northbound-signal', 'northbound-signal-s01e02', 'video.mp4'));
    await page.route(`${REMOTE_ORIGIN}/**`, async (route) => {
      const range = route.request().headers()['range'];
      const m = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
      await route.fulfill({
        status: m ? 206 : 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          ...(m ? { 'Content-Range': `bytes ${start}-${end}/${body.length}` } : {}),
        },
        body: body.subarray(start, end + 1),
      });
    });
    // The New Episodes card links to that episode.
    await page.goto('/');
    const card = page.locator(`[data-testid=new-episode-card][data-episode-id="${episodeId}"]`);
    await expect(card.locator('a')).toHaveAttribute('href', `/watch/northbound-signal?episode=${episodeId}`);
    // Played from the series page.
    await page.goto('/title/northbound-signal');
    const row = page.getByTestId('episode-link').filter({ hasText: 'Lantern Relay' });
    await expect(row).toBeVisible();
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/watch/northbound-signal\\?episode=${episodeId}$`));
    await waitForPlayback(page, 1);

    // 5. Owner Panel, Catalog Sync: the metrics reflect the import and the publication.
    await page.unroute(`${REMOTE_ORIGIN}/**`);
    await page.goto('/owner?tab=sync');
    await enterPassword(page, OWNER_PASSWORD);
    await expect(page.getByTestId('sync-glance')).toBeVisible();
    await expect(page.getByTestId('sync-published')).toContainText('1');
    await expect(page.getByTestId('sync-episodes-added')).toContainText('1');
    await expect(page.getByTestId('sync-last-success')).not.toContainText('Never');
    await expect(page.getByTestId('sync-coverage')).toBeVisible();
  } finally {
    // Leave the shared catalog as the other tests expect it.
    shiftSeriesPublication(2);
    await request.delete(`/api/owner/episodes/${episodeId}`, { headers });
    await request.delete(`/api/owner/titles/${movieId}`, { data: { confirmName: 'E2E Drift Line' }, headers });
  }
});
