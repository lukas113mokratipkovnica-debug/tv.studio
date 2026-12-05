// Unit tests for the MILF Studios API core. Each test uses its own temporary
// SQLite database, never the development database.
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <mutex>
#include <memory>
#include <iostream>
#include <string>
#include <vector>
#include <thread>
#include <unistd.h>

#include <httplib.h>

#include "analytics.hpp"
#include "artwork.hpp"
#include "audit.hpp"
#include "auth.hpp"
#include "catalog.hpp"
#include "config.hpp"
#include "database.hpp"
#include "discovery.hpp"
#include "importer.hpp"
#include "publication.hpp"
#include "logger.hpp"
#include "migrations.hpp"
#include "operations.hpp"
#include "owner_catalog.hpp"
#include "process.hpp"
#include "web_security.hpp"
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

TEST(parses_backdrop_focal_points) {
  using nlohmann::json;
  EXPECT(parse_backdrop_focus(json{{"x", 36}, {"y", 74}}) == std::optional<std::string>("36 74"));
  EXPECT(parse_backdrop_focus(json{{"x", 12.6}, {"y", 0}}) == std::optional<std::string>("13 0"));
  EXPECT(parse_backdrop_focus(json(nullptr)) == std::optional<std::string>(""));
  EXPECT(!parse_backdrop_focus(json{{"x", 101}, {"y", 50}}));
  EXPECT(!parse_backdrop_focus(json{{"x", -1}, {"y", 50}}));
  EXPECT(!parse_backdrop_focus(json{{"x", "50"}, {"y", 50}}));
  EXPECT(!parse_backdrop_focus(json{{"x", 50}}));
  EXPECT(!parse_backdrop_focus(json("50% 50%")));
  EXPECT(backdrop_focus_json("36 74") == (json{{"x", 36}, {"y", 74}}));
  EXPECT(backdrop_focus_json("").is_null());
  EXPECT(backdrop_focus_json("36 74 9").is_null());
  EXPECT(backdrop_focus_json("200 10").is_null());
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

std::int64_t count_rows(Database& db, const std::string& sql) {
  auto q = db.prepare(sql);
  q.step();
  return q.int64(0);
}

TEST(private_access_is_disabled_until_passwords_are_set) {
  TempDb t;
  const Config config = test_config();
  AccessService access(config);
  auto r = access.sign_in(*t.db, "any-password-at-all", "10.0.0.1", "", T0);
  EXPECT(r.status == SignInStatus::invalid_credentials);
  const auto status = access_status(*t.db, T0);
  EXPECT(!status.owner_configured);
  EXPECT(!status.moderator_configured);
}

TEST(role_is_decided_by_the_password) {
  TempDb t;
  const Config config = test_config();
  AccessService access(config);
  set_role_password(*t.db, Role::owner, "owner-password-0001", "test");
  set_role_password(*t.db, Role::moderator, "moderator-pass-0002", "test");
  auto owner = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", "", T0);
  auto moderator = access.sign_in(*t.db, "moderator-pass-0002", "10.0.0.2", "", T0);
  auto wrong = access.sign_in(*t.db, "owner-password-0002", "10.0.0.3", "", T0);
  EXPECT(owner.status == SignInStatus::ok && owner.identity.role == Role::owner);
  EXPECT(moderator.status == SignInStatus::ok && moderator.identity.role == Role::moderator);
  EXPECT(wrong.status == SignInStatus::invalid_credentials);
  EXPECT(owner.identity.audit_id.rfind("OWN-", 0) == 0);
  EXPECT(moderator.identity.audit_id.rfind("MOD-", 0) == 0);
  // Only hashes are stored: neither the password nor the raw session token.
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM access_credentials WHERE password_hash LIKE '$argon2id$%';"), 2);
  {
    auto q = t.db->prepare("SELECT COUNT(*) FROM access_sessions WHERE token_hash = ?1;");
    q.bind(1, owner.session_token);
    q.step();
    EXPECT_EQ(q.int64(0), 0);
  }
  auto who = access.authenticate(*t.db, moderator.session_token, T0 + 1000);
  EXPECT(who.has_value() && who->role == Role::moderator);
}

TEST(rejects_identical_owner_and_moderator_passwords) {
  TempDb t;
  set_role_password(*t.db, Role::owner, "shared-password-123", "test");
  bool rejected = false;
  try {
    set_role_password(*t.db, Role::moderator, "shared-password-123", "test");
  } catch (const std::exception& e) {
    rejected = std::string(e.what()).find("different") != std::string::npos;
  }
  EXPECT(rejected);
  bool too_short = false;
  try {
    set_role_password(*t.db, Role::moderator, "short", "test");
  } catch (const std::exception&) {
    too_short = true;
  }
  EXPECT(too_short);
}

TEST(rotation_and_revocation_end_only_that_roles_sessions) {
  TempDb t;
  const Config config = test_config();
  AccessService access(config);
  set_role_password(*t.db, Role::owner, "owner-password-0001", "test");
  set_role_password(*t.db, Role::moderator, "moderator-pass-0002", "test");
  auto owner = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", "", T0);
  auto mod = access.sign_in(*t.db, "moderator-pass-0002", "10.0.0.2", "", T0);
  set_role_password(*t.db, Role::moderator, "moderator-pass-0003", "test");
  EXPECT(!access.authenticate(*t.db, mod.session_token, T0 + 1).has_value());
  EXPECT(access.authenticate(*t.db, owner.session_token, T0 + 1).has_value());
  EXPECT(access.sign_in(*t.db, "moderator-pass-0002", "10.0.0.2", "", T0 + 2).status == SignInStatus::invalid_credentials);
  auto mod2 = access.sign_in(*t.db, "moderator-pass-0003", "10.0.0.2", "", T0 + 3);
  EXPECT(mod2.status == SignInStatus::ok);
  EXPECT_EQ(revoke_role_sessions(*t.db, Role::moderator, T0 + 4), 1);
  EXPECT(!access.authenticate(*t.db, mod2.session_token, T0 + 5).has_value());
  EXPECT(access.authenticate(*t.db, owner.session_token, T0 + 5).has_value());
  set_role_password(*t.db, Role::owner, "owner-password-0009", "test");
  EXPECT(!access.authenticate(*t.db, owner.session_token, T0 + 6).has_value());
  EXPECT(count_rows(*t.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'credential.rotated';") >= 3);
  disable_role(*t.db, Role::moderator, "test");
  EXPECT(access.sign_in(*t.db, "moderator-pass-0003", "10.0.0.2", "", T0 + 7).status == SignInStatus::invalid_credentials);
}

TEST(sessions_renew_on_sign_in_and_expire) {
  TempDb t;
  const Config config = test_config();
  AccessService access(config);
  set_role_password(*t.db, Role::owner, "owner-password-0001", "test");
  auto first = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", "", T0);
  auto second = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", first.session_token, T0 + 10);
  EXPECT(second.session_token != first.session_token);
  EXPECT(!access.authenticate(*t.db, first.session_token, T0 + 20).has_value());  // Old session replaced.
  EXPECT(access.authenticate(*t.db, second.session_token, T0 + 20).has_value());
  EXPECT(!access.authenticate(*t.db, second.session_token, T0 + 12LL * 3600 * 1000 + 11).has_value());  // Absolute.
  auto idle = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", "", T0);
  EXPECT(!access.authenticate(*t.db, idle.session_token, T0 + 121LL * 60 * 1000).has_value());  // Idle.
  auto out = access.sign_in(*t.db, "owner-password-0001", "10.0.0.1", "", T0);
  access.sign_out(*t.db, out.identity.token_hash);
  EXPECT(!access.authenticate(*t.db, out.session_token, T0 + 1).has_value());
  EXPECT(!access.authenticate(*t.db, "not-a-real-token", T0).has_value());
}

TEST(sign_in_is_rate_limited_per_address) {
  TempDb t;
  const Config config = test_config();
  AccessService access(config);
  set_role_password(*t.db, Role::owner, "owner-password-0001", "test");
  for (int i = 0; i < 5; ++i) access.sign_in(*t.db, "wrong-password-xx", "10.0.0.9", "", T0);
  auto blocked = access.sign_in(*t.db, "owner-password-0001", "10.0.0.9", "", T0 + 1);
  EXPECT(blocked.status == SignInStatus::rate_limited);
  EXPECT(blocked.retry_after_seconds > 0);
  EXPECT(access.sign_in(*t.db, "owner-password-0001", "10.0.0.10", "", T0 + 1).status == SignInStatus::ok);
}

TEST(existing_administrator_becomes_the_owner_after_upgrade) {
  const auto dir = fs::temp_directory_path() / ("milf-upgrade-" + random_token(6));
  fs::create_directories(dir);
  {
    Database db(dir / "old.sqlite3");
    run_migrations(db, std::nullopt, 2);  // The schema before private access roles.
    db.prepare("INSERT INTO admins (username, password_hash, created_at) VALUES ('first', ?1, 1), ('second', ?2, 2);")
        .bind(1, hash_password("first-admin-password"))
        .bind(2, hash_password("second-admin-password"))
        .run();
    db.exec(
        "INSERT INTO titles (id, kind, name, synopsis, year, created_at, updated_at) VALUES ('kept', 'movie', 'Kept', '', 2020, 1, 1);"
        "INSERT INTO playback_sessions (id, viewer_id, title_id, started_at, last_event_at) VALUES ('session-0001', 'viewer-0001', 'kept', 5, 5);"
        "INSERT INTO playback_errors (session_id, title_id, code, message, occurred_at) VALUES ('session-0001', 'kept', 'media_network', 'x', 7);");
  }
  Database db(dir / "old.sqlite3");
  const auto backup = dir / "backup.bak";
  EXPECT_EQ(run_migrations(db, backup), latest_migration_version() - 2);
  EXPECT(fs::exists(backup));  // A populated database is copied before it changes.
  const Config config = test_config();
  AccessService access(config);
  auto r = access.sign_in(db, "first-admin-password", "10.0.0.1", "", T0);
  EXPECT(r.status == SignInStatus::ok && r.identity.role == Role::owner);
  EXPECT(access.sign_in(db, "second-admin-password", "10.0.0.2", "", T0).status == SignInStatus::invalid_credentials);
  EXPECT_EQ(count_rows(db, "SELECT COUNT(*) FROM admins;"), 2);  // Kept for reference.
  EXPECT_EQ(count_rows(db, "SELECT COUNT(*) FROM titles WHERE id = 'kept' AND status = 'published';"), 1);
  EXPECT_EQ(count_rows(db, "SELECT COUNT(*) FROM playback_sessions;"), 1);
  EXPECT_EQ(count_rows(db, "SELECT COUNT(*) FROM incidents WHERE code = 'media_network' AND occurrences = 1;"), 1);
  EXPECT_EQ(run_migrations(db, backup), 0);
  fs::remove_all(dir);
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

  const auto home = catalog_home(*t.db, now_ms());
  EXPECT_EQ(home["featured"]["id"].get<std::string>(), std::string("glass-harbor"));
  EXPECT_EQ(home["rows"][0]["name"].get<std::string>(), std::string("Films"));
  EXPECT_EQ(home["rows"][1]["name"].get<std::string>(), std::string("Series"));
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

TEST(playback_errors_open_reports_that_moderators_can_triage) {
  TempDb t;
  seed_catalog(*t.db);
  AnalyticsService a;
  auto e = event(PlaybackEventType::error, "playback-e001");
  e.error_code = "media_network";
  e.error_message = "<script>alert(1)</script>";
  a.record(*t.db, e, T0);
  auto e2 = event(PlaybackEventType::error, "playback-e002");
  e2.error_code = "media_network";
  a.record(*t.db, e2, T0 + 5000);
  auto list = list_incidents(*t.db, Role::moderator, "active", 50);
  EXPECT_EQ(list["items"].size(), size_t(1));
  const auto incident = list["items"][0];
  EXPECT_EQ(incident["occurrences"].get<int>(), 2);
  EXPECT_EQ(incident["firstSeenAt"].get<std::int64_t>(), T0);
  EXPECT(!incident.contains("sampleMessage"));  // Moderators do not get raw messages.
  EXPECT(list_incidents(*t.db, Role::owner, "active", 50)["items"][0].contains("sampleMessage"));

  AccessIdentity mod{Role::moderator, "MOD-TEST01", "csrf", "hash", 0};
  const auto id = incident["id"].get<std::int64_t>();
  auto ack = update_incident(*t.db, id, IncidentAction::acknowledge, "Looking into the CDN.", mod, T0 + 6000);
  EXPECT(ack.found && ack.error.empty());
  EXPECT_EQ(ack.incident["status"].get<std::string>(), std::string("acknowledged"));
  EXPECT_EQ(ack.incident["acknowledgedBy"].get<std::string>(), std::string("moderator MOD-TEST01"));
  EXPECT(!update_incident(*t.db, id, IncidentAction::acknowledge, "", mod, T0 + 7000).error.empty());
  EXPECT(update_incident(*t.db, id, IncidentAction::resolve, "", mod, T0 + 8000).error.empty());
  // A new error after resolution starts a new report.
  auto e3 = event(PlaybackEventType::error, "playback-e003");
  e3.error_code = "media_network";
  a.record(*t.db, e3, T0 + 9000);
  EXPECT_EQ(list_incidents(*t.db, Role::moderator, "all", 50)["items"].size(), size_t(2));
  EXPECT(!update_incident(*t.db, id, IncidentAction::reopen, "", mod, T0 + 9500).error.empty());
  EXPECT(count_rows(*t.db, "SELECT COUNT(*) FROM audit_log WHERE role = 'moderator' AND audit_id = 'MOD-TEST01';") >= 2);
}

TEST(validates_owner_supplied_media_urls) {
  const std::vector<std::string> allowed = {"https://cdn.example.com", "https://media.example.org:8443"};
  EXPECT(check_media_url("https://cdn.example.com/movies/a.m3u8", allowed).ok);
  std::string long_url = "https://cdn.example.com/v/" + std::string(3000, 'a') +
                         ".mp4?Expires=1900000000&Signature=abc%2Fdef%3D%3D&Key-Pair-Id=K2";
  EXPECT(check_media_url(long_url, allowed).ok);
  EXPECT(check_media_url("https://media.example.org:8443/x.mp4", allowed).ok);
  EXPECT(!check_media_url("http://cdn.example.com/a.mp4", allowed).ok);
  EXPECT(!check_media_url("https://evil.example.net/a.mp4", allowed).ok);
  EXPECT(!check_media_url("https://cdn.example.com.evil.net/a.mp4", allowed).ok);
  EXPECT(!check_media_url("https://user:pass@cdn.example.com/a.mp4", allowed).ok);
  EXPECT(!check_media_url("https://cdn.example.com/a b.mp4", allowed).ok);
  EXPECT(!check_media_url("javascript:alert(1)", allowed).ok);
  EXPECT(!check_media_url("https://cdn.example.com/" + std::string(9000, 'a'), allowed).ok);
  EXPECT(!check_media_url("https://cdn.example.com/a.mp4\n", allowed).ok);
  const auto parsed = parse_origin_allowlist("https://CDN.example.com/, https://media.example.org:8443");
  EXPECT_EQ(parsed.size(), size_t(2));
  EXPECT_EQ(parsed[0], std::string("https://cdn.example.com"));
  bool rejected = false;
  try {
    parse_origin_allowlist("http://insecure.example.com");
  } catch (const std::exception&) {
    rejected = true;
  }
  EXPECT(rejected);
  const auto csp = content_security_policy(parsed);
  EXPECT(csp.find("media-src 'self' blob: https://cdn.example.com") != std::string::npos);
  EXPECT(csp.find("frame-ancestors 'none'") != std::string::npos);
  EXPECT(csp.find("unsafe-inline") == std::string::npos);
}

TEST(redacts_secrets_from_logs_and_checks_redirects) {
  const auto line = redact_for_log("Cookie: milf_private_session=abc123; other=1 {\"password\":\"hunter2-hunter2\"} ?token=xyz\nINJECTED");
  EXPECT(line.find("abc123") == std::string::npos);
  EXPECT(line.find("hunter2") == std::string::npos);
  EXPECT(line.find("xyz") == std::string::npos);
  EXPECT(line.find('\n') == std::string::npos);
  EXPECT(is_safe_redirect_path("/owner"));
  EXPECT(is_safe_redirect_path("/moderator/reports"));
  EXPECT(!is_safe_redirect_path("//evil.example.com/owner"));
  EXPECT(!is_safe_redirect_path("https://evil.example.com"));
  EXPECT(!is_safe_redirect_path("/\\evil.example.com"));
  EXPECT(!is_safe_redirect_path("/title/x"));
}

TEST(converts_captions_and_detects_images) {
  const auto vtt = srt_to_vtt("1\r\n00:00:01,000 --> 00:00:02,500\r\nHello, world\r\n");
  EXPECT(looks_like_vtt(vtt));
  EXPECT(vtt.find("00:00:01.000 --> 00:00:02.500") != std::string::npos);
  EXPECT(vtt.find("Hello, world") != std::string::npos);
  EXPECT(looks_like_vtt("WEBVTT\n\n"));
  EXPECT(!looks_like_vtt("<html>WEBVTT"));
  EXPECT_EQ(image_type(std::string("\xFF\xD8\xFF\xE0", 4)), std::string("jpg"));
  EXPECT_EQ(image_type(std::string("\x89PNG\r\n\x1a\n", 8)), std::string("png"));
  EXPECT_EQ(image_type("<svg onload=alert(1)>"), std::string(""));
}

TEST(owner_sources_drafts_and_playback_order) {
  TempDb t;
  seed_catalog(*t.db);
  Config config = test_config();
  config.media_allowed_origins = {"https://cdn.example.com"};
  OwnerCatalog owner(config);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  auto bad = owner.add_source(*t.db, {{"titleId", "glass-harbor"}, {"url", "https://other.example.com/a.m3u8"}}, me);
  EXPECT_EQ(bad.status, 400);
  const std::string signed_url = "https://cdn.example.com/a/master.m3u8?token=" + std::string(1500, 'x') + "%3D";
  auto ok = owner.add_source(*t.db, {{"titleId", "glass-harbor"}, {"url", signed_url}, {"label", "CDN"}, {"position", 1}}, me);
  EXPECT_EQ(ok.status, 201);
  auto info = playback_info(*t.db, "glass-harbor", std::nullopt);
  EXPECT(info.has_value());
  EXPECT_EQ((*info)["sources"][0]["url"].get<std::string>(), signed_url);  // Assigned source plays first.
  EXPECT_EQ((*info)["sources"][0]["type"].get<std::string>(), std::string("hls"));
  EXPECT_EQ((*info)["sources"].size(), size_t(3));
  // The audit log records the origin, never the signed URL.
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM audit_log WHERE detail LIKE '%token=%';"), 0);
  // Series sources need an episode of that series.
  EXPECT_EQ(owner.add_source(*t.db, {{"titleId", "northbound"}, {"url", "https://cdn.example.com/x.mp4"}}, me).status, 400);
  // Drafts disappear from public endpoints and playback.
  EXPECT_EQ(owner.update_title(*t.db, "glass-harbor", {{"status", "draft"}}, me).status, 200);
  EXPECT(!catalog_title(*t.db, "glass-harbor").has_value());
  EXPECT(catalog_title(*t.db, "glass-harbor", true).has_value());
  EXPECT(!playback_info(*t.db, "glass-harbor", std::nullopt).has_value());
  TitleQuery q;
  q.search = "glass";
  EXPECT_EQ(catalog_list(*t.db, q)["total"].get<int>(), 0);
  // Deleting needs the exact name and reports what goes.
  EXPECT_EQ(owner.delete_title(*t.db, "northbound", "northbound", me).status, 400);
  auto deleted = owner.delete_title(*t.db, "northbound", "Northbound Signal", me);
  EXPECT_EQ(deleted.status, 200);
  EXPECT_EQ(deleted.body["removed"]["episodes"].get<int>(), 2);
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM episodes WHERE title_id = 'northbound';"), 0);
  // Sort and search inputs never reach SQL text.
  TitleQuery inj;
  inj.search = "x' OR 1=1; DROP TABLE titles; --";
  EXPECT_EQ(catalog_list(*t.db, inj)["total"].get<int>(), 0);
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM titles;"), 2);
}

// ---- Catalog discovery lifecycle --------------------------------------------------
namespace {
// A scripted feed: each call returns the next queued response (the last one repeats).
struct FakeFeed {
  std::vector<FetchResponse> queue;
  int calls = 0;
  FetchResponse next() {
    ++calls;
    if (queue.empty()) return FetchResponse{};
    auto r = queue.front();
    if (queue.size() > 1) queue.erase(queue.begin());
    return r;
  }
};
FetchResponse ok_page(const nlohmann::json& items, const std::string& next = "") {
  nlohmann::json doc{{"items", items}};
  if (!next.empty()) doc["next"] = next;
  return FetchResponse{200, doc.dump(), "", 0, false};
}
nlohmann::json movie(const std::string& id, const std::string& title, int year) {
  return {{"id", id}, {"type", "movie"}, {"title", title}, {"year", year}, {"releaseDate", "2026-11-20"},
          {"url", "https://partner.example/title/" + id + "?ref=feed"}};
}
nlohmann::json episode(const std::string& id, const std::string& series_id, const std::string& series, int s, int e) {
  return {{"id", id}, {"type", "episode"}, {"series", {{"id", series_id}, {"title", series}}}, {"season", s},
          {"episode", e}, {"episodeTitle", "Episode " + std::to_string(e)}};
}
struct SyncFixture {
  TempDb t;
  Config config;
  std::shared_ptr<FakeFeed> feed = std::make_shared<FakeFeed>();
  std::unique_ptr<DiscoveryService> service;
  SyncFixture() {
    seed_catalog(*t.db);
    config = test_config();
    config.discovery_retry_base_ms = 0;
    auto f = feed;
    service = std::make_unique<DiscoveryService>(config, [f](const std::string&, const std::string&) { return f->next(); });
    t.db->exec("UPDATE discovery_state SET feed_url = 'https://partner.example/feed.json' WHERE id = 1;");
  }
  nlohmann::json run() { return service->run_feed(*t.db, "manual", "owner", "OWN-TEST01").run; }
  std::string status_of(const std::string& key) {
    auto q = t.db->prepare("SELECT status FROM discovery_items WHERE source_key = ?1;");
    q.bind(1, key);
    return q.step() ? q.text(0) : "missing";
  }
};
nlohmann::json base_listing() {
  return {movie("m1", "The Glass Harbor", 2026), movie("m2", "Paper Lanterns", 2024),
          {{"id", "s1"}, {"type", "series"}, {"title", "Northbound Signal"}, {"year", 2026}},
          episode("e1", "s1", "Northbound Signal", 1, 1), episode("e2", "s1", "Northbound Signal", 1, 2)};
}
}  // namespace

TEST(normalizes_titles_and_listing_urls) {
  EXPECT_EQ(normalize_title("The Glass Harbor"), std::string("glass harbor"));
  EXPECT_EQ(normalize_title("  Čudo & Šala: Part II! "), std::string("cudo and sala part ii"));
  EXPECT_EQ(normalize_title("Ocean’s Eleven"), std::string("oceans eleven"));
  EXPECT_EQ(clean_listing_url("https://Partner.example/title/9?token=abc#x"), std::string("https://partner.example/title/9"));
  EXPECT_EQ(clean_listing_url("https://cdn.example/movie/master.m3u8"), std::string(""));
  EXPECT_EQ(clean_listing_url("https://site.example/embed/123"), std::string(""));
  EXPECT_EQ(clean_listing_url("javascript:alert(1)"), std::string(""));
  EXPECT(!check_feed_url("http://partner.example/feed", false).empty());
  EXPECT(check_feed_url("http://127.0.0.1:9/feed", false).empty());
  EXPECT(!check_feed_url("http://127.0.0.1:9/feed", true).empty());
  EXPECT(!check_feed_url("https://user:pw@partner.example/feed", true).empty());
}

TEST(daily_schedule_follows_zagreb_time_across_dst) {
  // 2026-12-05 12:00 UTC (winter, CET = UTC+1): next run 2026-12-06 03:00 UTC.
  EXPECT_EQ(next_daily_run(1796472000000, 4, 0, "Europe/Zagreb"), std::int64_t{1796526000000});
  // 2027-03-27 12:00 UTC: the clocks go forward that night; 04:00 CEST = 02:00 UTC.
  EXPECT_EQ(next_daily_run(1806148800000, 4, 0, "Europe/Zagreb"), std::int64_t{1806199200000});
  // 2027-10-30 12:00 UTC: the clocks go back that night; 04:00 CET = 03:00 UTC.
  EXPECT_EQ(next_daily_run(1824897600000, 4, 0, "Europe/Zagreb"), std::int64_t{1824951600000});
  // Exactly at the slot, the next run is tomorrow; the previous run is that slot.
  EXPECT_EQ(next_daily_run(1796526000000, 4, 0, "Europe/Zagreb"), std::int64_t{1796526000000 + 86400000});
  EXPECT_EQ(previous_daily_run(1796526000000, 4, 0, "Europe/Zagreb"), std::int64_t{1796526000000});
}

TEST(first_run_sets_a_baseline_and_queues_titles_missing_from_the_catalog) {
  SyncFixture f;
  f.feed->queue = {ok_page(base_listing())};
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("baseline"));
  EXPECT_EQ(run["itemsSeen"].get<int>(), 5);
  // "Paper Lanterns" is listed at the source but not in the catalog: it goes to review
  // instead of disappearing into the baseline. The other four are already in the catalog.
  EXPECT_EQ(run["newMovies"].get<int>(), 1);
  EXPECT_EQ(f.status_of("feed:m2"), std::string("new"));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE status = 'in_catalog';"), 4);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE status = 'baseline';"), 0);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_state WHERE baseline_at IS NOT NULL;"), 1);
  // Listing URLs keep scheme, host and path only.
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE source_url LIKE '%?%';"), 0);
  // Discovery never touches the catalog.
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM titles;"), 3);
}

TEST(later_runs_detect_new_movies_series_and_episodes) {
  SyncFixture f;
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  auto listing = base_listing();
  listing.push_back(movie("m3", "Winter Orchard", 2026));                        // new movie
  listing.push_back(episode("e3", "s1", "Northbound Signal", 1, 3));             // new episode of a catalog series
  listing.push_back({{"id", "s2"}, {"type", "series"}, {"title", "Salt Roads"}, {"year", 2026}});  // new series
  listing.push_back(episode("e4", "s2", "Salt Roads", 1, 1));                    // its first episode
  f.feed->queue = {ok_page(listing)};
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("succeeded"));
  EXPECT_EQ(run["newMovies"].get<int>(), 1);
  EXPECT_EQ(run["newSeries"].get<int>(), 1);
  EXPECT_EQ(run["newEpisodes"].get<int>(), 2);
  EXPECT_EQ(run["unchanged"].get<int>(), 5);
  EXPECT_EQ(f.status_of("feed:m3"), std::string("new"));
  EXPECT_EQ(f.status_of("feed:e3"), std::string("new"));
  auto q = f.t.db->prepare("SELECT matched_title_id, first_seen_at <= last_seen_at FROM discovery_items WHERE source_key = 'feed:e3';");
  q.step();
  EXPECT_EQ(q.text(0), std::string("northbound"));
  EXPECT_EQ(q.int64(1), std::int64_t{1});
}

