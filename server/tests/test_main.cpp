// Unit tests for the MILF Studios API core. Each test uses its own temporary
// SQLite database, never the development database.
#include <filesystem>
#include <fstream>
#include <functional>
#include <memory>
#include <iostream>
#include <string>
#include <vector>

#include "analytics.hpp"
#include "auth.hpp"
#include "catalog.hpp"
#include "config.hpp"
#include "database.hpp"
#include "logger.hpp"
#include "migrations.hpp"
#include "security.hpp"

namespace fs = std::filesystem;
using namespace milf;

namespace {
int g_failures = 0;
std::vector<std::pair<std::string, std::function<void()>>>& registry() {
  static std::vector<std::pair<std::string, std::function<void()>>> tests;
  return tests;
}
struct Register {
  Register(const char* name, std::function<void()> fn) { registry().emplace_back(name, std::move(fn)); }
};

#define TEST(name)                               \
  static void name();                            \
  static Register register_##name(#name, name);  \
  static void name()

#define EXPECT(cond)                                                                       \
  do {                                                                                     \
    if (!(cond)) {                                                                         \
      ++g_failures;                                                                        \
      std::cerr << "  FAILED: " << #cond << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    }                                                                                      \
  } while (0)

#define EXPECT_EQ(a, b)                                                                                     \
  do {                                                                                                      \
    const auto va = (a);                                                                                    \
    const auto vb = (b);                                                                                    \
    if (!(va == vb)) {                                                                                      \
      ++g_failures;                                                                                         \
      std::cerr << "  FAILED: " << #a << " == " << #b << " (got " << va << " vs " << vb << ") (" << __FILE__ \
                << ":" << __LINE__ << ")\n";                                                                \
    }                                                                                                       \
  } while (0)

// A migrated database in a fresh temporary folder, removed afterwards.
struct TempDb {
  fs::path dir;
  std::unique_ptr<Database> db;
  TempDb() {
    dir = fs::temp_directory_path() / ("milf-studios-test-" + random_token(9));
    fs::create_directories(dir);
    db = std::make_unique<Database>(dir / "test.sqlite3");
    run_migrations(*db);
  }
  ~TempDb() {
    db.reset();
    std::error_code ec;
    fs::remove_all(dir, ec);
  }
};

Config test_config() {
  Config c;
  c.session_ttl_hours = 12;
  c.session_idle_minutes = 120;
  return c;
}

void seed_catalog(Database& db) {
  db.exec(R"SQL(
INSERT INTO titles (id, kind, name, synopsis, year, runtime_seconds, featured, created_at, updated_at) VALUES
  ('glass-harbor', 'movie', 'The Glass Harbor', 'A lighthouse keeper decodes a signal.', 2026, 60, 1, 1, 1),
  ('percent-test', 'movie', '100% Proof', 'A title with a percent sign.', 2025, 30, 0, 2, 2),
  ('northbound', 'series', 'Northbound Signal', 'A radio crew follows a mystery north.', 2026, NULL, 0, 3, 3);
INSERT INTO title_genres VALUES ('glass-harbor', 'Mystery'), ('northbound', 'Mystery'), ('northbound', 'Drama');
INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds, has_still) VALUES
  ('northbound-s01e01', 'northbound', 1, 1, 'Static on the Line', 'Episode one.', 40, 1),
  ('northbound-s01e02', 'northbound', 1, 2, 'The Relay Tower', 'Episode two.', 40, 1);
INSERT INTO media_sources (title_id, episode_id, kind, path) VALUES
  ('glass-harbor', NULL, 'hls', 'library/glass-harbor/hls/index.m3u8'),
  ('glass-harbor', NULL, 'mp4', 'library/glass-harbor/video.mp4'),
  ('northbound', 'northbound-s01e01', 'mp4', 'library/northbound/northbound-s01e01/video.mp4'),
  ('northbound', 'northbound-s01e02', 'mp4', 'library/northbound/northbound-s01e02/video.mp4');
INSERT INTO caption_tracks (title_id, episode_id, language, label, path, is_default) VALUES
  ('glass-harbor', NULL, 'en-US', 'English', 'library/glass-harbor/captions-en-US.vtt', 1);
)SQL");
}

PlaybackEvent event(PlaybackEventType type, const std::string& id = "playback-0001") {
  PlaybackEvent e;
  e.type = type;
  e.playback_id = id;
  e.viewer_id = "viewer-0001";
  e.title_id = "glass-harbor";
  return e;
}

std::int64_t watched_ms(Database& db, const std::string& session) {
  auto q = db.prepare("SELECT watched_ms FROM playback_sessions WHERE id = ?1;");
  q.bind(1, session);
  return q.step() ? q.int64(0) : -1;
}

constexpr std::int64_t T0 = 1'800'000'000'000;  // A fixed instant, on an exact hour boundary.
}  // namespace

