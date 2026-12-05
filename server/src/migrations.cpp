#include "migrations.hpp"

#include <ctime>

#include <vector>

#include "logger.hpp"
#include "security.hpp"

namespace milf {
namespace {

struct Migration {
  int version;
  const char* name;
  const char* sql;
};

const std::vector<Migration>& migrations() {
  static const std::vector<Migration> list = {
      {1, "create catalog, admin, and analytics tables", R"SQL(
CREATE TABLE titles (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('movie', 'series')),
  name TEXT NOT NULL,
  synopsis TEXT NOT NULL,
  year INTEGER NOT NULL,
  maturity_rating TEXT NOT NULL DEFAULT 'NR',
  runtime_seconds INTEGER,
  featured INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE title_genres (
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  genre TEXT NOT NULL,
  PRIMARY KEY (title_id, genre)
);
CREATE INDEX idx_title_genres_genre ON title_genres(genre);

CREATE TABLE episodes (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL CHECK (season_number >= 1),
  episode_number INTEGER NOT NULL CHECK (episode_number >= 1),
  name TEXT NOT NULL,
  synopsis TEXT NOT NULL,
  runtime_seconds INTEGER NOT NULL,
  has_still INTEGER NOT NULL DEFAULT 0,
  UNIQUE (title_id, season_number, episode_number)
);

CREATE TABLE media_sources (
  id INTEGER PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_id TEXT REFERENCES episodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('hls', 'mp4')),
  path TEXT NOT NULL
);
CREATE INDEX idx_media_sources_owner ON media_sources(title_id, episode_id);

CREATE TABLE caption_tracks (
  id INTEGER PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_id TEXT REFERENCES episodes(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  label TEXT NOT NULL,
  path TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_caption_tracks_owner ON caption_tracks(title_id, episode_id);

CREATE TABLE admins (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_sign_in_at INTEGER
);

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_admin_sessions_expires ON admin_sessions(expires_at);

CREATE TABLE playback_sessions (
  id TEXT PRIMARY KEY,
  viewer_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  episode_id TEXT,
  started_at INTEGER NOT NULL,
  last_event_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  watched_ms INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER
);
CREATE INDEX idx_playback_sessions_started ON playback_sessions(started_at);
CREATE INDEX idx_playback_sessions_active ON playback_sessions(active, last_event_at);

CREATE TABLE watch_time (
  session_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  hour_start INTEGER NOT NULL,
  watched_ms INTEGER NOT NULL,
  PRIMARY KEY (session_id, hour_start)
);
CREATE INDEX idx_watch_time_hour ON watch_time(hour_start);

CREATE TABLE playback_errors (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  episode_id TEXT,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  UNIQUE (session_id, code)
);
CREATE INDEX idx_playback_errors_time ON playback_errors(occurred_at);
)SQL"},
      {2, "add hourly per-title analytics rollup", R"SQL(
-- One row per title per UTC hour. The dashboard reads only this table, so its cost
-- depends on titles x hours in the range, not on the number of playback sessions.
CREATE TABLE title_hourly (
  hour_start INTEGER NOT NULL,
  title_id TEXT NOT NULL,
  starts INTEGER NOT NULL DEFAULT 0,
  watched_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_start, title_id)
) WITHOUT ROWID;

INSERT INTO title_hourly (hour_start, title_id, starts, watched_ms)
SELECT hour_start, title_id, SUM(starts), SUM(watched_ms) FROM (
  SELECT started_at - (started_at % 3600000) AS hour_start, title_id, COUNT(*) AS starts, 0 AS watched_ms
    FROM playback_sessions GROUP BY 1, 2
  UNION ALL
  SELECT hour_start, title_id, 0, SUM(watched_ms) FROM watch_time GROUP BY 1, 2
) GROUP BY hour_start, title_id;
)SQL"},
      {3, "add private access roles, operations, and catalog management", R"SQL(
-- One password per role. Only salted Argon2id hashes are stored.
CREATE TABLE access_credentials (
  role TEXT PRIMARY KEY CHECK (role IN ('owner', 'moderator')),
  password_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  origin TEXT NOT NULL
);

-- Transition from the single-administrator model: the oldest existing administrator's
-- password hash becomes the owner password, so the owner keeps access. The admins table
-- itself is kept unchanged.
INSERT INTO access_credentials (role, password_hash, updated_at, origin)
SELECT 'owner', password_hash, created_at, 'migrated from administrator account'
FROM admins ORDER BY created_at, id LIMIT 1;

CREATE TABLE access_sessions (
  token_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('owner', 'moderator')),
  audit_id TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_access_sessions_role ON access_sessions(role, expires_at);

-- Old administrator sessions end; sign in again through the private entrance.
DELETE FROM admin_sessions;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  role TEXT NOT NULL,
  audit_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_audit_log_at ON audit_log(at);

-- Operational reports: playback errors grouped by title, episode and error code.
CREATE TABLE incidents (
  id INTEGER PRIMARY KEY,
  title_id TEXT NOT NULL,
  episode_id TEXT,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 0,
  sample_message TEXT NOT NULL DEFAULT '',
  acknowledged_at INTEGER,
  acknowledged_by TEXT,
  resolved_at INTEGER,
  resolved_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  note_updated_at INTEGER,
  note_by TEXT
);
CREATE UNIQUE INDEX idx_incidents_active ON incidents(title_id, COALESCE(episode_id, ''), code)
  WHERE status != 'resolved';
CREATE INDEX idx_incidents_last_seen ON incidents(last_seen_at);

INSERT INTO incidents (title_id, episode_id, code, status, first_seen_at, last_seen_at, occurrences, sample_message)
SELECT title_id, episode_id, code, 'open', MIN(occurred_at), MAX(occurred_at), COUNT(*), MAX(message)
FROM playback_errors GROUP BY title_id, COALESCE(episode_id, ''), code;

-- Catalog management. Existing titles stay published with their library artwork.
ALTER TABLE titles ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft'));
ALTER TABLE titles ADD COLUMN poster_mode TEXT NOT NULL DEFAULT 'library' CHECK (poster_mode IN ('library', 'remote', 'none'));
ALTER TABLE titles ADD COLUMN poster_url TEXT NOT NULL DEFAULT '';
ALTER TABLE titles ADD COLUMN backdrop_mode TEXT NOT NULL DEFAULT 'library' CHECK (backdrop_mode IN ('library', 'remote', 'none'));
ALTER TABLE titles ADD COLUMN backdrop_url TEXT NOT NULL DEFAULT '';
ALTER TABLE titles ADD COLUMN artwork_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_titles_status ON titles(status, kind);

-- Sources: 'library' files below MEDIA_ROOT (path) or 'remote' HTTPS URLs (path holds
-- the full URL) from MEDIA_ALLOWED_ORIGINS. Lower position plays first.
ALTER TABLE media_sources ADD COLUMN origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library', 'remote'));
ALTER TABLE media_sources ADD COLUMN label TEXT NOT NULL DEFAULT '';
ALTER TABLE media_sources ADD COLUMN position INTEGER NOT NULL DEFAULT 100;
UPDATE media_sources SET position = CASE kind WHEN 'hls' THEN 100 ELSE 110 END;

-- Captions: 'library' (importer) or 'upload' (Owner Panel). Re-imports keep uploads.
ALTER TABLE caption_tracks ADD COLUMN origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library', 'upload'));
)SQL"},
      {4, "add publication dates, publication checks, and catalog discovery", R"SQL(
-- Publication dates drive the "Recently Added" and "New Episodes" shelves. Existing
-- published titles and episodes are dated by their import time (titles.created_at).
ALTER TABLE titles ADD COLUMN published_at INTEGER;
UPDATE titles SET published_at = created_at WHERE status = 'published';
-- Where a title came from: 'library' (importer), 'owner' (Owner Panel), 'discovery'
-- (created from a catalog discovery candidate; publication checks always apply).
ALTER TABLE titles ADD COLUMN origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library', 'owner', 'discovery'));

-- Episodes gain a publication status; every existing episode stays published.
ALTER TABLE episodes ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft'));
ALTER TABLE episodes ADD COLUMN published_at INTEGER;
ALTER TABLE episodes ADD COLUMN origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library', 'owner', 'discovery'));
UPDATE episodes SET published_at = (SELECT t.created_at FROM titles t WHERE t.id = episodes.title_id);
CREATE INDEX idx_episodes_published ON episodes(status, published_at);
CREATE INDEX idx_titles_published ON titles(status, published_at);

-- Publication checks for a title (episode_id NULL) or one episode: the owner's
-- confirmation of streaming permission and the latest successful playback check.
-- Changing a playback source clears the check.
CREATE TABLE publication_checks (
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_key TEXT NOT NULL DEFAULT '',
  rights_confirmed_at INTEGER,
  rights_note TEXT NOT NULL DEFAULT '',
  rights_by TEXT NOT NULL DEFAULT '',
  playback_checked_at INTEGER,
  playback_source_id INTEGER,
  PRIMARY KEY (title_id, episode_key)
);

-- Catalog discovery. Every listing entry ever seen, with discovery dates kept apart
-- from the release date the source reports (if any). Never holds playback URLs.
CREATE TABLE discovery_items (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('feed', 'csv')),
  source_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('movie', 'series', 'episode')),
  title TEXT NOT NULL,
  year INTEGER,
  series_key TEXT NOT NULL DEFAULT '',
  series_title TEXT NOT NULL DEFAULT '',
  season INTEGER,
  episode INTEGER,
  episode_title TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  release_date TEXT NOT NULL DEFAULT '',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  first_run_id INTEGER,
  last_run_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('baseline', 'new', 'needs_review', 'duplicate', 'in_catalog', 'matched',
                                         'drafted', 'published', 'dismissed')),
  review_reason TEXT NOT NULL DEFAULT '',
  duplicate_of INTEGER REFERENCES discovery_items(id) ON DELETE SET NULL,
  matched_title_id TEXT,
  matched_episode_id TEXT,
  draft_title_id TEXT,
  draft_episode_id TEXT,
  edited_fields TEXT NOT NULL DEFAULT '',
  owner_note TEXT NOT NULL DEFAULT '',
  flag_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE (source_key)
);
CREATE INDEX idx_discovery_items_status ON discovery_items(status, first_seen_at);
CREATE INDEX idx_discovery_items_match ON discovery_items(kind, year);

-- One row per sync attempt (scheduled, manual, or CSV import).
CREATE TABLE discovery_runs (
  id INTEGER PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual', 'csv', 'console')),
  channel TEXT NOT NULL CHECK (channel IN ('feed', 'csv', 'none')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'baseline', 'succeeded', 'failed', 'interrupted', 'skipped')),
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  items_seen INTEGER NOT NULL DEFAULT 0,
  new_movies INTEGER NOT NULL DEFAULT 0,
  new_series INTEGER NOT NULL DEFAULT 0,
  new_episodes INTEGER NOT NULL DEFAULT 0,
  duplicates_skipped INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0,
  triggered_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_discovery_runs_started ON discovery_runs(started_at);

-- Moderator and owner mismatch reports on discovery items.
CREATE TABLE discovery_flags (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES discovery_items(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  audit_id TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

-- Single-row settings and the run lock (a lease, so a crashed run cannot block forever).
CREATE TABLE discovery_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  feed_url TEXT NOT NULL DEFAULT '',
  feed_label TEXT NOT NULL DEFAULT '',
  schedule_paused INTEGER NOT NULL DEFAULT 0,
  baseline_at INTEGER,
  baseline_feed_url TEXT NOT NULL DEFAULT '',
  last_success_at INTEGER,
  last_success_items INTEGER NOT NULL DEFAULT 0,
  lock_run_id INTEGER,
  lock_expires_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO discovery_state (id) VALUES (1);
)SQL"},
      {5, "add a focal point for each backdrop", R"SQL(
-- Where the subject of the backdrop sits, as "x y" percentages of its width and height
-- (for example "62 35"). Empty means the default crop. Phones crop the wide image to a
-- tall frame around this point so a face stays in view.
ALTER TABLE titles ADD COLUMN backdrop_focus TEXT NOT NULL DEFAULT '';
)SQL"},
      {6, "keep release date and first discovery apart from publication, and record listing coverage", R"SQL(
-- Three separate dates: release_date (as the source lists it, YYYY-MM-DD or empty),
-- first_discovered_at (first seen by a catalog check, from its candidate) and the
-- existing published_at (first publication here). A title released years ago and
-- published today is "Recently Added" without being called a new release.
ALTER TABLE titles ADD COLUMN release_date TEXT NOT NULL DEFAULT '';
ALTER TABLE titles ADD COLUMN first_discovered_at INTEGER;
ALTER TABLE episodes ADD COLUMN release_date TEXT NOT NULL DEFAULT '';
ALTER TABLE episodes ADD COLUMN first_discovered_at INTEGER;
-- What a run read (pages, listings, series opened), as JSON reported by the collector or
-- the feed; shown as "Source coverage" in the Owner Panel.
ALTER TABLE discovery_runs ADD COLUMN coverage TEXT NOT NULL DEFAULT '';
-- Candidates found at the first check that were not in the catalog used to be filed as
-- 'baseline' and never reviewed. They are now reviewed like any other new title.
UPDATE discovery_items SET status = 'new', review_reason = 'Listed at the first check but not in the catalog.'
 WHERE status = 'baseline' AND matched_title_id IS NULL AND draft_title_id IS NULL;
)SQL"},
      {7, "link titles to their listing page and stable ID, and record where each artwork came from", R"SQL(
-- external_key: the stable ID a title is known by elsewhere (tmdb:movie:<id> or
-- tmdb:series:<id>); artwork is looked up by this ID only, never by name.
-- source_page_url: the public page the title was listed on (for example its CineJoy
-- page). It is a reference for the owner; playback sources stay in media_sources and
-- remote_sources.
ALTER TABLE titles ADD COLUMN external_key TEXT NOT NULL DEFAULT '';
ALTER TABLE titles ADD COLUMN source_page_url TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_titles_external_key ON titles(external_key) WHERE external_key <> '';

-- One row per artwork placement: a title's poster and backdrop, an episode's still.
--   status: provider (imported from an authorized provider), owner (uploaded, linked or
--   imported with the title by the owner), placeholder (none yet: the branded placeholder
--   is shown), review (the provider's record does not match the title), failed (the last
--   download or check failed; the previous artwork, if any, stays in place).
--   reuse_status: licensed (provider terms accepted by the owner), owner_supplied, or
--   not_authorized (no permitted source).
--   locked: the owner's choice; never replaced by a sync.
CREATE TABLE artwork (
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('poster', 'backdrop', 'episode_still')),
  status TEXT NOT NULL CHECK (status IN ('provider', 'owner', 'placeholder', 'review', 'failed')),
  provider TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  attribution TEXT NOT NULL DEFAULT '',
  reuse_status TEXT NOT NULL CHECK (reuse_status IN ('licensed', 'owner_supplied', 'not_authorized')),
  content_hash TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  locked INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (title_id, episode_id, kind)
);
CREATE INDEX idx_artwork_status ON artwork(status);

-- Artwork already in the catalog came from the owner (title.json import, upload or link).
INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, updated_at)
  SELECT id, '', 'poster', 'owner', CASE poster_mode WHEN 'remote' THEN 'Owner link' ELSE 'Owner library' END,
         'owner_supplied', updated_at FROM titles WHERE poster_mode <> 'none';
INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, updated_at)
  SELECT id, '', 'backdrop', 'owner', CASE backdrop_mode WHEN 'remote' THEN 'Owner link' ELSE 'Owner library' END,
         'owner_supplied', updated_at FROM titles WHERE backdrop_mode <> 'none';
INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, updated_at)
  SELECT e.title_id, e.id, 'episode_still', 'owner', 'Owner library', 'owner_supplied', t.updated_at
    FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.has_still = 1;