TEST(duplicates_and_ambiguous_titles_are_held_for_review) {
  SyncFixture f;
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  auto listing = base_listing();
  listing.push_back(movie("m2-again", "Paper Lanterns", 2024));                 // same work, another ID
  listing.push_back({{"id", "m4"}, {"type", "movie"}, {"title", "Glass Harbor"}});  // no year; catalog has one
  listing.push_back(movie("m5", "100% Proof", 2026));                           // catalog has 2025: off by one
  listing.push_back(episode("e1-again", "other", "Northbound Signal", 1, 1));    // episode already in the catalog
  listing.push_back(episode("e9", "s9", "Unknown Show", 2, 4));                  // series nowhere
  f.feed->queue = {ok_page(listing)};
  auto run = f.run();
  EXPECT_EQ(f.status_of("feed:m2-again"), std::string("duplicate"));
  EXPECT_EQ(f.status_of("feed:m4"), std::string("needs_review"));
  EXPECT_EQ(f.status_of("feed:m5"), std::string("needs_review"));
  EXPECT_EQ(f.status_of("feed:e1-again"), std::string("in_catalog"));
  EXPECT_EQ(f.status_of("feed:e9"), std::string("needs_review"));
  EXPECT_EQ(run["duplicatesSkipped"].get<int>(), 2);
  EXPECT_EQ(run["needsReview"].get<int>(), 3);
  EXPECT_EQ(run["newMovies"].get<int>(), 0);
}