TEST(validates_slugs_and_client_ids) {
  EXPECT(is_valid_slug("the-glass-harbor"));
  EXPECT(is_valid_slug("s01e02"));
  EXPECT(!is_valid_slug(""));
  EXPECT(!is_valid_slug("Upper"));
  EXPECT(!is_valid_slug("double--hyphen"));
  EXPECT(!is_valid_slug("-leading"));
  EXPECT(!is_valid_slug("../etc"));
  EXPECT(is_valid_client_id("abcDEF12-_x"));
  EXPECT(!is_valid_client_id("short"));
  EXPECT(!is_valid_client_id("has space in it"));
}

TEST(encodes_tokens) {
  EXPECT_EQ(base64url("f"), std::string("Zg"));
  EXPECT_EQ(base64url("fo"), std::string("Zm8"));
  EXPECT_EQ(base64url("foo"), std::string("Zm9v"));
  EXPECT_EQ(random_token(32).size(), size_t(43));
  EXPECT(random_token() != random_token());
  EXPECT_EQ(hash_token("abc").size(), size_t(64));
  EXPECT_EQ(hash_token("abc"), hash_token("abc"));
  EXPECT(constant_time_equals("same", "same"));
  EXPECT(!constant_time_equals("same", "diff"));
  EXPECT(!constant_time_equals("same", "longer"));
}

TEST(hashes_passwords_with_argon2id) {
  const auto hash = hash_password("correct horse battery staple");
  EXPECT(hash.rfind("$argon2id$v=19$m=19456,t=2,p=1$", 0) == 0);
  EXPECT(verify_password(hash, "correct horse battery staple"));
  EXPECT(!verify_password(hash, "wrong password"));
  EXPECT(hash != hash_password("correct horse battery staple"));  // Unique salt.
}

TEST(migrations_are_idempotent) {
  TempDb t;
  EXPECT_EQ(run_migrations(*t.db), 0);
  auto q = t.db->prepare("SELECT COUNT(*) FROM schema_migrations;");
  q.step();
  EXPECT_EQ(q.int64(0), static_cast<std::int64_t>(latest_migration_version()));
}

TEST(parses_env_files) {
  const auto dir = fs::temp_directory_path() / ("milf-env-" + random_token(6));
  fs::create_directories(dir);
  {
    std::ofstream out(dir / ".env");
    out << "# comment\nAPP_NAME=\"MILF Studios\"\nexport API_PORT=8080\nLOG_LEVEL=info # trailing comment\n\n";
  }
  const auto values = parse_env_file(dir / ".env");
  EXPECT_EQ(values.at("APP_NAME"), std::string("MILF Studios"));
  EXPECT_EQ(values.at("API_PORT"), std::string("8080"));
  EXPECT_EQ(values.at("LOG_LEVEL"), std::string("info"));
  fs::remove_all(dir);
  EXPECT_EQ(origin_of("https://tv.milf-studios.com/path"), std::string("https://tv.milf-studios.com"));
}

TEST(rate_limits_failed_sign_ins) {
  LoginRateLimiter limiter(5, 15 * 60 * 1000);
  for (int i = 0; i < 5; ++i) {
    EXPECT_EQ(limiter.retry_after_seconds("ip:1", T0), 0);
    limiter.record_failure("ip:1", T0);
  }
  EXPECT(limiter.retry_after_seconds("ip:1", T0) > 0);
  EXPECT_EQ(limiter.retry_after_seconds("ip:2", T0), 0);
  EXPECT_EQ(limiter.retry_after_seconds("ip:1", T0 + 15 * 60 * 1000 + 1), 0);
}

