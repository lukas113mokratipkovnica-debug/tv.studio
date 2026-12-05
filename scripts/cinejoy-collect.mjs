#!/usr/bin/env node
// CineJoy listing collector: reads a bounded window of CineJoy's public listing pages and
// prints one listing in the catalog-check feed format (or CSV) for MILF Studios.
//
// Why a browser: CineJoy (https://cinejoy.pk/) has no feed, sitemap or API. Its robots.txt
// allows all paths, but the listings are rendered in the browser, so this script opens the
// public pages in headless Chromium and reads what a visitor sees.
//
// What it keeps (metadata only):
//   * movies and series: the TMDB ID and year from the page address
//     (/movie/<tmdbId>-<slug>-<year>), and the title shown on the card;
//   * episodes: season and episode numbers and the episode title, for series that are on
//     air, from the latest season, and only episodes that have already aired.
// What it never touches: CineJoy's access key or API calls, stream links, player pages
// (/watch/...), images, or viewer data. Images, fonts and media are not even downloaded.
//
// Usage:
//   node scripts/cinejoy-collect.mjs [--format feed|csv] [--out file]
//        [--movie-loads 3] [--series-loads 3] [--on-air-series 25] [--episodes-per-series 10]
//        [--delay 1500]
// Long-running daily shows list hundreds of episodes in one season, so only the most
// recent aired episodes of each series are kept (--episodes-per-series; 0 keeps all).
//
// Exit codes: 0 done; 2 bad arguments or no browser; 3 CineJoy unreachable; 4 the pages
// no longer look as expected (structure changed). Messages go to stderr in English; the
// listing goes to stdout (or --out), so the API can run this as DISCOVERY_COLLECTOR_COMMAND.

import { writeFileSync } from 'node:fs';

const BASE = 'https://cinejoy.pk';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 catalog-check';

function parseArgs(argv) {
  const opts = { format: 'feed', out: '', movieLoads: 3, seriesLoads: 3, onAirSeries: 25, episodesPerSeries: 10, delay: 1500 };
  const numeric = {
    '--movie-loads': 'movieLoads',
    '--series-loads': 'seriesLoads',
    '--on-air-series': 'onAirSeries',
    '--episodes-per-series': 'episodesPerSeries',
    '--delay': 'delay',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--format') opts.format = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else if (numeric[arg]) opts[numeric[arg]] = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('Usage: node scripts/cinejoy-collect.mjs [--format feed|csv] [--out file] [--movie-loads N] [--series-loads N] [--on-air-series N] [--episodes-per-series N] [--delay ms]\n');
      process.exit(0);
    } else fail(2, `Unknown argument: ${arg}`);
  }
  if (!['feed', 'csv'].includes(opts.format)) fail(2, '--format must be feed or csv.');
  for (const key of ['movieLoads', 'seriesLoads', 'onAirSeries', 'episodesPerSeries', 'delay']) {
    if (!Number.isInteger(opts[key]) || opts[key] < 0 || opts[key] > 50_000) fail(2, `--${key} must be a whole number.`);
  }
  return opts;
}