TEST(outages_and_structure_changes_keep_the_last_good_state) {
  SyncFixture f;
  std::vector<nlohmann::json> big;
  nlohmann::json listing = base_listing();
  for (int i = 0; i < 30; ++i) listing.push_back(movie("bulk" + std::to_string(i), "Bulk Title " + std::to_string(i), 2020));
  f.feed->queue = {ok_page(listing)};
  f.run();
  const auto items_before = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;");
  const auto queued_before = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE status = 'new';");
  const auto success_before = count_rows(*f.t.db, "SELECT last_success_at FROM discovery_state;");
  // Outage: three attempts, then failed; nothing changes.
  f.feed->calls = 0;
  f.feed->queue = {FetchResponse{503, "", "", 0, false}};
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("failed"));
  EXPECT_EQ(run["errorCode"].get<std::string>(), std::string("source_unavailable"));
  EXPECT_EQ(run["attempts"].get<int>(), 3);
  EXPECT_EQ(f.feed->calls, 3);
  // Recovers on a retry.
  f.feed->queue = {FetchResponse{0, "", "connection reset", 0, false}, ok_page(listing)};
  EXPECT_EQ(f.run()["status"].get<std::string>(), std::string("succeeded"));
  const auto success_after_retry = count_rows(*f.t.db, "SELECT last_success_at FROM discovery_state;");
  EXPECT(success_after_retry >= success_before);
  // Empty response never wipes anything.
  f.feed->queue = {ok_page(nlohmann::json::array())};
  EXPECT_EQ(f.run()["errorCode"].get<std::string>(), std::string("empty_listing"));
  // Structure change: HTML instead of JSON, or mostly unreadable rows.
  f.feed->queue = {FetchResponse{200, "<!doctype html><html></html>", "", 0, false}};
  EXPECT_EQ(f.run()["errorCode"].get<std::string>(), std::string("structure_changed"));
  f.feed->queue = {ok_page({{{"kind", "film"}}, {{"kind", "film"}}, movie("ok", "Fine", 2020)})};
  EXPECT_EQ(f.run()["errorCode"].get<std::string>(), std::string("structure_changed"));
  // A listing that suddenly shrinks by more than half looks like an outage.
  f.feed->queue = {ok_page(base_listing())};
  EXPECT_EQ(f.run()["errorCode"].get<std::string>(), std::string("suspicious_drop"));
  // Access refused: no retries.
  f.feed->calls = 0;
  f.feed->queue = {FetchResponse{403, "", "", 0, false}};
  EXPECT_EQ(f.run()["errorCode"].get<std::string>(), std::string("source_denied"));
  EXPECT_EQ(f.feed->calls, 1);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), items_before);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE status = 'new';"), queued_before);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_state WHERE lock_run_id IS NOT NULL;"), 0);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM titles;"), 3);
}