-- Titles drafted from a catalog check keep the candidate's stable ID and listing page.
UPDATE titles SET
  external_key = COALESCE((SELECT d.source_key FROM discovery_items d
                            WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id
                              AND d.source_key NOT LIKE 'fb:%' ORDER BY d.id LIMIT 1), ''),
  source_page_url = COALESCE((SELECT d.source_url FROM discovery_items d
                               WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id
                               ORDER BY d.id LIMIT 1), '');
)SQL"},
      {8, "film credits and licence shown on the title page", R"SQL(
-- JSON from title.json "credits": attribution lines, licence, official source and the
-- checksum of the imported file. Shown on the title page, apart from the site footer.
ALTER TABLE titles ADD COLUMN credits TEXT NOT NULL DEFAULT '';
)SQL"},
      {9, "index episode sources for the playable checks", R"SQL(
-- "Does this episode have a source?" runs for every episode of every series in a catalog
-- response. Without this index SQLite 3.45 (the system library) scans media_sources for
-- each episode: 3.1 s for the home page with 2,800 titles and 10,800 episodes, 20 ms with it.
CREATE INDEX IF NOT EXISTS idx_media_sources_episode ON media_sources (episode_id) WHERE episode_id IS NOT NULL;
)SQL"},
  };
  return list;
}

}  // namespace