function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const log = (message) => process.stderr.write(`[cinejoy] ${message}\n`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadChromium() {
  for (const name of ['playwright-core', 'playwright', '@playwright/test']) {
    try {
      const mod = await import(name);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try the next package.
    }
  }
  fail(2, 'Playwright is not installed. Run npm install in the repository first.');
}

/** Card links on a listing page: /movie/<id>-<slug>-<year> or /series/<id>-<slug>-<year>. */
async function readCards(page) {
  return page.$$eval('a[href]', (links) =>
    links
      .map((a) => {
        const href = a.getAttribute('href') || '';
        const m = href.match(/^\/(movie|series)\/(\d+)-([a-z0-9-]*?)(?:-(\d{4}))?$/);
        if (!m) return null;
        const name =
          a.querySelector('img[alt]')?.getAttribute('alt')?.trim() ||
          a.querySelector('h2, h3, h4')?.textContent?.trim() ||
          a.textContent?.trim().split('\n')[0]?.trim() ||
          '';
        return { kind: m[1], id: m[2], year: m[4] ? Number(m[4]) : null, href, name };
      })
      .filter(Boolean),
  );
}

async function dismissNotices(page) {
  for (const button of await page.getByRole('button', { name: 'Got it!' }).all()) {
    await button.click({ timeout: 2000 }).catch(() => {});
  }
}

async function open(page, path, opts) {
  await pause(opts.delay);
  const response = await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch((error) => {
    throw Object.assign(new Error(`CineJoy could not be reached at ${path} (${error.message.split('\n')[0]}).`), { exitCode: 3 });
  });
  if (!response || response.status() >= 500) {
    throw Object.assign(new Error(`CineJoy answered HTTP ${response ? response.status() : 'no response'} for ${path}.`), { exitCode: 3 });
  }
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await dismissNotices(page);
}

/** Scrolls an endless listing until `loads` batches have loaded (about 20 titles each). */
async function collectListing(page, loads, opts) {
  const seen = new Map();
  let batches = 0;
  for (let i = 0; i <= loads; i++) {
    for (const card of await readCards(page)) if (!seen.has(card.href)) seen.set(card.href, card);
    if (i === loads) break;
    const before = seen.size;
    await page.mouse.wheel(0, 20_000);
    await pause(Math.max(opts.delay, 800));
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    for (const card of await readCards(page)) if (!seen.has(card.href)) seen.set(card.href, card);
    if (seen.size === before) break; // End of the listing.
    batches++;
  }
  return { cards: [...seen.values()], batches };
}

async function chooseSort(page, label) {
  // Sort menu: Popular (default), Top Rated, On Air, Airing Today.
  // The app restores the earlier scroll position; at the top the menu is not under the header.
  await page.evaluate(() => window.scrollTo(0, 0));
  await pause(400);
  await page.getByRole('button', { name: 'Popular', exact: true }).first().click({ timeout: 10_000 });
  await pause(500);
  // The menu entries are plain labels (span.menu-item-label), not buttons.
  await page.getByText(label, { exact: true }).last().click({ force: true, timeout: 10_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await pause(1200);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Reads the episode cards of the season shown on a series page. */
async function readEpisodes(page, seriesId) {
  return page.$$eval(
    'a[href^="/watch/tv/"]',
    (links, args) =>
      links
        .map((a) => {
          // Only the season and episode numbers are read from the address; it is not kept.
          const m = (a.getAttribute('href') || '').match(/^\/watch\/tv\/(\d+)\/(\d+)\/(\d+)$/);
          const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const date = text.match(new RegExp(`(${args.months.join('|')}) (\\d{1,2}), (\\d{4})`));
          return m && m[1] === args.seriesId
            ? {
                season: Number(m[2]),
                episode: Number(m[3]),
                title: a.querySelector('h3')?.textContent?.trim() || '',
                // Aired episodes show their running time ("E7 36m ..."); upcoming ones show
                // their air date, and unscheduled placeholders show neither.
                hasRuntime: /^E\d+ \d{1,3}m\b/.test(text),
                airDate: date ? `${date[3]}-${String(args.months.indexOf(date[1]) + 1).padStart(2, '0')}-${date[2].padStart(2, '0')}` : '',
              }
            : null;
        })
        .filter(Boolean),
    { seriesId, months: MONTHS },
  );
}

function splitAired(rows, season) {
  const today = new Date().toISOString().slice(0, 10);
  const inSeason = rows.filter((r) => r.season === season).sort((x, y) => x.episode - y.episode);
  const firstUpcoming = inSeason.find((r) => r.airDate && r.airDate > today);
  const aired = inSeason.filter(
    (r) => (r.airDate ? r.airDate <= today : r.hasRuntime) && (!firstUpcoming || r.episode < firstUpcoming.episode),
  );
  return { aired, upcoming: inSeason.length - aired.length };
}

/** Picks a season in the open (or closed) season menu and waits for its episodes. */
async function selectSeason(page, seriesId, season, menuOpen = false) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!menuOpen || attempt > 0) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole('button', { name: /^Season \d+$/ }).first().click({ force: true, timeout: 10_000 });
      await pause(500);
    }
    await page.locator('.menu-item-label, [role=option], li, button').getByText(new RegExp(`^Season ${season}$`)).last()
      .click({ force: true, timeout: 5000 })
      .catch(() => {});
    const shown = await page
      .waitForSelector(`a[href^="/watch/tv/${seriesId}/${season}/"]`, { timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (shown) return true;
  }
  return false;
}

/**
 * Aired episodes of the latest season that has any (a newly announced season may have
 * none yet; then the season before it is read).
 */
async function latestSeasonEpisodes(page, seriesId) {
  const seasonButton = page.getByRole('button', { name: /^Season \d+$/ }).first();
  if (!(await seasonButton.count())) {
    return { season: 1, ...splitAired(await readEpisodes(page, seriesId), 1) };
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await seasonButton.click({ force: true, timeout: 10_000 });
  await pause(500);
  const labels = await page.getByText(/^Season \d+$/).allTextContents();
  const seasons = [...new Set(labels.map((t) => Number(t.replace(/\D/g, ''))).filter((n) => n > 0 && n < 1000))].sort((x, y) => y - x);
  let result = { season: seasons[0] ?? 1, aired: [], upcoming: 0 };
  for (const [index, season] of seasons.slice(0, 2).entries()) {
    if (!(await selectSeason(page, seriesId, season, index === 0))) continue;
    const split = splitAired(await readEpisodes(page, seriesId), season);
    result = { season, aired: split.aired, upcoming: result.upcoming + split.upcoming };
    if (split.aired.length) break;
  }
  return result;
}

function toItems(cards) {
  return cards
    .filter((c) => c.name)
    .map((c) => ({
      id: `tmdb:${c.kind}:${c.id}`,
      type: c.kind,
      title: c.name,
      ...(c.year ? { year: c.year } : {}),
      url: BASE + c.href,
    }));
}

function csvField(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(items) {
  const columns = ['id', 'type', 'title', 'year', 'release_date', 'source_url', 'series_id', 'series_title', 'season', 'episode', 'episode_title'];
  const lines = [columns.join(',')];
  for (const it of items) {
    lines.push(
      [it.id, it.type, it.title ?? '', it.year ?? '', it.releaseDate ?? '', it.url ?? '', it.series?.id ?? '', it.series?.title ?? '', it.season ?? '', it.episode ?? '', it.episodeTitle ?? '']
        .map(csvField)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromium = await loadChromium();
  const executablePath = process.env.CHROMIUM_PATH || undefined;
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] }).catch((error) => fail(2, `No browser could be started: ${error.message.split('\n')[0]}`));
  const context = await browser.newContext({ userAgent: USER_AGENT, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  // Metadata only: never download pictures, fonts or media.
  await context.route('**/*', (route) => (['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort() : route.continue()));
  const page = await context.newPage();
  const startedAt = new Date();
  const coverage = {
    source: 'cinejoy',
    site: BASE,
    checkedAt: startedAt.toISOString(),
    timeZone: 'UTC',
    listings: [],
    seriesOpened: 0,
    seasonsRead: 0,
    episodesAired: 0,
    episodesUpcomingSkipped: 0,
    episodesOlderSkipped: 0,
    limits: {
      movieLoads: opts.movieLoads,
      seriesLoads: opts.seriesLoads,
      onAirSeries: opts.onAirSeries,
      episodesPerSeries: opts.episodesPerSeries,
    },
    notCovered:
      'Titles beyond the loaded window of each endless listing; earlier seasons and older episodes of on-air series; episodes of series that are not on air.',
  };
  const items = new Map();
  const add = (item) => {
    if (!items.has(item.id)) items.set(item.id, item);
  };
  try {
    // 1. Movies: the Popular listing (CineJoy's default order).
    await open(page, '/movies', opts);
    const movies = await collectListing(page, opts.movieLoads, opts);
    coverage.listings.push({ listing: '/movies (Popular)', loads: movies.batches + 1, titles: movies.cards.length });
    toItems(movies.cards.filter((c) => c.kind === 'movie')).forEach(add);

    // 2. Series: Popular, then On Air (airing within a week) and Airing Today.
    await open(page, '/series', opts);
    const popular = await collectListing(page, opts.seriesLoads, opts);
    coverage.listings.push({ listing: '/series (Popular, with New Seasons Airing)', loads: popular.batches + 1, titles: popular.cards.length });
    toItems(popular.cards.filter((c) => c.kind === 'series')).forEach(add);
    const onAir = new Map();
    for (const label of ['On Air', 'Airing Today']) {
      await open(page, '/series', opts);
      await chooseSort(page, label);
      const listing = await collectListing(page, 1, opts);
      coverage.listings.push({ listing: `/series (${label})`, loads: listing.batches + 1, titles: listing.cards.length });
      for (const card of listing.cards.filter((c) => c.kind === 'series')) onAir.set(card.id, card);
      toItems(listing.cards.filter((c) => c.kind === 'series')).forEach(add);
    }
    if (items.size === 0) {
      throw Object.assign(new Error('No titles were found on the CineJoy listing pages; their structure may have changed.'), { exitCode: 4 });
    }

    // 3. Episodes: latest season of each series that is on air (bounded).
    for (const card of [...onAir.values()].slice(0, opts.onAirSeries)) {
      try {
        await open(page, card.href, opts);
        const seriesTitle = (await page.locator('h1').first().textContent({ timeout: 5000 }).catch(() => ''))?.trim() || card.name;
        const { season, aired, upcoming } = await latestSeasonEpisodes(page, card.id);
        coverage.seriesOpened++;
        coverage.seasonsRead++;
        coverage.episodesUpcomingSkipped += upcoming;
        const kept = opts.episodesPerSeries > 0 ? aired.slice(-opts.episodesPerSeries) : aired;
        coverage.episodesOlderSkipped += aired.length - kept.length;
        for (const ep of kept) {
          coverage.episodesAired++;
          add({
            id: `tmdb:series:${card.id}:s${ep.season}e${ep.episode}`,
            type: 'episode',
            series: { id: `tmdb:series:${card.id}`, title: seriesTitle },
            season: ep.season,
            episode: ep.episode,
            ...(ep.title ? { episodeTitle: ep.title } : {}),
            url: BASE + card.href,
          });
        }
        log(`${seriesTitle}: season ${season}, ${aired.length} aired (${kept.length} kept), ${upcoming} upcoming.`);
      } catch (error) {
        if (error.exitCode === 3) throw error;
        log(`Skipped ${card.href}: ${error.message.split('\n')[0]}`);
      }
    }
  } catch (error) {
    if (process.env.CINEJOY_DEBUG_SHOT) await page.screenshot({ path: process.env.CINEJOY_DEBUG_SHOT }).catch(() => {});
    if (process.env.CINEJOY_DEBUG_SHOT) log(String(error.stack).slice(0, 600));
    await browser.close().catch(() => {});
    fail(error.exitCode || 3, error.message.split('\n')[0]);
  }
  await browser.close();
  coverage.finishedAt = new Date().toISOString();
  const list = [...items.values()];
  coverage.counts = {
    movies: list.filter((i) => i.type === 'movie').length,
    series: list.filter((i) => i.type === 'series').length,
    episodes: list.filter((i) => i.type === 'episode').length,
  };
  const output = opts.format === 'csv' ? toCsv(list) : `${JSON.stringify({ items: list, coverage })}\n`;
  if (opts.out) writeFileSync(opts.out, output);
  else process.stdout.write(output);
  log(`Done: ${coverage.counts.movies} movies, ${coverage.counts.series} series, ${coverage.counts.episodes} aired episodes.`);
  if (opts.out && opts.format === 'csv') writeFileSync(`${opts.out}.coverage.json`, `${JSON.stringify(coverage, null, 2)}\n`);
}

main();