TEST(run_lock_blocks_overlap_and_recovers_interrupted_runs) {
  SyncFixture f;
  const auto now = now_ms();
  // A run that is still holding its lease blocks a second run.
  f.t.db->exec("INSERT INTO discovery_runs (id, trigger, channel, started_at, status) VALUES (7, 'schedule', 'feed', 1, 'running');");
  f.t.db->prepare("UPDATE discovery_state SET lock_run_id = 7, lock_expires_at = ?1 WHERE id = 1;").bind(1, now + 600000).run();
  f.feed->queue = {ok_page(base_listing())};
  auto busy = f.service->run_feed(*f.t.db, "manual", "owner", "OWN-TEST01");
  EXPECT_EQ(busy.http_status, 409);
  EXPECT_EQ(busy.code, std::string("run_in_progress"));
  EXPECT_EQ(f.feed->calls, 0);
  // Once the lease has expired (the process died), the run is marked interrupted and replaced.
  f.t.db->prepare("UPDATE discovery_state SET lock_expires_at = ?1 WHERE id = 1;").bind(1, now - 1).run();
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("baseline"));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_runs WHERE id = 7 AND status = 'interrupted';"), 1);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_state WHERE lock_run_id IS NULL;"), 1);
}

TEST(no_permitted_source_is_recorded_as_skipped) {
  SyncFixture f;
  f.t.db->exec("UPDATE discovery_state SET feed_url = '' WHERE id = 1;");
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("skipped"));
  EXPECT_EQ(run["errorCode"].get<std::string>(), std::string("no_permitted_source"));
  EXPECT_EQ(f.feed->calls, 0);
  auto health = f.service->health(*f.t.db, false, now_ms());
  EXPECT_EQ(health["cinejoy"]["status"].get<std::string>(), std::string("available"));
  EXPECT_EQ(health["source"]["kind"].get<std::string>(), std::string("none"));
  EXPECT(!health["source"].contains("feedUrl"));  // Moderators do not see settings.
}

TEST(csv_import_twice_creates_no_duplicates_and_keeps_owner_edits) {
  SyncFixture f;
  const std::string csv =
      "type,title,year,series_title,season,episode,episode_title,source_url,release_date,id\n"
      "movie,Winter Orchard,2026,,,,,https://partner.example/w?x=1,2026-11-30,\n"
      "movie,\"Lanterns, Again\",2025,,,,,,,\n"
      "episode,,,Northbound Signal,1,3,The Third Night,,2026-12-01,\n"
      "series,Salt Roads,2026,,,,,,,\n";
  auto first = f.service->import_csv(*f.t.db, csv, "owner", "OWN-TEST01");
  EXPECT_EQ(first.http_status, 200);
  EXPECT_EQ(first.run["status"].get<std::string>(), std::string("succeeded"));  // CSV never baselines.
  EXPECT_EQ(first.run["newMovies"].get<int>(), 2);
  EXPECT_EQ(first.run["newEpisodes"].get<int>(), 1);
  EXPECT_EQ(first.run["newSeries"].get<int>(), 1);
  const auto rows = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;");
  EXPECT_EQ(rows, 4);
  // Owner edits the title of one candidate; a re-import does not overwrite it.
  auto id_q = f.t.db->prepare("SELECT id FROM discovery_items WHERE title = 'Winter Orchard';");
  id_q.step();
  const auto id = id_q.int64(0);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  EXPECT_EQ(f.service->update_item(*f.t.db, id, {{"ownerNote", "Check the festival cut."}}, me).status, 200);
  auto second = f.service->import_csv(*f.t.db, csv, "owner", "OWN-TEST01");
  EXPECT_EQ(second.run["unchanged"].get<int>(), 4);
  EXPECT_EQ(second.run["newMovies"].get<int>(), 0);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), rows);
  // Title edits stay through later imports.
  EXPECT_EQ(f.service->update_item(*f.t.db, id, {{"title", "Winter Orchard (Director's Cut)"}}, me).status, 200);
  f.service->import_csv(*f.t.db, csv, "owner", "OWN-TEST01");
  auto title_q = f.t.db->prepare("SELECT title, edited_fields, owner_note FROM discovery_items WHERE id = ?1;");
  title_q.bind(1, id);
  title_q.step();
  EXPECT_EQ(title_q.text(0), std::string("Winter Orchard (Director's Cut)"));
  EXPECT_EQ(title_q.text(1), std::string("title"));
  EXPECT_EQ(title_q.text(2), std::string("Check the festival cut."));
  // Bad files are rejected with row numbers and import nothing.
  auto bad = f.service->import_csv(*f.t.db, "type,title\nfilm,x\nfilm,y\n", "owner", "OWN-TEST01");
  EXPECT_EQ(bad.http_status, 400);
  EXPECT(bad.message.find("Row 2") != std::string::npos);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), rows);
}

TEST(discovered_titles_publish_only_after_source_rights_and_playback_check) {
  SyncFixture f;
  f.config.media_allowed_origins = {"https://cdn.example.com"};
  OwnerCatalog owner(f.config);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  f.service->import_csv(*f.t.db, "type,title,year\nmovie,Winter Orchard,2026\n", "owner", "OWN-TEST01");
  auto id_q = f.t.db->prepare("SELECT id FROM discovery_items;");
  id_q.step();
  const auto id = id_q.int64(0);
  auto draft = f.service->create_draft(*f.t.db, owner, id, nlohmann::json::object(), me);
  EXPECT_EQ(draft.status, 200);
  const auto title_id = draft.body["draftTitleId"].get<std::string>();
  EXPECT_EQ(title_id, std::string("winter-orchard-2026"));
  // Drafts are invisible publicly.
  TitleQuery q;
  q.search = "orchard";
  EXPECT_EQ(catalog_list(*f.t.db, q)["total"].get<int>(), 0);
  EXPECT(!catalog_title(*f.t.db, title_id).has_value());
  EXPECT(!playback_info(*f.t.db, title_id, std::nullopt).has_value());
  // Publishing is refused until all three checks pass, through either path.
  EXPECT_EQ(f.service->publish_item(*f.t.db, owner, id, me).status, 409);
  EXPECT_EQ(owner.update_title(*f.t.db, title_id, {{"status", "published"}}, me).status, 409);
  auto src = owner.add_source(*f.t.db, {{"titleId", title_id}, {"url", "https://cdn.example.com/w/master.m3u8"}}, me);
  EXPECT_EQ(src.status, 201);
  record_rights(*f.t.db, title_id, std::nullopt, true, "Licence WO-2026-14", "OWN-TEST01", now_ms());
  EXPECT_EQ(f.service->publish_item(*f.t.db, owner, id, me).status, 409);  // No playback check yet.
  auto sid_q = f.t.db->prepare("SELECT id FROM media_sources WHERE title_id = ?1;");
  sid_q.bind(1, title_id);
  sid_q.step();
  const auto source_id = sid_q.int64(0);
  EXPECT(!record_playback_check(*f.t.db, "glass-harbor", std::nullopt, source_id, now_ms()));  // Wrong title.
  EXPECT(playback_info(*f.t.db, title_id, std::nullopt, true).has_value());  // Owner preview works for drafts.
  EXPECT(record_playback_check(*f.t.db, title_id, std::nullopt, source_id, now_ms()));
  // Changing the source invalidates the check.
  owner.add_source(*f.t.db, {{"titleId", title_id}, {"url", "https://cdn.example.com/w/alt.mp4"}}, me);
  EXPECT(!publication_readiness(*f.t.db, title_id, std::nullopt).ready());
  EXPECT(record_playback_check(*f.t.db, title_id, std::nullopt, source_id, now_ms()));
  EXPECT_EQ(f.service->publish_item(*f.t.db, owner, id, me).status, 200);
  EXPECT(catalog_title(*f.t.db, title_id).has_value());
  EXPECT_EQ(catalog_list(*f.t.db, q)["total"].get<int>(), 1);
  // Library titles keep publishing without the discovery gate.
  EXPECT_EQ(owner.update_title(*f.t.db, "glass-harbor", {{"status", "draft"}}, me).status, 200);
  EXPECT_EQ(owner.update_title(*f.t.db, "glass-harbor", {{"status", "published"}}, me).status, 200);
}

