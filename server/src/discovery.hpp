#pragma once

// Catalog discovery: a daily check of a permitted listing for new movies, series and
// episodes. Discovery only proposes candidates for review; it never publishes, never
// changes catalog titles, and never stores stream URLs, tokens or embedded players.
//
// Sources (see README, "Daily catalog check"):
//   * Partner feed: a JSON listing at an HTTPS URL the owner configures (format below).
//   * CSV import: the same columns, uploaded in the Owner Panel; same review workflow.
//   * Collector: a command (DISCOVERY_COLLECTOR_COMMAND) that prints one listing in the
//     feed format. scripts/cinejoy-collect.mjs is the CineJoy collector: CineJoy has no
//     feed, sitemap or API, but its robots.txt permits its public pages, so the collector
//     renders a bounded window of them in a headless browser and keeps metadata only
//     (TMDB IDs from the page URLs, titles, years, season and episode numbers). It never
//     reads CineJoy's access key, stream links or player pages.
//
// Stable IDs: an ID with its own namespace ("tmdb:movie:603") is used as the key as is,
// so one title keeps one key across CSV, feed and collector; plain IDs are scoped to the
// channel. Without an ID, the fallback is title + year + type (episodes: series, season
// and episode number).
//
// Feed format (version 1):
//   { "items": [ { "id": "stable-id", "type": "movie" | "series" | "episode",
//                  "title": "...", "year": 2026, "releaseDate": "2026-11-20",
//                  "url": "https://partner.example/title/123",
//                  "series": { "id": "...", "title": "..." },  // episodes only
//                  "season": 1, "episode": 2, "episodeTitle": "..." } ],
//     "next": "https://partner.example/feed?page=2",               // optional, same origin
//     "coverage": { ... } }                                         // optional, shown to the owner

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include <json.hpp>

#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"
#include "owner_catalog.hpp"

namespace milf {

// One listing entry after validation.
struct DiscoveryEntry {
  std::string kind;        // movie, series, episode
  std::string source_key;  // stable ID ("tmdb:movie:603" as is, plain IDs channel-scoped) or a title/year fallback
  std::string title;       // movie or series name; for episodes the series name
  std::optional<int> year;
  std::string series_key;  // episodes: key of the series entry
  std::string series_title;
  std::optional<int> season;
  std::optional<int> episode;
  std::string episode_title;
  std::string source_url;    // listing page (scheme, host and path only)
  std::string release_date;  // YYYY-MM-DD as listed; separate from first_seen_at
};

struct ParsedListing {
  bool ok = true;
  std::string error_code;     // structure_changed, empty_listing, invalid_csv
  std::string error_message;  // English
  std::vector<DiscoveryEntry> entries;
  int rows = 0;
  int invalid_rows = 0;
  std::vector<std::string> row_errors;  // First few, for the CSV import report.
  std::string next_url;
  std::string coverage;  // JSON object as text, or "" (feed "coverage")
};

// Exposed for unit tests.
std::string normalize_title(const std::string& title);
ParsedListing parse_feed_json(const std::string& body);
ParsedListing parse_discovery_csv(const std::string& body);
// Keeps scheme, host and path; returns "" for stream, media, embed or non-HTTP URLs.
std::string clean_listing_url(const std::string& url);

// Daily schedule in a named time zone. Uses the system time zone database, so DST
// changes are handled: 04:00 Europe/Zagreb is 03:00 UTC in winter and 02:00 UTC in
// summer. A local time that does not exist (spring gap) runs at the end of the gap; a
// repeated local time (autumn overlap) runs once, at its first occurrence.
std::int64_t next_daily_run(std::int64_t now_ms, int hour, int minute, const std::string& time_zone);
std::int64_t previous_daily_run(std::int64_t now_ms, int hour, int minute, const std::string& time_zone);

struct FetchResponse {
  int status = 0;              // HTTP status; 0 for a network error
  std::string body;
  std::string error;           // network error (English, no secrets)
  int retry_after_seconds = 0;
  bool too_large = false;
};
using FeedFetcher = std::function<FetchResponse(const std::string& url, const std::string& token)>;
// HTTPS client (cpp-httplib + OpenSSL): 10 s connect, 20 s read, 8 MiB per page, no redirects.
FetchResponse http_fetch(const std::string& url, const std::string& token);

// Runs a listing collector command (sh -c) and returns its stdout as the body: status 200
// on exit code 0; otherwise status 0 with an English error (stderr tail, exit code, or the
// timeout). The command runs in its own process group, which is killed on timeout.
FetchResponse run_collector(const std::string& command, int timeout_seconds);

// Validates a feed URL for this environment. Returns an English error, or "".
std::string check_feed_url(const std::string& url, bool production);
// The URL without its query string, for display and logs.
std::string redact_url(const std::string& url);

struct RunOutcome {
  int http_status = 200;  // 409 when another run holds the lock
  std::string code;
  std::string message;
  nlohmann::json run;  // The run record (also for failed and skipped runs).
};

class DiscoveryService {
 public:
  explicit DiscoveryService(const Config& config, FeedFetcher fetcher = http_fetch)
      : config_(config), fetcher_(std::move(fetcher)) {}