TEST(signs_in_and_out_with_server_side_sessions) {
  TempDb t;
  const Config config = test_config();
  AuthService auth(config);
  create_admin(*t.db, "owner", "a-very-long-password");
  bool duplicate_rejected = false;
  try {
    create_admin(*t.db, "OWNER", "another-long-password");
  } catch (const std::exception&) {
    duplicate_rejected = true;
  }
  EXPECT(duplicate_rejected);

  auto bad = auth.sign_in(*t.db, "owner", "wrong-password-here", "10.0.0.1", T0);
  EXPECT(bad.status == SignInStatus::invalid_credentials);
  auto unknown = auth.sign_in(*t.db, "nobody", "a-very-long-password", "10.0.0.1", T0);
  EXPECT(unknown.status == SignInStatus::invalid_credentials);

  auto ok = auth.sign_in(*t.db, "owner", "a-very-long-password", "10.0.0.1", T0);
  EXPECT(ok.status == SignInStatus::ok);
  EXPECT(!ok.session_token.empty());
  EXPECT(!ok.identity.csrf_token.empty());
  {
    auto q = t.db->prepare("SELECT COUNT(*) FROM admin_sessions WHERE token_hash = ?1;");
    q.bind(1, ok.session_token);
    q.step();
    EXPECT_EQ(q.int64(0), 0);  // The raw token is never stored.
  }
  auto who = auth.authenticate(*t.db, ok.session_token, T0 + 1000);
  EXPECT(who.has_value());
  if (who) EXPECT_EQ(who->username, std::string("owner"));
  EXPECT(!auth.authenticate(*t.db, "not-a-real-token", T0).has_value());
  // Absolute expiry.
  EXPECT(!auth.authenticate(*t.db, ok.session_token, T0 + 12LL * 3600 * 1000 + 1).has_value());

  auto again = auth.sign_in(*t.db, "owner", "a-very-long-password", "10.0.0.1", T0);
  EXPECT(auth.authenticate(*t.db, again.session_token, T0).has_value());
  auth.sign_out(*t.db, again.identity.token_hash);
  EXPECT(!auth.authenticate(*t.db, again.session_token, T0).has_value());

  // Idle expiry.
  auto idle = auth.sign_in(*t.db, "owner", "a-very-long-password", "10.0.0.1", T0);
  EXPECT(!auth.authenticate(*t.db, idle.session_token, T0 + 121LL * 60 * 1000).has_value());
}

TEST(sign_in_is_rate_limited_per_address) {
  TempDb t;
  const Config config = test_config();
  AuthService auth(config);
  create_admin(*t.db, "owner", "a-very-long-password");
  for (int i = 0; i < 5; ++i) auth.sign_in(*t.db, "owner", "wrong-password-xx", "10.0.0.9", T0);
  auto blocked = auth.sign_in(*t.db, "owner", "a-very-long-password", "10.0.0.9", T0 + 1);
  EXPECT(blocked.status == SignInStatus::rate_limited);
  EXPECT(blocked.retry_after_seconds > 0);
}

TEST(counts_one_start_per_playback_session) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  EXPECT(a.record(*t.db, event(PlaybackEventType::start), T0) == EventOutcome::recorded);
  EXPECT(a.record(*t.db, event(PlaybackEventType::start), T0 + 10) == EventOutcome::duplicate);
  EXPECT(a.record(*t.db, event(PlaybackEventType::start), T0 + 20) == EventOutcome::duplicate);
  const auto stats = a.stats(*t.db, "24h", T0 + 1000);
  EXPECT_EQ(stats["playbackStarts"].get<int>(), 1);
  auto unknown = event(PlaybackEventType::start, "playback-0002");
  unknown.title_id = "missing-title";
  EXPECT(a.record(*t.db, unknown, T0) == EventOutcome::unknown_title);
}