TEST(discovered_episodes_stay_drafts_until_checked) {
  SyncFixture f;
  f.config.media_allowed_origins = {"https://cdn.example.com"};
  OwnerCatalog owner(f.config);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  f.service->import_csv(*f.t.db, "type,series_title,season,episode,episode_title\nepisode,Northbound Signal,1,3,Third\n",
                        "owner", "OWN-TEST01");
  auto id_q = f.t.db->prepare("SELECT id FROM discovery_items;");
  id_q.step();
  const auto id = id_q.int64(0);
  auto draft = f.service->create_draft(*f.t.db, owner, id, nlohmann::json::object(), me);
  EXPECT_EQ(draft.status, 200);
  const auto episode_id = draft.body["draftEpisodeId"].get<std::string>();
  EXPECT_EQ(episode_id, std::string("northbound-s01e03"));
  auto title = catalog_title(*f.t.db, "northbound");
  EXPECT_EQ((*title)["seasons"][0]["episodes"].size(), size_t(2));  // The draft episode is hidden.
  EXPECT_EQ(f.service->publish_item(*f.t.db, owner, id, me).status, 409);
  owner.add_source(*f.t.db, {{"titleId", "northbound"}, {"episodeId", episode_id}, {"url", "https://cdn.example.com/n/3.mp4"}}, me);
  record_rights(*f.t.db, "northbound", episode_id, true, "Licence NB-S1", "OWN-TEST01", now_ms());
  auto sid_q = f.t.db->prepare("SELECT id FROM media_sources WHERE episode_id = ?1;");
  sid_q.bind(1, episode_id);
  sid_q.step();
  EXPECT(record_playback_check(*f.t.db, "northbound", episode_id, sid_q.int64(0), now_ms()));
  EXPECT_EQ(f.service->publish_item(*f.t.db, owner, id, me).status, 200);
  title = catalog_title(*f.t.db, "northbound");
  EXPECT_EQ((*title)["seasons"][0]["episodes"].size(), size_t(3));
  const auto home = catalog_home(*f.t.db, now_ms());
  EXPECT_EQ(home["newEpisodes"].size(), size_t(1));
  EXPECT_EQ(home["newEpisodes"][0]["id"].get<std::string>(), episode_id);
}

TEST(namespaced_ids_keep_one_key_across_csv_feed_and_collector) {
  SyncFixture f;
  // Catch-up by CSV first, then the same titles from the daily listing: no duplicates.
  const std::string csv =
      "id,type,title,year,series_id,series_title,season,episode,episode_title,release_date\n"
      "tmdb:movie:701,movie,Winter Orchard,2026,,,,,,2026-11-27\n"
      "tmdb:series:801,series,Salt Roads,2026,,,,,,\n"
      "tmdb:series:801:s1e1,episode,,,tmdb:series:801,Salt Roads,1,1,Low Tide,\n";
  auto first = f.service->import_csv(*f.t.db, csv, "owner", "OWN-TEST01");
  EXPECT_EQ(first.run["newMovies"].get<int>(), 1);
  EXPECT_EQ(first.run["newSeries"].get<int>(), 1);
  EXPECT_EQ(first.run["newEpisodes"].get<int>(), 1);
  EXPECT_EQ(f.status_of("tmdb:movie:701"), std::string("new"));
  nlohmann::json listing = base_listing();
  listing.push_back(movie("tmdb:movie:701", "Winter Orchard", 2026));
  listing.push_back({{"id", "tmdb:series:801"}, {"type", "series"}, {"title", "Salt Roads"}, {"year", 2026}});
  listing.push_back(episode("tmdb:series:801:s1e1", "tmdb:series:801", "Salt Roads", 1, 1));
  listing.push_back(episode("tmdb:series:801:s1e2", "tmdb:series:801", "Salt Roads", 1, 2));
  f.feed->queue = {ok_page(listing)};
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("baseline"));
  EXPECT_EQ(run["newEpisodes"].get<int>(), 1);  // Only S1E2 is new.
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE source_key LIKE 'tmdb:%';"), 4);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items WHERE status = 'duplicate';"), 0);
  // Running the same listing again creates nothing.
  const auto rows = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;");
  f.feed->queue = {ok_page(listing)};
  auto again = f.run();
  EXPECT_EQ(again["newMovies"].get<int>() + again["newSeries"].get<int>() + again["newEpisodes"].get<int>(), 0);
  EXPECT_EQ(again["unchanged"].get<int>(), static_cast<int>(listing.size()));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), rows);
}

TEST(new_season_and_new_episode_attach_to_the_existing_series) {
  SyncFixture f;
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  nlohmann::json listing = base_listing();
  listing.push_back(episode("e3", "s1", "Northbound Signal", 1, 3));  // next episode, same season
  listing.push_back(episode("e21", "s1", "Northbound Signal", 2, 1));  // a new season
  f.feed->queue = {ok_page(listing)};
  auto run = f.run();
  EXPECT_EQ(run["newEpisodes"].get<int>(), 2);
  auto q = f.t.db->prepare(
      "SELECT matched_title_id, season, episode FROM discovery_items WHERE source_key IN ('feed:e3', 'feed:e21')"
      " ORDER BY season, episode;");
  q.step();
  EXPECT_EQ(q.text(0), std::string("northbound"));
  EXPECT_EQ(q.int64(1), std::int64_t{1});
  EXPECT_EQ(q.int64(2), std::int64_t{3});
  q.step();
  EXPECT_EQ(q.text(0), std::string("northbound"));
  EXPECT_EQ(q.int64(1), std::int64_t{2});
  // Drafting it creates S2E1 under the existing series, as a draft, with its dates apart.
  OwnerCatalog owner(f.config);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  auto id_q = f.t.db->prepare("SELECT id FROM discovery_items WHERE source_key = 'feed:e21';");
  id_q.step();
  auto draft = f.service->create_draft(*f.t.db, owner, id_q.int64(0), nlohmann::json::object(), me);
  EXPECT_EQ(draft.status, 200);
  EXPECT_EQ(draft.body["draftEpisodeId"].get<std::string>(), std::string("northbound-s02e01"));
  EXPECT_EQ(count_rows(*f.t.db,
                       "SELECT COUNT(*) FROM episodes WHERE id = 'northbound-s02e01' AND season_number = 2 AND status = 'draft'"
                       " AND first_discovered_at IS NOT NULL AND published_at IS NULL;"),
            1);
}

TEST(known_candidates_follow_the_catalog) {
  SyncFixture f;
  OwnerCatalog owner(f.config);
  AccessIdentity me{Role::owner, "OWN-TEST01", "csrf", "hash", 0};
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  EXPECT_EQ(f.status_of("feed:m2"), std::string("new"));
  // The owner adds "Paper Lanterns" by hand: the next run marks the candidate as in the catalog.
  EXPECT_EQ(owner.create_title(*f.t.db, {{"id", "paper-lanterns"}, {"kind", "movie"}, {"name", "Paper Lanterns"},
                                         {"synopsis", ""}, {"year", 2024}}, me, "owner").status, 201);
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  EXPECT_EQ(f.status_of("feed:m2"), std::string("in_catalog"));
  // A title deleted from the catalog returns to review.
  f.t.db->exec("DELETE FROM titles WHERE id = 'paper-lanterns';");
  f.feed->queue = {ok_page(base_listing())};
  auto run = f.run();
  EXPECT_EQ(f.status_of("feed:m2"), std::string("new"));
  EXPECT_EQ(run["newMovies"].get<int>(), 1);
  // Legacy 'baseline' candidates that are not in the catalog are queued when seen again.
  f.t.db->exec("UPDATE discovery_items SET status = 'baseline', matched_title_id = NULL WHERE source_key = 'feed:m2';");
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  EXPECT_EQ(f.status_of("feed:m2"), std::string("new"));
}

TEST(interrupted_paginated_import_applies_nothing) {
  SyncFixture f;
  f.feed->queue = {ok_page(base_listing())};
  f.run();
  auto success_q = [&] { return count_rows(*f.t.db, "SELECT last_success_at FROM discovery_state;"); };
  const auto checkpoint = success_q();
  const auto rows = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;");
  // Page 1 arrives with a new movie; page 2 keeps failing: nothing is saved and the
  // checkpoint stays where it was, so the next run picks the movie up again.
  f.feed->queue = {ok_page(nlohmann::json::array({movie("m7", "Late Ferry", 2026)}), "https://partner.example/feed.json?page=2"),
                   FetchResponse{503, "", "", 0, false}};
  auto run = f.run();
  EXPECT_EQ(run["status"].get<std::string>(), std::string("failed"));
  EXPECT_EQ(run["errorCode"].get<std::string>(), std::string("source_unavailable"));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), rows);
  EXPECT_EQ(success_q(), checkpoint);
  nlohmann::json page2 = base_listing();
  f.feed->queue = {ok_page(nlohmann::json::array({movie("m7", "Late Ferry", 2026)}), "https://partner.example/feed.json?page=2"), ok_page(page2)};
  auto retry = f.run();
  EXPECT_EQ(retry["status"].get<std::string>(), std::string("succeeded"));
  EXPECT_EQ(f.status_of("feed:m7"), std::string("new"));
  EXPECT(success_q() >= checkpoint);
}