  // Scheduled, manual ("Run now") and console runs share this function.
  // trigger: schedule, manual, console. actor: role and audit ID, or "scheduler".
  RunOutcome run_feed(Database& db, const std::string& trigger, const std::string& actor_role,
                      const std::string& actor_id);
  // CSV import through the same matching and review workflow (never a baseline).
  RunOutcome import_csv(Database& db, const std::string& body, const std::string& actor_role,
                        const std::string& actor_id);

  // Health for both roles; owner adds settings and the feed URL (without its query).
  nlohmann::json health(Database& db, bool owner, std::int64_t now);
  nlohmann::json health_core(Database& db, bool owner, std::int64_t now);
  OwnerResult update_settings(Database& db, const nlohmann::json& body, const AccessIdentity& actor);

  // status filter: "" (all), attention, new, needs_review, baseline, duplicate, in_catalog,
  // matched, drafted, published, dismissed.
  nlohmann::json list_items(Database& db, const std::string& status, const std::string& search, int limit, bool owner);
  OwnerResult item_detail(Database& db, std::int64_t id);
  OwnerResult update_item(Database& db, std::int64_t id, const nlohmann::json& body, const AccessIdentity& actor);
  OwnerResult match_item(Database& db, std::int64_t id, const nlohmann::json& body, const AccessIdentity& actor);
  OwnerResult create_draft(Database& db, OwnerCatalog& owner, std::int64_t id, const nlohmann::json& body,
                           const AccessIdentity& actor);
  OwnerResult publish_item(Database& db, OwnerCatalog& owner, std::int64_t id, const AccessIdentity& actor);
  OwnerResult flag_item(Database& db, std::int64_t id, const nlohmann::json& body, const AccessIdentity& actor);
  OwnerResult resolve_flag(Database& db, std::int64_t flag_id, const AccessIdentity& actor);

  // Lease length of the run lock; a run that dies keeps it at most this long.
  static constexpr std::int64_t kLockLeaseMs = 15 * 60 * 1000;
  static constexpr int kMaxPages = 20;
  static constexpr int kMaxAttempts = 3;
  static constexpr std::int64_t kMaxRunMs = 5 * 60 * 1000;
  static constexpr size_t kMaxCsvBytes = 2 * 1024 * 1024;

  const Config& config() const { return config_; }
  // True while the daily scheduler thread runs in this process.
  std::atomic<bool> scheduler_active{false};

 private:
  struct Started {
    std::optional<std::int64_t> run_id;
    RunOutcome busy;
  };
  Started start_run(Database& db, const std::string& trigger, const std::string& channel, const std::string& by);
  RunOutcome finish_failed(Database& db, std::int64_t run_id, const std::string& code, const std::string& message,
                           int attempts);
  RunOutcome apply(Database& db, std::int64_t run_id, const std::string& channel, const std::string& feed_url,
                   const std::vector<DiscoveryEntry>& entries, int attempts, const std::string& coverage);

  const Config& config_;
  FeedFetcher fetcher_;
};

// Daily scheduler, run inside the API server process so it writes to the same
// database file (on Render, the persistent disk is mounted only in the web service).
// Wakes at the next slot, runs the same run_feed() as "Run now", and on start-up runs
// once if the most recent slot was missed while the server was down.
class DiscoveryScheduler {
 public:
  DiscoveryScheduler(DiscoveryService& service, const Config& config) : service_(service), config_(config) {}
  ~DiscoveryScheduler() { stop(); }
  void start();
  void stop();
  static constexpr std::int64_t kRetryDelayMs = 60 * 1000;

 private:
  void loop();
  void run_schedule();
  DiscoveryService& service_;
  const Config& config_;
  std::thread thread_;
  std::mutex mutex_;
  std::condition_variable wake_;
  bool stopping_ = false;
};

// Status of the CineJoy integration, shown in the Owner Panel: "connected" when the
// CineJoy collector is the configured source, otherwise "available" (public listing, no
// feed) with what is needed to schedule it.
nlohmann::json cinejoy_status(const Config& config);

nlohmann::json run_to_json(Database& db, std::int64_t run_id);

}  // namespace milf
