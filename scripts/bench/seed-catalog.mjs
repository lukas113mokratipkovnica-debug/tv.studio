#!/usr/bin/env node
// Builds a repeatable, realistically sized catalog for benchmarks and load tests in an
// isolated folder (its own database and media root). Nothing here touches the development
// database or any external service.
//
//   node scripts/bench/seed-catalog.mjs [--dir=var/bench/catalog] [--films=2400] [--series=400] [--seed=42]
//
// Contents (deterministic for a given seed):
//   - the five demo titles (imported with the real importer from var/demo-build),
//   - Big Buck Bunny (the real 1080p film) when it is in the development media library
//     (linked, not copied; featured, so the home page hero is a real film),
//   - generated films and series that reuse the demo artwork and video through symlinks:
//     about 70% are playable, the rest are catalog-only (no source); 3% have no artwork,
//   - 60 days of anonymous playback analytics, so the owner statistics have real volume.
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, rmSync, symlinkSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { repoRoot } from '../lib-env.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const dir = resolve(repoRoot, args.dir ?? 'var/bench/catalog');
const FILMS = Number(args.films ?? 2400);
const SERIES = Number(args.series ?? 400);
let state = Number(args.seed ?? 42) >>> 0;
// --api: the API binary that creates the schema (the baseline build for before/after runs).
const api = resolve(repoRoot, args.api ?? 'server/build/milf-studios-api');
const demoBuild = join(repoRoot, 'var', 'demo-build');
const devMedia = join(repoRoot, 'var', 'media');

// mulberry32: small deterministic PRNG.
function rand() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const ADJ = ['Silent', 'Northern', 'Hidden', 'Last', 'Golden', 'Broken', 'Distant', 'Quiet', 'Electric', 'Paper', 'Iron', 'Winter', 'Crimson', 'Hollow', 'Bright', 'Lost', 'Velvet', 'Salt', 'Glass', 'Midnight', 'Wild', 'Second', 'Burning', 'Open', 'Falling'];
const NOUN = ['Harbor', 'Signal', 'Orchard', 'Lanterns', 'River', 'Station', 'Garden', 'Archive', 'Coast', 'Machine', 'Road', 'Tower', 'Island', 'Letters', 'Frontier', 'Mirror', 'Season', 'Echo', 'Kingdom', 'Hours', 'Bridge', 'Valley', 'Circuit', 'Shore', 'Engine'];
const PLACE = ['Lisbon', 'the North Sea', 'a mountain town', 'the old quarter', 'an empty mall', 'the night shift', 'a ferry', 'the border', 'a radio station', 'the observatory'];
const GENRES = ['Drama', 'Comedy', 'Mystery', 'Thriller', 'Documentary', 'Animation', 'Family', 'Science Fiction', 'Romance', 'Crime', 'Adventure', 'Horror'];
const RATINGS = ['G', 'PG', 'PG-13', 'R', 'TV-PG', 'TV-14', 'TV-MA'];