TEST(collector_command_runs_through_the_same_import) {
  SyncFixture f;
  const auto dir = fs::temp_directory_path() / ("milf-collector-" + std::to_string(::getpid()));
  fs::create_directories(dir);
  {
    nlohmann::json doc{{"items", base_listing()},
                       {"coverage", {{"source", "test"}, {"movies", 2}, {"series", 1}, {"episodes", 2}}}};
    doc["items"].push_back(movie("tmdb:movie:9", "Quiet Hours", 2025));
    std::ofstream(dir / "feed.json") << doc.dump();
  }
  Config config = f.config;
  config.discovery_collector_command = "cat '" + (dir / "feed.json").string() + "'";
  DiscoveryService service(config);
  auto run = service.run_feed(*f.t.db, "manual", "owner", "OWN-TEST01").run;
  EXPECT_EQ(run["status"].get<std::string>(), std::string("baseline"));
  EXPECT_EQ(run["coverage"]["source"].get<std::string>(), std::string("test"));
  EXPECT_EQ(f.status_of("tmdb:movie:9"), std::string("new"));
  auto health = service.health(*f.t.db, true, now_ms());
  EXPECT_EQ(health["source"]["kind"].get<std::string>(), std::string("collector"));
  EXPECT(health["lastSuccessfulRun"].is_object());
  // Same output again: nothing new.
  auto again = service.run_feed(*f.t.db, "manual", "owner", "OWN-TEST01").run;
  EXPECT_EQ(again["status"].get<std::string>(), std::string("succeeded"));
  EXPECT_EQ(again["unchanged"].get<int>(), 6);
  const auto rows = count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;");
  // Unavailable source: retried, then failed; the last success stays visible.
  config.discovery_collector_command = "echo 'CineJoy could not be reached' >&2; exit 3";
  DiscoveryService down(config);
  auto failed = down.run_feed(*f.t.db, "schedule", "system", "SCHEDULER").run;
  EXPECT_EQ(failed["status"].get<std::string>(), std::string("failed"));
  EXPECT_EQ(failed["errorCode"].get<std::string>(), std::string("source_unavailable"));
  EXPECT_EQ(failed["attempts"].get<int>(), 3);
  EXPECT(failed["errorMessage"].get<std::string>().find("could not be reached") != std::string::npos);
  auto h2 = down.health(*f.t.db, true, now_ms());
  EXPECT_EQ(h2["lastSuccessfulRun"]["id"].get<int>(), again["id"].get<int>());
  EXPECT_EQ(h2["totals"]["failedSinceLastSuccess"].get<int>(), 1);
  // A changed page structure is not retried.
  config.discovery_collector_command = "exit 4";
  DiscoveryService changed(config);
  auto structure = changed.run_feed(*f.t.db, "manual", "owner", "OWN-TEST01").run;
  EXPECT_EQ(structure["errorCode"].get<std::string>(), std::string("structure_changed"));
  EXPECT_EQ(structure["attempts"].get<int>(), 1);
  // A collector that hangs is stopped at its timeout.
  config.discovery_collector_command = "sleep 30";
  config.discovery_collector_timeout_seconds = 1;
  DiscoveryService hung(config);
  const auto started = std::chrono::steady_clock::now();
  auto timeout = hung.run_feed(*f.t.db, "manual", "owner", "OWN-TEST01").run;
  EXPECT_EQ(timeout["status"].get<std::string>(), std::string("failed"));
  EXPECT(std::chrono::steady_clock::now() - started < std::chrono::seconds(10));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_items;"), rows);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM discovery_state WHERE lock_run_id IS NOT NULL;"), 0);
  std::error_code ec;
  fs::remove_all(dir, ec);
}

TEST(summaries_say_what_can_be_played_before_the_click) {
  TempDb t;
  seed_catalog(*t.db);
  t.db->exec(R"SQL(
INSERT INTO titles (id, kind, name, synopsis, year, runtime_seconds, featured, created_at, updated_at) VALUES
  ('listed-only', 'movie', 'Listed Only', 'Catalog entry without a video.', 2024, 90, 0, 4, 4);
INSERT INTO title_genres VALUES ('listed-only', 'Drama'), ('listed-only', 'Comedy');
INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds, has_still) VALUES
  ('northbound-s01e03', 'northbound', 1, 3, 'Not Yet', 'Listed, no video yet.', 40, 0);
)SQL");
  std::map<std::string, nlohmann::json> by_id;
  const auto list = catalog_list(*t.db, TitleQuery{});
  for (const auto& item : list["items"]) by_id[item["id"].get<std::string>()] = item;
  EXPECT(by_id["glass-harbor"]["available"].get<bool>());
  EXPECT(!by_id["listed-only"]["available"].get<bool>());
  EXPECT(by_id["northbound"]["available"].get<bool>());
  EXPECT_EQ(by_id["northbound"]["episodeCount"].get<int>(), 3);
  EXPECT_EQ(by_id["northbound"]["playableEpisodeCount"].get<int>(), 2);
  // Genres come from the same query (no query per row) and stay sorted.
  EXPECT_EQ(by_id["listed-only"]["genres"].dump(), std::string(R"(["Comedy","Drama"])"));
  EXPECT_EQ(by_id["percent-test"]["genres"].dump(), std::string("[]"));
  EXPECT(!(*catalog_title(*t.db, "listed-only"))["available"].get<bool>());

  // The player learns whether the next episode can be played.
  auto second = playback_info(*t.db, "northbound", std::string("northbound-s01e02"));
  EXPECT(second.has_value() && (*second)["nextEpisode"]["id"] == "northbound-s01e03");
  EXPECT(second.has_value() && !(*second)["nextEpisode"]["available"].get<bool>());
  auto first = playback_info(*t.db, "northbound", std::nullopt);
  EXPECT(first.has_value() && (*first)["nextEpisode"]["available"].get<bool>());
}

TEST(episode_source_checks_use_an_index) {
  // Without migration 9, SQLite 3.45 scanned every source for every episode (3.1 s for the
  // home page of a 2,800-title catalog).
  TempDb t;
  auto q = t.db->prepare(
      "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM episodes e WHERE EXISTS"
      " (SELECT 1 FROM media_sources m WHERE m.episode_id = e.id);");
  std::string plan;
  while (q.step()) plan += q.text(3) + "\n";
  EXPECT(plan.find("idx_media_sources_episode") != std::string::npos);
}

TEST(scheduler_survives_errors_and_stops_promptly) {
  // A database that cannot be opened (its folder is a file) makes every attempt fail; the
  // scheduler must keep running and retry instead of ending, and stop() must not wait out
  // the 60-second retry delay.
  const auto dir = fs::temp_directory_path() / ("milf-sched-" + std::to_string(::getpid()));
  fs::create_directories(dir);
  { std::ofstream(dir / "not-a-folder") << "x"; }
  Config config = test_config();
  config.database_path = dir / "not-a-folder" / "db.sqlite3";
  DiscoveryService service(config, [](const std::string&, const std::string&) { return FetchResponse{}; });
  milf::log::set_level("error");
  {
    DiscoveryScheduler scheduler(service, config);
    scheduler.start();
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    EXPECT(service.scheduler_active.load());
    const auto started = std::chrono::steady_clock::now();
    scheduler.stop();
    EXPECT(std::chrono::steady_clock::now() - started < std::chrono::seconds(5));
  }
  milf::log::set_level("warn");
  EXPECT(!service.scheduler_active.load());
  std::error_code ec;
  fs::remove_all(dir, ec);
}


// ---- Artwork from an authorized provider (fixture TMDB server on 127.0.0.1) -------------
namespace {

struct FakeTmdb {
  httplib::Server server;
  std::thread thread;
  int port = 0;
  fs::path images;
  std::map<std::string, int> hits;
  std::mutex mu;
  std::string token = "fixture-token";

