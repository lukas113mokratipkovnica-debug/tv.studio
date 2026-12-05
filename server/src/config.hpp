#pragma once

#include <filesystem>
#include <map>
#include <string>
#include <vector>

namespace milf {

struct Config {
  std::filesystem::path repo_root;
  std::string app_name = "MILF Studios";
  std::string app_env = "development";
  std::string app_public_url = "http://127.0.0.1:5173";
  // Render sets RENDER_EXTERNAL_URL (https://<service>.onrender.com). It is used when
  // APP_PUBLIC_URL is empty, and stays an accepted sign-in origin after a custom domain.
  std::string render_external_url;
  std::string bind_address = "127.0.0.1";
  int web_port = 5173;
  int api_port = 8080;
  std::filesystem::path database_path;
  std::filesystem::path media_root;
  std::string log_level = "info";
  int session_ttl_hours = 12;
  int session_idle_minutes = 120;
  bool trust_proxy = false;
  bool cookie_secure = false;
  // Built frontend (dist/) served by the API itself, for single-service hosting such as
  // Render. Empty: not served (nginx or Vite serves it).
  std::filesystem::path web_root;
  // https origins allowed for owner-supplied direct media and artwork URLs. Also added
  // to the Content-Security-Policy.
  std::vector<std::string> media_allowed_origins;

  // Catalog discovery (daily check). The scheduler runs inside `serve`, so it writes to
  // the same database file as the website (see README, "Daily catalog check").
  bool discovery_schedule_enabled = true;
  int discovery_hour = 4;    // Local time of the daily check (DISCOVERY_TIME, HH:MM).
  int discovery_minute = 0;
  std::string discovery_timezone = "Europe/Zagreb";
  // Optional bearer token for the partner feed (kept in the environment, never stored).
  std::string discovery_feed_token;
  // Base delay between feed retries (doubles per attempt). Lowered in tests.
  int discovery_retry_base_ms = 2000;
  // Optional listing collector (DISCOVERY_COLLECTOR_COMMAND): a shell command that prints
  // one listing document (the partner feed format) on stdout, for example the CineJoy
  // collector `node scripts/cinejoy-collect.mjs --format feed`. When set, scheduled and
  // "Run now" checks read it instead of the partner feed URL.
  std::string discovery_collector_command;
  // Longest a collector attempt may run before it is stopped (seconds).
  int discovery_collector_timeout_seconds = 600;

  // Artwork provider: TMDB, looked up by a title's stable ID (tmdb:movie:<id>,
  // tmdb:series:<id>). TMDB_READ_ACCESS_TOKEN is the owner's TMDB API Read Access Token,
  // sent only by the server as a Bearer credential; never stored, logged or sent to the
  // browser. Empty: no provider, and titles without artwork keep the branded placeholder.
  std::string tmdb_read_access_token;
  std::string tmdb_api_base = "https://api.themoviedb.org/3";
  std::string tmdb_image_base = "https://image.tmdb.org/t/p/original";

  bool is_production() const { return app_env == "production"; }
  // Origins allowed to send state-changing admin requests.
  std::vector<std::string> allowed_origins() const;
};

// Locates the repository root: MILF_STUDIOS_ROOT, then the executable's ancestors,
// then the working directory's ancestors (a directory containing server/CMakeLists.txt).
std::filesystem::path find_repo_root();

// Parses KEY=VALUE lines. Supports comments, blank lines, `export`, and quoted values.
std::map<std::string, std::string> parse_env_file(const std::filesystem::path& file);

// Loads <root>/.env (if present); real environment variables take precedence.
// Relative paths are resolved from the repository root.
Config load_config();

std::string origin_of(const std::string& url);

}  // namespace milf
