#include "migrations.hpp"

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
  };
  return list;
}

}  // namespace

int latest_migration_version() { return migrations().back().version; }

int run_migrations(Database& db) {
  db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations ("
      " version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);");
  int applied = 0;
  for (const auto& m : migrations()) {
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