  explicit FakeTmdb(const fs::path& dir) : images(dir / "img") {
    fs::create_directories(images);
    auto make = [&](const std::string& name, const std::string& color, const std::string& size) {
      run_process({"ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=" + color + ":s=" + size,
                   "-frames:v", "1", (images / name).string()});
    };
    make("dune84-p.jpg", "red", "400x600");
    make("dune84-b.jpg", "orange", "960x540");
    make("dune21-p.jpg", "blue", "400x600");
    make("dune21-b.jpg", "navy", "960x540");
    make("hl-p.jpg", "green", "400x600");
    make("hl-s1e1.jpg", "white", "640x360");
    make("hl-s1e2.jpg", "gray", "640x360");
    make("hl-s2e1.jpg", "black", "640x360");
    make("tall.jpg", "purple", "400x600");
    make("locked-p.jpg", "yellow", "400x600");
    std::ofstream(images / "broken.jpg") << "this is not an image";
    const std::map<std::string, std::string> api = {
        {"/3/movie/100", R"({"title":"Dune","original_title":"Dune","release_date":"1984-12-14","overview":"Paul Atreides on Arrakis.","poster_path":"/dune84-p.jpg","backdrop_path":"/dune84-b.jpg"})"},
        {"/3/movie/200", R"({"title":"Dune","release_date":"2021-09-15","poster_path":"/dune21-p.jpg","backdrop_path":"/dune21-b.jpg"})"},
        {"/3/tv/300", R"({"name":"Harbor Lights","first_air_date":"2019-03-01","poster_path":"/hl-p.jpg","backdrop_path":null})"},
        {"/3/tv/300/season/1", R"({"episodes":[{"episode_number":1,"still_path":"/hl-s1e1.jpg","overview":"Pilot."},{"episode_number":2,"still_path":"/hl-s1e2.jpg"}]})"},
        {"/3/tv/300/season/2", R"({"episodes":[{"episode_number":1,"still_path":"/hl-s2e1.jpg"},{"episode_number":2,"still_path":null}]})"},
        {"/3/movie/400", R"({"title":"Broken Reel","release_date":"2020-01-01","poster_path":"/broken.jpg","backdrop_path":"/tall.jpg"})"},
        {"/3/movie/500", R"({"title":"Someone Else's Film","release_date":"2020-01-01","poster_path":"/dune84-p.jpg"})"},
        {"/3/movie/600", R"({"title":"Locked Film","release_date":"2022-01-01","poster_path":"/locked-p.jpg","backdrop_path":"/dune84-b.jpg"})"},
    };
    server.Get(R"(/3/.*)", [this, api](const httplib::Request& req, httplib::Response& res) {
      {
        std::lock_guard<std::mutex> lock(mu);
        ++hits[req.path];
      }
      if (req.get_header_value("Authorization") != "Bearer " + token) {
        res.status = 401;
        res.set_content(R"({"success":false,"status_code":7})", "application/json");
        return;
      }
      if (req.path == "/3/authentication") return res.set_content(R"({"success":true})", "application/json");
      const auto it = api.find(req.path);
      if (it == api.end()) {
        res.status = 404;
        return res.set_content(R"({"success":false})", "application/json");
      }
      res.set_content(it->second, "application/json");
    });
    server.Get(R"(/t/p/original/([a-z0-9-]+\.jpg))", [this](const httplib::Request& req, httplib::Response& res) {
      {
        std::lock_guard<std::mutex> lock(mu);
        ++hits[req.path];
      }
      std::ifstream in(images / req.matches[1].str(), std::ios::binary);
      if (!in) {
        res.status = 404;
        return;
      }
      res.set_content(std::string(std::istreambuf_iterator<char>(in), {}), "image/jpeg");
    });
    port = server.bind_to_any_port("127.0.0.1");
    thread = std::thread([this] { server.listen_after_bind(); });
    server.wait_until_ready();
  }
  ~FakeTmdb() {
    server.stop();
    if (thread.joinable()) thread.join();
  }
  int image_hits() {
    std::lock_guard<std::mutex> lock(mu);
    int n = 0;
    for (const auto& [path, count] : hits) {
      if (path.rfind("/t/p/", 0) == 0) n += count;
    }
    return n;
  }
};

struct ArtworkFixture {
  TempDb t;
  FakeTmdb tmdb{t.dir};
  Config config = test_config();
  ArtworkFixture() {
    config.media_root = t.dir / "media";
    config.tmdb_read_access_token = tmdb.token;
    config.tmdb_api_base = "http://127.0.0.1:" + std::to_string(tmdb.port) + "/3";
    config.tmdb_image_base = "http://127.0.0.1:" + std::to_string(tmdb.port) + "/t/p/original";
    t.db->exec(R"SQL(
INSERT INTO titles (id, kind, name, synopsis, year, created_at, updated_at, poster_mode, backdrop_mode, external_key) VALUES
  ('dune-1984', 'movie', 'Dune', '', 1984, 1, 1, 'none', 'none', 'tmdb:movie:100'),
  ('dune-2021', 'movie', 'Dune', 'Owner synopsis.', 2021, 1, 1, 'none', 'none', 'tmdb:movie:200'),
  ('harbor-lights', 'series', 'Harbor Lights', '', 2019, 1, 1, 'none', 'none', 'tmdb:series:300'),
  ('broken-reel', 'movie', 'Broken Reel', '', 2020, 1, 1, 'none', 'none', 'tmdb:movie:400'),
  ('wrong-match', 'movie', 'Midnight Orchard', '', 2025, 1, 1, 'none', 'none', 'tmdb:movie:500'),
  ('locked-film', 'movie', 'Locked Film', '', 2022, 1, 1, 'library', 'library', 'tmdb:movie:600'),
  ('no-id', 'movie', 'Paper Lanterns', '', 2024, 1, 1, 'none', 'none', '');
INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds) VALUES
  ('harbor-lights-s01e01', 'harbor-lights', 1, 1, 'Episode 1', '', 1),
  ('harbor-lights-s01e02', 'harbor-lights', 1, 2, 'Episode 2', '', 1),
  ('harbor-lights-s02e01', 'harbor-lights', 2, 1, 'Episode 1', '', 1),
  ('harbor-lights-s02e02', 'harbor-lights', 2, 2, 'Episode 2', '', 1);
-- Owner artwork: the poster is locked, the backdrop is the owner's but unlocked.
INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, locked, updated_at) VALUES
  ('locked-film', '', 'poster', 'owner', 'Owner upload', 'owner_supplied', 1, 1),
  ('locked-film', '', 'backdrop', 'owner', 'Owner library', 'owner_supplied', 0, 1);
)SQL");
  }
  std::string field(const std::string& title, const std::string& episode, const std::string& kind, const std::string& column) {
    // column is one of the fixed names used below, never user input.
    auto q = t.db->prepare("SELECT " + column + " FROM artwork WHERE title_id = ?1 AND episode_id = ?2 AND kind = ?3;");
    q.bind(1, title).bind(2, episode).bind(3, kind);
    return q.step() ? q.text(0) : "missing";
  }
  size_t originals() {
    const auto dir = config.media_root / "artwork" / "originals";
    if (!fs::exists(dir)) return 0;
    return static_cast<size_t>(std::distance(fs::directory_iterator(dir), fs::directory_iterator()));
  }
};

}  // namespace

TEST(artwork_is_imported_by_stable_id_and_never_by_name) {
  if (!program_available("ffmpeg")) return;
  ArtworkFixture f;
  ArtworkService service(f.config);
  EXPECT(service.check_provider()["authenticated"].get<bool>());
  auto report = service.refresh(*f.t.db, {});
  EXPECT(report.error.empty());
  // Remake with the same name: each title gets its own record's artwork.
  EXPECT_EQ(f.field("dune-1984", "", "poster", "status"), std::string("provider"));
  EXPECT_EQ(f.field("dune-2021", "", "poster", "status"), std::string("provider"));
  EXPECT(f.field("dune-1984", "", "poster", "source_url").find("/dune84-p.jpg") != std::string::npos);
  EXPECT(f.field("dune-2021", "", "poster", "source_url").find("/dune21-p.jpg") != std::string::npos);
  EXPECT(f.field("dune-1984", "", "poster", "content_hash") != f.field("dune-2021", "", "poster", "content_hash"));
  EXPECT_EQ(f.field("dune-1984", "", "poster", "reuse_status"), std::string("licensed"));
  EXPECT(f.field("dune-1984", "", "poster", "attribution").find("TMDB") != std::string::npos);
  EXPECT(fs::exists(f.config.media_root / "library" / "dune-1984" / "poster-240.jpg"));
  EXPECT(fs::exists(f.config.media_root / "library" / "dune-1984" / "backdrop-1920.jpg"));
  // Metadata: an empty synopsis is filled; the owner's text is kept.
  auto syn = f.t.db->prepare("SELECT synopsis FROM titles WHERE id = ?1;");
  syn.bind(1, "dune-1984");
  syn.step();
  EXPECT_EQ(syn.text(0), std::string("Paul Atreides on Arrakis."));
  auto syn2 = f.t.db->prepare("SELECT synopsis FROM titles WHERE id = 'dune-2021';");
  syn2.step();
  EXPECT_EQ(syn2.text(0), std::string("Owner synopsis."));
  // Multi-season series: stills per season and episode; a missing backdrop is a placeholder.
  EXPECT_EQ(f.field("harbor-lights", "", "poster", "status"), std::string("provider"));
  EXPECT_EQ(f.field("harbor-lights", "", "backdrop", "status"), std::string("placeholder"));
  EXPECT_EQ(f.field("harbor-lights", "harbor-lights-s01e02", "episode_still", "status"), std::string("provider"));
  EXPECT(f.field("harbor-lights", "harbor-lights-s02e01", "episode_still", "source_url").find("/hl-s2e1.jpg") != std::string::npos);
  EXPECT_EQ(f.field("harbor-lights", "harbor-lights-s02e02", "episode_still", "status"), std::string("placeholder"));
  EXPECT(fs::exists(f.config.media_root / "library" / "harbor-lights" / "harbor-lights-s02e01" / "still-640.jpg"));
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM episodes WHERE title_id = 'harbor-lights' AND has_still = 1;"), 3);
  auto bmode = f.t.db->prepare("SELECT backdrop_mode FROM titles WHERE id = 'harbor-lights';");
  bmode.step();
  EXPECT_EQ(bmode.text(0), std::string("none"));  // Placeholder shown; the poster is never stretched into the hero.
  // Broken image: recorded as failed. A portrait image is never used as a backdrop.
  EXPECT_EQ(f.field("broken-reel", "", "poster", "status"), std::string("failed"));
  EXPECT_EQ(f.field("broken-reel", "", "backdrop", "status"), std::string("review"));
  // A record that does not match the title (name or year) is not imported.
  EXPECT_EQ(f.field("wrong-match", "", "poster", "status"), std::string("review"));
  EXPECT(!fs::exists(f.config.media_root / "library" / "wrong-match" / "poster-240.jpg"));
  // No stable ID: placeholder and review, even though the name exists elsewhere.
  EXPECT_EQ(f.field("no-id", "", "poster", "status"), std::string("placeholder"));
  // Owner artwork: locked and unlocked owner choices are both kept.
  EXPECT_EQ(f.field("locked-film", "", "poster", "status"), std::string("owner"));
  EXPECT_EQ(f.field("locked-film", "", "backdrop", "status"), std::string("owner"));
  EXPECT(!fs::exists(f.config.media_root / "library" / "locked-film" / "poster-240.jpg"));
  EXPECT_EQ(report.owner_kept, 1);
  EXPECT_EQ(report.locked, 1);

  // Second run: nothing downloaded, no new files, no duplicate rows.
  const int hits = f.tmdb.image_hits();
  const auto files = f.originals();
  const auto rows = count_rows(*f.t.db, "SELECT COUNT(*) FROM artwork;");
  auto again = service.refresh(*f.t.db, {});
  EXPECT_EQ(again.imported, 0);
  EXPECT_EQ(f.originals(), files);
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM artwork;"), rows);
  // Only the failed and review placements are fetched again.
  EXPECT(f.tmdb.image_hits() - hits <= 2);

  // Force replaces unlocked owner artwork, never a locked one.
  ArtworkOptions force;
  force.force = true;
  force.title_id = "locked-film";
  service.refresh(*f.t.db, force);
  EXPECT_EQ(f.field("locked-film", "", "poster", "status"), std::string("owner"));
  EXPECT_EQ(f.field("locked-film", "", "backdrop", "status"), std::string("provider"));
  // Identical bytes are stored once: locked-film's backdrop is dune-1984's backdrop.
  EXPECT_EQ(f.field("locked-film", "", "backdrop", "content_hash"), f.field("dune-1984", "", "backdrop", "content_hash"));
  EXPECT_EQ(f.originals(), files);
}