int latest_migration_version() { return migrations().back().version; }

std::filesystem::path migration_backup_path(const std::filesystem::path& database_path, int next_version) {
  const std::time_t t = std::time(nullptr);
  std::tm tm{};
  gmtime_r(&t, &tm);
  char stamp[32];
  std::strftime(stamp, sizeof stamp, "%Y%m%dT%H%M%SZ", &tm);
  return database_path.string() + ".pre-v" + std::to_string(next_version) + "-" + stamp + ".bak";
}

int run_migrations(Database& db, const std::optional<std::filesystem::path>& backup_path, int up_to) {
  db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations ("
      " version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);");
  if (backup_path) {
    std::int64_t current = 0;
    {
      auto q = db.prepare("SELECT COALESCE(MAX(version), 0) FROM schema_migrations;");
      q.step();
      current = q.int64(0);
    }
    if (current > 0 && current < latest_migration_version()) {
      // A populated database is about to change shape: keep a consistent copy first.
      db.prepare("VACUUM INTO ?1;").bind(1, backup_path->string()).run();
      log::info("Saved a database backup before migrating: " + backup_path->string());
    }
  }
  int applied = 0;
  for (const auto& m : migrations()) {
    if (m.version > up_to) break;
    Transaction tx(db);
    auto check = db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?1;");
    check.bind(1, m.version);
    if (check.step()) continue;  // Already applied; the transaction rolls back harmlessly.
    db.exec(m.sql);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3);")
        .bind(1, m.version)
        .bind(2, m.name)
        .bind(3, now_ms())
        .run();
    tx.commit();
    ++applied;
    log::info("Applied migration " + std::to_string(m.version) + ": " + m.name);
  }
  return applied;
}

}  // namespace milf