function sh(cmd, a, env) {
  const r = spawnSync(cmd, a, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} failed`);
  return r.stdout;
}

if (!existsSync(api) || !existsSync(demoBuild)) throw new Error('Run ./scripts/bootstrap.sh first (API build and demo media).');
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, 'media', 'library'), { recursive: true });
const env = {
  ...process.env,
  DATABASE_PATH: join(dir, 'catalog.sqlite3'),
  MEDIA_ROOT: join(dir, 'media'),
  LOG_LEVEL: 'warn',
  TMDB_READ_ACCESS_TOKEN: '',
};
sh(api, ['migrate'], env);
for (const id of readdirSync(demoBuild).sort()) sh(api, ['import', join(demoBuild, id)], env);

const db = new DatabaseSync(env.DATABASE_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
const now = Date.UTC(2026, 11, 5, 12, 0, 0);
const day = 86_400_000;

// Big Buck Bunny: the real film, hard-linked from the development library (the server
// refuses symlinks that lead outside MEDIA_ROOT, so a symlink would not play).
const bbb = join(devMedia, 'library', 'big-buck-bunny');
const hasBbb = existsSync(join(bbb, 'video.mp4'));
if (hasBbb) {
  const target = join(env.MEDIA_ROOT, 'library', 'big-buck-bunny');
  mkdirSync(target);
  for (const f of readdirSync(bbb)) if (!f.startsWith('.')) linkSync(join(bbb, f), join(target, f));
  const dev = new DatabaseSync(join(repoRoot, 'var', 'data', 'milf-studios.sqlite3'), { readOnly: true });
  const t = dev.prepare("SELECT * FROM titles WHERE id = 'big-buck-bunny'").get();
  dev.close();
  if (t) {
    db.exec('UPDATE titles SET featured = 0');
    const cols = Object.keys(t).filter((c) => c !== 'featured');
    db.prepare(`INSERT INTO titles (${cols.join(',')}, featured) VALUES (${cols.map(() => '?').join(',')}, 1)`).run(...cols.map((c) => t[c]));
    for (const g of ['Animation', 'Comedy', 'Family']) db.prepare('INSERT INTO title_genres VALUES (?, ?)').run('big-buck-bunny', g);
    db.prepare("INSERT INTO media_sources (title_id, kind, path, position) VALUES ('big-buck-bunny', 'mp4', 'library/big-buck-bunny/video.mp4', 100)").run();
  }
}

// Generated titles reuse a demo title's folder (artwork) and its video.
const movieDonors = ['the-glass-harbor', 'midnight-orchard', 'paper-lanterns'];
const donorSources = Object.fromEntries(
  movieDonors.map((id) => [id, db.prepare('SELECT kind, path, position FROM media_sources WHERE title_id = ? AND episode_id IS NULL').all(id)]),
);
const episodeSources = db.prepare("SELECT kind, path, position FROM media_sources WHERE episode_id = 'northbound-signal-s01e01'").all();
const seriesDonors = ['northbound-signal', 'quiet-hours'];

const insTitle = db.prepare(`INSERT INTO titles (id, kind, name, synopsis, year, maturity_rating, runtime_seconds, featured,
  created_at, updated_at, status, poster_mode, backdrop_mode, artwork_version, published_at, origin, release_date)
  VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'published', ?, ?, 0, ?, 'library', ?)`);
const insGenre = db.prepare('INSERT OR IGNORE INTO title_genres VALUES (?, ?)');
const insSource = db.prepare('INSERT INTO media_sources (title_id, episode_id, kind, path, position) VALUES (?, ?, ?, ?, ?)');
const insEpisode = db.prepare(`INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds,
  has_still, status, published_at, origin) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'published', ?, 'library')`);

const used = new Set(db.prepare('SELECT id FROM titles').all().map((r) => r.id));
function slug(name, year) {
  let id = `${name}-${year}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  for (let n = 2; used.has(id); n++) id = `${name}-${year}-${n}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  used.add(id);
  return id;
}
function synopsis() {
  return `In ${pick(PLACE)}, a ${pick(['retired pilot', 'night-shift nurse', 'young archivist', 'radio host', 'ferry captain', 'lighthouse keeper'])} finds ${pick(['a letter that was never sent', 'a signal nobody else can hear', 'a door that should not exist', 'an old film reel', 'a missing map'])}, and ${pick(['a quiet week', 'a long winter', 'an ordinary summer', 'one strange night'])} turns into ${pick(['a search for the truth', 'an unlikely friendship', 'a race against time', 'a reckoning with the past'])}.`;
}

let playable = 0;
let catalogOnly = 0;
let episodesTotal = 0;
db.exec('BEGIN');
for (let i = 0; i < FILMS + SERIES; i++) {
  const series = i >= FILMS;
  const year = int(1975, 2026);
  const name = `${pick(ADJ)} ${pick(NOUN)}${rand() < 0.25 ? ` ${pick(['II', 'Returns', 'Rising', 'Again'])}` : ''}`;
  const id = slug(name, year);
  const created = now - int(0, 900) * day - int(0, day);
  const art = rand() < 0.97;
  const donor = series ? pick(seriesDonors) : pick(movieDonors);
  if (art) symlinkSync(join(env.MEDIA_ROOT, 'library', donor), join(env.MEDIA_ROOT, 'library', id));
  const runtime = series ? null : int(75, 160) * 60;
  insTitle.run(id, series ? 'series' : 'movie', name, synopsis(), year, pick(RATINGS), runtime, created, created,
    art ? 'library' : 'none', art ? 'library' : 'none', created, `${year}-0${int(1, 9)}-1${int(0, 9)}`);
  const genres = new Set([pick(GENRES), pick(GENRES)]);
  for (const g of genres) insGenre.run(id, g);
  const isPlayable = rand() < 0.7;
  if (series) {
    const seasons = int(1, 5);
    for (let s = 1; s <= seasons; s++) {
      const count = int(6, 12);
      for (let e = 1; e <= count; e++) {
        const epId = `${id}-s${String(s).padStart(2, '0')}e${String(e).padStart(2, '0')}`;
        insEpisode.run(epId, id, s, e, `${pick(ADJ)} ${pick(NOUN)}`, synopsis(), int(22, 58) * 60, created + (s * 30 + e) * day);
        episodesTotal++;
        if (isPlayable) for (const src of episodeSources) insSource.run(id, epId, src.kind, src.path, src.position);
      }
    }
  } else if (isPlayable) {
    for (const src of donorSources[donor]) insSource.run(id, null, src.kind, src.path, src.position);
  }
  isPlayable ? playable++ : catalogOnly++;
}
db.exec('COMMIT');

// 60 days of playback analytics (sessions, watch time, hourly rollups).
const titleIds = db.prepare("SELECT id FROM titles WHERE status = 'published'").all().map((r) => r.id);
const insSession = db.prepare(`INSERT INTO playback_sessions (id, viewer_id, title_id, episode_id, started_at, last_event_at,
  active, watched_ms, ended_at) VALUES (?, ?, ?, NULL, ?, ?, 0, ?, ?)`);
const insWatch = db.prepare('INSERT OR IGNORE INTO watch_time VALUES (?, ?, ?, ?)');
const insHourly = db.prepare(`INSERT INTO title_hourly (hour_start, title_id, starts, watched_ms) VALUES (?, ?, 1, ?)
  ON CONFLICT (hour_start, title_id) DO UPDATE SET starts = starts + 1, watched_ms = watched_ms + excluded.watched_ms`);
const SESSIONS = Number(args.sessions ?? 60_000);
db.exec('BEGIN');
for (let i = 0; i < SESSIONS; i++) {
  const start = now - int(0, 60 * 24) * 3_600_000 - int(0, 3_599_999);
  const watched = int(30, 5400) * 1000;
  const title = titleIds[Math.floor(Math.pow(rand(), 2.2) * titleIds.length)]; // A few titles are popular.
  const sid = `seed-${i}`;
  insSession.run(sid, `viewer-${int(1, 9000)}`, title, start, start + watched, watched, start + watched);
  const hour = Math.floor(start / 3_600_000) * 3_600_000;
  insWatch.run(sid, title, hour, watched);
  insHourly.run(hour, title, watched);
}
db.exec('COMMIT');
db.exec('PRAGMA optimize; VACUUM;');
const counts = db.prepare("SELECT (SELECT COUNT(*) FROM titles) titles, (SELECT COUNT(*) FROM episodes) episodes, (SELECT COUNT(*) FROM media_sources) sources, (SELECT COUNT(*) FROM playback_sessions) sessions").get();
db.close();
console.log(JSON.stringify({ dir, ...counts, generatedPlayable: playable, generatedCatalogOnly: catalogOnly, generatedEpisodes: episodesTotal, bigBuckBunny: hasBbb, seed: Number(args.seed ?? 42) }));