TEST(artwork_owner_choices_and_corrected_matches) {
  if (!program_available("ffmpeg")) return;
  ArtworkFixture f;
  ArtworkService service(f.config);
  OwnerCatalog owner(f.config);
  AccessIdentity id;
  id.role = Role::owner;
  id.audit_id = "OWN-TEST01";
  service.refresh(*f.t.db, {});
  // Lock the imported poster, then correct the match to another record: the lock holds.
  EXPECT(owner.set_artwork_lock(*f.t.db, "dune-1984", "poster", "", true, id).status == 200);
  EXPECT(owner.set_links(*f.t.db, "wrong-match", {{"externalKey", "tmdb:series:1"}}, id).status == 400);  // kind mismatch
  EXPECT(owner.set_links(*f.t.db, "wrong-match", {{"externalKey", "tmdb:movie:100"}}, id).status == 409);  // taken
  EXPECT(owner.set_links(*f.t.db, "dune-1984", {{"externalKey", "tmdb:movie:200"}}, id).status == 409);
  EXPECT(owner.set_links(*f.t.db, "dune-2021", {{"externalKey", ""}}, id).status == 200);
  EXPECT(owner.set_links(*f.t.db, "dune-1984", {{"externalKey", "tmdb:movie:200"}, {"sourcePageUrl", "https://listing.example/movie/200"}}, id).status == 200);
  service.refresh(*f.t.db, {});
  // The unlocked backdrop follows the corrected match; the locked poster stays.
  EXPECT(f.field("dune-1984", "", "poster", "source_url").find("/dune84-p.jpg") != std::string::npos);
  EXPECT_EQ(f.field("dune-1984", "", "backdrop", "status"), std::string("review"));  // 2021 record vs a 1984 title
  auto detail = owner.title_detail(*f.t.db, "dune-1984").body;
  EXPECT_EQ(detail["sourcePageUrl"].get<std::string>(), std::string("https://listing.example/movie/200"));
  EXPECT(detail["artworkRecords"].size() >= 2);
  // Removing artwork is an owner choice: locked placeholder, never refilled.
  EXPECT(owner.set_artwork(*f.t.db, "harbor-lights", "poster", {{"mode", "none"}}, id).status == 200);
  service.refresh(*f.t.db, {});
  EXPECT_EQ(f.field("harbor-lights", "", "poster", "status"), std::string("placeholder"));
  EXPECT_EQ(f.field("harbor-lights", "", "poster", "locked"), std::string("1"));
  // A rejected token stops the run without changing anything.
  Config bad = f.config;
  bad.tmdb_read_access_token = "wrong";
  const auto before = count_rows(*f.t.db, "SELECT COUNT(*) FROM artwork WHERE status = 'provider';");
  ArtworkOptions all;
  all.force = true;
  auto denied = ArtworkService(bad).refresh(*f.t.db, all);
  EXPECT(!denied.error.empty());
  EXPECT(denied.error.find("wrong") == std::string::npos);  // The token is never echoed.
  EXPECT_EQ(count_rows(*f.t.db, "SELECT COUNT(*) FROM artwork WHERE status = 'provider';"), before);
  EXPECT(!ArtworkService(bad).check_provider()["authenticated"].get<bool>());
}

TEST(stable_ids_keep_a_remake_apart_from_the_original) {
  SyncFixture f;
  f.t.db->exec(
      "INSERT INTO titles (id, kind, name, synopsis, year, created_at, updated_at, external_key) VALUES"
      " ('dune-1984', 'movie', 'Dune', '', 1984, 1, 1, 'tmdb:movie:100');");
  const std::string csv =
      "id,type,title,year\n"
      "tmdb:movie:100,movie,Dune,1984\n"
      "tmdb:movie:200,movie,Dune,2021\n"
      "tmdb:movie:300,movie,Dune,1984\n";
  f.service->import_csv(*f.t.db, csv, "owner", "OWN-TEST01");
  EXPECT_EQ(f.status_of("tmdb:movie:100"), std::string("in_catalog"));
  EXPECT_EQ(f.status_of("tmdb:movie:200"), std::string("new"));           // the remake
  EXPECT_EQ(f.status_of("tmdb:movie:300"), std::string("needs_review"));  // same name and year, other ID
}

// Re-importing a film (the Big Buck Bunny path) keeps owner edits, the title's ID and its
// viewing history, stores the credits, turns non-AAC audio into AAC without re-encoding
// H.264, and leaves one record and one video file. Needs ffmpeg; skipped without it.
TEST(reimport_keeps_owner_edits_and_stores_credits) {
  if (!program_available("ffmpeg") || !program_available("ffprobe")) {
    std::cerr << "  (skipped: ffmpeg is not installed)\n";
    return;
  }
  TempDb t;
  Config config = test_config();
  config.media_root = t.dir / "media";
  const fs::path src = t.dir / "film";
  fs::create_directories(src);
  auto ok = [](const std::vector<std::string>& a) { return run_process(a).exit_code == 0; };
  EXPECT(ok({"ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-f",
             "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a",
             "libmp3lame", "-shortest", (src / "video.mp4").string()}));
  EXPECT(ok({"ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x8EDFFF:size=400x600", "-frames:v", "1",
             (src / "poster.jpg").string()}));
  EXPECT(ok({"ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x080E16:size=1280x720", "-frames:v", "1",
             (src / "backdrop.jpg").string()}));
  nlohmann::json spec = {{"id", "open-film"},     {"kind", "movie"},          {"name", "Open Film"},
               {"synopsis", "First."}, {"year", 2008},             {"maturityRating", "G"},
               {"genres", {"Animation"}}, {"poster", "poster.jpg"}, {"backdrop", "backdrop.jpg"},
               {"video", "video.mp4"}, {"hls", false},
               {"credits", {{"heading", "Credits"}, {"attribution", "(c) Example"}, {"license", {{"name", "CC BY 3.0"}}}}}};
  std::ofstream(src / "title.json") << spec.dump();
  ImportOptions options;
  options.preserve_owner_edits = true;
  EXPECT_EQ(import_title(config, *t.db, src, options).title_id, std::string("open-film"));

  // The audio became AAC; the video stream was copied (still H.264).
  const auto probe = run_process({"ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0",
                                  (config.media_root / "library/open-film/video.mp4").string()},
                                 true);
  EXPECT(probe.output.find("h264") != std::string::npos);
  EXPECT(probe.output.find("aac") != std::string::npos);
  EXPECT(probe.output.find("mp3") == std::string::npos);

  // The owner renames it and someone watches it.
  t.db->exec("UPDATE titles SET name = 'Owner Name', synopsis = 'Owner synopsis.' WHERE id = 'open-film';");
  t.db->exec("DELETE FROM title_genres WHERE title_id = 'open-film';");
  t.db->exec("INSERT INTO title_genres (title_id, genre) VALUES ('open-film', 'Comedy');");
  spec["credits"]["attribution"] = "(c) Example, updated";
  std::ofstream(src / "title.json") << spec.dump();
  import_title(config, *t.db, src, options);

  auto q = t.db->prepare("SELECT name, synopsis, credits FROM titles WHERE id = 'open-film';");
  EXPECT(q.step());
  EXPECT_EQ(q.text(0), std::string("Owner Name"));
  EXPECT_EQ(q.text(1), std::string("Owner synopsis."));
  EXPECT_EQ(nlohmann::json::parse(q.text(2))["attribution"].get<std::string>(), std::string("(c) Example, updated"));
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM titles WHERE id = 'open-film';"), 1);
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM title_genres WHERE title_id = 'open-film' AND genre = 'Comedy';"), 1);
  EXPECT_EQ(count_rows(*t.db, "SELECT COUNT(*) FROM media_sources WHERE title_id = 'open-film' AND kind = 'mp4';"), 1);
  int videos = 0;
  for (const auto& e : fs::directory_iterator(config.media_root / "library/open-film")) {
    if (e.path().extension() == ".mp4") ++videos;
  }
  EXPECT_EQ(videos, 1);

  // Public catalog JSON carries the credits object.
  const auto detail = catalog_title(*t.db, "open-film");
  EXPECT(detail.has_value());
  EXPECT_EQ((*detail)["credits"]["license"]["name"].get<std::string>(), std::string("CC BY 3.0"));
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