TEST(credits_watch_time_from_active_intervals_only) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  const std::string id = "playback-0001";
  a.record(*t.db, event(PlaybackEventType::start), T0);
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 15'000);
  // Duplicate heartbeat delivered twice at the same instant adds nothing.
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 15'000);
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 15'000);
  EXPECT_EQ(watched_ms(*t.db, id), 15'000);
  a.record(*t.db, event(PlaybackEventType::pause), T0 + 20'000);
  EXPECT_EQ(watched_ms(*t.db, id), 20'000);
  // Paused time is never counted, even if a pause is repeated.
  EXPECT(a.record(*t.db, event(PlaybackEventType::pause), T0 + 50'000) == EventOutcome::duplicate);
  EXPECT_EQ(watched_ms(*t.db, id), 20'000);
  // Resume (heartbeat after a pause) restarts the clock without crediting the pause.
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 60'000);
  EXPECT_EQ(watched_ms(*t.db, id), 20'000);
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 75'000);
  EXPECT_EQ(watched_ms(*t.db, id), 35'000);
  // A gap longer than the 90-second window is not credited.
  a.record(*t.db, event(PlaybackEventType::heartbeat), T0 + 75'000 + 91'000);
  EXPECT_EQ(watched_ms(*t.db, id), 35'000);
  a.record(*t.db, event(PlaybackEventType::end), T0 + 75'000 + 91'000 + 5'000);
  EXPECT_EQ(watched_ms(*t.db, id), 40'000);
  a.record(*t.db, event(PlaybackEventType::end), T0 + 300'000);
  EXPECT_EQ(watched_ms(*t.db, id), 40'000);
  // Events for unknown sessions are ignored.
  EXPECT(a.record(*t.db, event(PlaybackEventType::heartbeat, "playback-unknown"), T0) == EventOutcome::ignored);

  const auto stats = a.stats(*t.db, "24h", T0 + 400'000);
  EXPECT_EQ(stats["secondsWatched"].get<int>(), 40);
  EXPECT_EQ(stats["topTitles"].size(), size_t(1));
  EXPECT_EQ(stats["topTitles"][0]["titleId"].get<std::string>(), std::string("glass-harbor"));
}

TEST(tracks_watching_now_with_ninety_second_expiry) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  a.record(*t.db, event(PlaybackEventType::start, "playback-a001"), T0);
  a.record(*t.db, event(PlaybackEventType::start, "playback-b001"), T0);
  EXPECT_EQ(a.watching_now(*t.db, T0 + 1000), 2);
  a.record(*t.db, event(PlaybackEventType::pause, "playback-b001"), T0 + 2000);
  EXPECT_EQ(a.watching_now(*t.db, T0 + 2000), 1);  // Pause is reflected immediately.
  EXPECT_EQ(a.watching_now(*t.db, T0 + 89'000), 1);
  EXPECT_EQ(a.watching_now(*t.db, T0 + 91'000), 0);  // No heartbeat for 90 s.
}

TEST(splits_watch_time_into_hour_and_day_buckets) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  const std::int64_t start = T0 + 3600'000 - 30'000;  // 30 s before an hour boundary.
  a.record(*t.db, event(PlaybackEventType::start), start);
  a.record(*t.db, event(PlaybackEventType::heartbeat), start + 60'000);
  const auto hourly = a.stats(*t.db, "24h", start + 61'000);
  EXPECT_EQ(hourly["series"].size(), size_t(24));
  EXPECT_EQ(hourly["secondsWatched"].get<int>(), 60);
  const auto& series = hourly["series"];
  EXPECT_EQ(series[22]["seconds"].get<int>(), 30);
  EXPECT_EQ(series[23]["seconds"].get<int>(), 30);
  const auto weekly = a.stats(*t.db, "7d", start + 61'000);
  EXPECT_EQ(weekly["series"].size(), size_t(7));
  EXPECT_EQ(weekly["bucket"].get<std::string>(), std::string("day"));
  const auto monthly = a.stats(*t.db, "30d", start + 61'000);
  EXPECT_EQ(monthly["series"].size(), size_t(30));
  EXPECT_EQ(monthly["secondsWatched"].get<int>(), 60);
}

TEST(hourly_rollup_matches_raw_sessions_and_watch_time) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  // Two sessions that cross an hour boundary, plus a repeated start that must not count.
  const std::int64_t start = T0 + 3600'000 - 45'000;
  auto first = event(PlaybackEventType::start, "playback-r001");
  auto second = event(PlaybackEventType::start, "playback-r002");
  a.record(*t.db, first, start);
  a.record(*t.db, first, start + 1'000);
  a.record(*t.db, second, start + 2'000);
  a.record(*t.db, event(PlaybackEventType::heartbeat, "playback-r001"), start + 80'000);
  a.record(*t.db, event(PlaybackEventType::end, "playback-r002"), start + 70'000);
  auto scalar = [&](const char* sql) {
    auto q = t.db->prepare(sql);
    q.step();
    return q.int64(0);
  };
  EXPECT_EQ(scalar("SELECT SUM(starts) FROM title_hourly;"), scalar("SELECT COUNT(*) FROM playback_sessions;"));
  EXPECT_EQ(scalar("SELECT SUM(watched_ms) FROM title_hourly;"), scalar("SELECT SUM(watched_ms) FROM watch_time;"));
  EXPECT_EQ(scalar("SELECT COUNT(DISTINCT hour_start) FROM title_hourly;"), 2);
  const auto stats = a.stats(*t.db, "24h", start + 90'000);
  EXPECT_EQ(stats["playbackStarts"].get<int>(), 2);
  // r001: 1 s credited by the repeated start + 79 s by the heartbeat; r002: 68 s.
  EXPECT_EQ(stats["secondsWatched"].get<int>(), (1'000 + 79'000 + 68'000) / 1000);
  EXPECT_EQ(stats["topTitles"][0]["playbackStarts"].get<int>(), 2);
}

TEST(deduplicates_playback_errors_and_reports_zero_state) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  const auto empty = a.stats(*t.db, "7d", T0);
  EXPECT_EQ(empty["playbackStarts"].get<int>(), 0);
  EXPECT_EQ(empty["playbackErrors"].get<int>(), 0);
  EXPECT_EQ(empty["hoursWatched"].get<double>(), 0.0);
  EXPECT(empty["topTitles"].empty());
  auto e = event(PlaybackEventType::error);
  e.error_code = "media_network";
  EXPECT(a.record(*t.db, e, T0) == EventOutcome::recorded);
  EXPECT(a.record(*t.db, e, T0 + 5) == EventOutcome::duplicate);
  EXPECT_EQ(a.stats(*t.db, "7d", T0 + 10)["playbackErrors"].get<int>(), 1);
}

TEST(searches_and_filters_the_catalog) {
  TempDb t;
  seed_catalog(*t.db);
  TitleQuery q;
  q.search = "glass";
  auto r = catalog_list(*t.db, q);
  EXPECT_EQ(r["total"].get<int>(), 1);
  q.search = "%";  // Wildcards are escaped and match literally.
  r = catalog_list(*t.db, q);
  EXPECT_EQ(r["total"].get<int>(), 1);
  EXPECT_EQ(r["items"][0]["id"].get<std::string>(), std::string("percent-test"));
  q.search = "relay tower";  // Episode names are searchable.
  r = catalog_list(*t.db, q);
  EXPECT_EQ(r["total"].get<int>(), 1);
  q = TitleQuery{};
  q.kind = "series";
  EXPECT_EQ(catalog_list(*t.db, q)["total"].get<int>(), 1);
  q = TitleQuery{};
  q.genre = "mystery";
  EXPECT_EQ(catalog_list(*t.db, q)["total"].get<int>(), 2);
  q.search = "'; DROP TABLE titles; --";
  EXPECT_EQ(catalog_list(*t.db, q)["total"].get<int>(), 0);
  EXPECT_EQ(catalog_list(*t.db, TitleQuery{})["total"].get<int>(), 3);

  const auto home = catalog_home(*t.db);
  EXPECT_EQ(home["featured"]["id"].get<std::string>(), std::string("glass-harbor"));
  EXPECT_EQ(home["rows"][0]["name"].get<std::string>(), std::string("Movies"));
  EXPECT_EQ(home["rows"][1]["name"].get<std::string>(), std::string("TV Shows"));
  EXPECT(home["featured"]["poster"]["srcSet"].get<std::string>().find("240w") != std::string::npos);
}

TEST(builds_playback_info_with_next_episode) {
  TempDb t;
  seed_catalog(*t.db);
  auto movie = playback_info(*t.db, "glass-harbor", std::nullopt);
  EXPECT(movie.has_value());
  if (movie) {
    EXPECT_EQ((*movie)["sources"][0]["type"].get<std::string>(), std::string("hls"));
    EXPECT_EQ((*movie)["captions"][0]["language"].get<std::string>(), std::string("en-US"));
    EXPECT((*movie)["nextEpisode"].is_null());
  }
  auto first = playback_info(*t.db, "northbound", std::nullopt);
  EXPECT(first.has_value());
  if (first) {
    EXPECT_EQ((*first)["episode"]["id"].get<std::string>(), std::string("northbound-s01e01"));
    EXPECT_EQ((*first)["nextEpisode"]["id"].get<std::string>(), std::string("northbound-s01e02"));
  }
  auto last = playback_info(*t.db, "northbound", std::string("northbound-s01e02"));
  EXPECT(last.has_value() && (*last)["nextEpisode"].is_null());
  EXPECT(!playback_info(*t.db, "northbound", std::string("glass-harbor")).has_value());
  EXPECT(!playback_info(*t.db, "missing", std::nullopt).has_value());
  auto detail = catalog_title(*t.db, "northbound");
  EXPECT(detail.has_value() && (*detail)["seasons"][0]["episodes"].size() == 2);
}

int main() {
  milf::log::set_level("warn");
  int count = 0;
  for (const auto& [name, fn] : registry()) {
    const int before = g_failures;
    try {
      fn();
    } catch (const std::exception& e) {
      ++g_failures;
      std::cerr << "  FAILED: exception: " << e.what() << '\n';
    }
    std::cout << (g_failures == before ? "PASS " : "FAIL ") << name << '\n';
    ++count;
  }
  std::cout << count << " tests, " << g_failures << " failure(s)\n";
  return g_failures == 0 ? 0 : 1;
}
