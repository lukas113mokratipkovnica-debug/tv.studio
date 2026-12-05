#include "http_server.hpp"

#include <csignal>
#include <pthread.h>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string_view>
#include <thread>

#include <json.hpp>

#include "catalog.hpp"
#include "database.hpp"
#include "logger.hpp"
#include "migrations.hpp"
#include "security.hpp"

namespace milf {
namespace {
using nlohmann::json;
using httplib::Request;
using httplib::Response;

constexpr const char* kJson = "application/json; charset=utf-8";

void send_json(Response& res, int status, const json& body) {
  res.status = status;
  res.set_content(body.dump(-1, ' ', false, json::error_handler_t::replace), kJson);
}

void send_error(Response& res, int status, const std::string& code, const std::string& message) {
  send_json(res, status, {{"error", {{"code", code}, {"message", message}}}});
}

bool starts_with(std::string_view s, std::string_view prefix) { return s.substr(0, prefix.size()) == prefix; }
bool ends_with(std::string_view s, std::string_view suffix) {
  return s.size() >= suffix.size() && s.substr(s.size() - suffix.size()) == suffix;
}

std::string trim(std::string s) {
  const auto b = s.find_first_not_of(" \t");
  if (b == std::string::npos) return {};
  return s.substr(b, s.find_last_not_of(" \t") - b + 1);
}

std::string client_address(const Config& config, const Request& req) {
  if (config.trust_proxy) {
    // The reverse proxy overwrites X-Forwarded-For with the connecting address; when a
    // chain is present, the right-most entry is the one our proxy added.
    const auto forwarded = req.get_header_value("X-Forwarded-For");
    if (!forwarded.empty()) {
      const auto comma = forwarded.rfind(',');
      return trim(comma == std::string::npos ? forwarded : forwarded.substr(comma + 1));
    }
  }
  return req.remote_addr;
}

std::string cookie_value(const Request& req, const std::string& name) {
  const auto header = req.get_header_value("Cookie");
  size_t pos = 0;
  while (pos < header.size()) {
    auto end = header.find(';', pos);
    if (end == std::string::npos) end = header.size();
    const auto part = trim(header.substr(pos, end - pos));
    const auto eq = part.find('=');
    if (eq != std::string::npos && part.substr(0, eq) == name) return part.substr(eq + 1);
    pos = end + 1;
  }
  return {};
}

std::string session_cookie(const Config& config, const std::string& value, std::int64_t max_age_seconds) {
  std::string cookie = std::string(AuthService::kCookieName) + "=" + value +
                       "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + std::to_string(max_age_seconds);
  if (config.cookie_secure) cookie += "; Secure";
  return cookie;
}

bool is_json_request(const Request& req) {
  return starts_with(req.get_header_value("Content-Type"), "application/json");
}

// Browsers always send Origin on cross-site POSTs; reject any origin we do not serve.
bool origin_allowed(const Config& config, const Request& req) {
  const auto origin = req.get_header_value("Origin");
  if (origin.empty()) return true;
  const auto allowed = config.allowed_origins();
  return std::find(allowed.begin(), allowed.end(), origin) != allowed.end();
}

std::optional<json> parse_body(const Request& req, Response& res) {
  if (!is_json_request(req)) {
    send_error(res, 415, "unsupported_media_type", "Send the request body as JSON.");
    return std::nullopt;
  }
  auto body = json::parse(req.body, nullptr, false);
  if (body.is_discarded() || !body.is_object()) {
    send_error(res, 400, "invalid_json", "The request body is not a valid JSON object.");
    return std::nullopt;
  }
  return body;
}

std::string string_field(const json& body, const char* key) {
  if (!body.contains(key) || !body[key].is_string()) return {};
  return body[key].get<std::string>();
}

std::string cache_control_for_media(std::string_view path) {
  if (ends_with(path, ".m3u8")) return "public, max-age=60";
  if (ends_with(path, ".ts") || ends_with(path, ".m4s")) return "public, max-age=604800";
  if (ends_with(path, ".vtt")) return "public, max-age=3600";
  return "public, max-age=86400";
}

}  // namespace

void configure_server(httplib::Server& server, AppContext& app) {
  const Config& config = app.config;
  auto db = [&config]() -> Database& { return thread_database(config.database_path); };

  server.set_payload_max_length(64 * 1024);
  server.set_keep_alive_timeout(5);
  server.set_read_timeout(10);

  // Static media with byte ranges, ETag/Last-Modified and conditional requests.
  if (!server.set_mount_point("/media", config.media_root.string())) {
    throw std::runtime_error("MEDIA_ROOT is not a readable folder: " + config.media_root.string());
  }
  server.set_file_extension_and_mimetype_mapping("m3u8", "application/vnd.apple.mpegurl");
  server.set_file_extension_and_mimetype_mapping("ts", "video/mp2t");
  server.set_file_extension_and_mimetype_mapping("m4s", "video/iso.segment");
  server.set_file_extension_and_mimetype_mapping("vtt", "text/vtt; charset=utf-8");

  server.set_post_routing_handler([](const Request& req, Response& res) {
    res.set_header("X-Content-Type-Options", "nosniff");
    res.set_header("Referrer-Policy", "strict-origin-when-cross-origin");
    if (starts_with(req.path, "/media/")) {
      if (res.status == 200 || res.status == 206 || res.status == 304) {
        res.set_header("Cache-Control", cache_control_for_media(req.path));
        if (!res.has_header("Accept-Ranges")) res.set_header("Accept-Ranges", "bytes");
      } else {
        res.set_header("Cache-Control", "no-store");
      }
    } else if (!res.has_header("Cache-Control")) {
      res.set_header("Cache-Control", "no-store");
    }
  });

  server.set_exception_handler([](const Request& req, Response& res, std::exception_ptr ep) {
    std::string what = "unknown error";
    try {
      if (ep) std::rethrow_exception(ep);
    } catch (const std::exception& e) {
      what = e.what();
    } catch (...) {
    }
    log::error("Unhandled error on " + req.method + " " + req.path + ": " + what);
    send_error(res, 500, "internal_error", "Something went wrong on the server. Please try again.");
  });

  server.set_error_handler([](const Request& req, Response& res) {
    if (!res.body.empty()) return;
    if (res.status == 404) {
      send_error(res, 404, "not_found", starts_with(req.path, "/media/") ? "Media file not found." : "Not found.");
    } else if (res.status == 413) {
      send_error(res, 413, "payload_too_large", "The request body is too large.");
    } else if (res.status >= 400) {
      send_error(res, res.status, "request_failed", "The request could not be completed.");
    }
  });

  server.set_logger([](const Request& req, const Response& res) {
    if (log::enabled(log::Level::debug)) {
      log::debug(req.method + " " + req.path + " -> " + std::to_string(res.status));
    }
  });

  // ---- Public API -------------------------------------------------------------
  server.Get("/api/health", [](const Request&, Response& res) {
    send_json(res, 200, {{"status", "ok"}, {"schemaVersion", latest_migration_version()}});
  });

  server.Get("/api/catalog/home", [db](const Request&, Response& res) {
    res.set_header("Cache-Control", "public, max-age=30");
    send_json(res, 200, catalog_home(db()));
  });

  server.Get("/api/catalog/genres", [db](const Request&, Response& res) {
    res.set_header("Cache-Control", "public, max-age=60");
    send_json(res, 200, catalog_genres(db()));
  });

  server.Get("/api/catalog/titles", [db](const Request& req, Response& res) {
    TitleQuery q;
    q.search = trim(req.get_param_value("q"));
    if (q.search.size() > 100) return send_error(res, 400, "invalid_query", "Search text must be 100 characters or fewer.");
    q.kind = req.get_param_value("type");
    if (!q.kind.empty() && q.kind != "movie" && q.kind != "series") {
      return send_error(res, 400, "invalid_query", "type must be \"movie\" or \"series\".");
    }
    q.genre = req.get_param_value("genre");
    if (q.genre.size() > 60) return send_error(res, 400, "invalid_query", "genre is too long.");
    if (req.has_param("sort")) q.sort = req.get_param_value("sort");
    if (q.sort != "name" && q.sort != "newest" && q.sort != "year") {
      return send_error(res, 400, "invalid_query", "sort must be name, newest, or year.");
    }
    try {
      if (req.has_param("limit")) q.limit = std::stoi(req.get_param_value("limit"));
      if (req.has_param("offset")) q.offset = std::stoi(req.get_param_value("offset"));
    } catch (const std::exception&) {
      return send_error(res, 400, "invalid_query", "limit and offset must be whole numbers.");
    }
    if (q.limit < 1 || q.limit > 100 || q.offset < 0 || q.offset > 100000) {
      return send_error(res, 400, "invalid_query", "limit must be 1-100 and offset 0 or more.");
    }
    res.set_header("Cache-Control", "public, max-age=30");
    send_json(res, 200, catalog_list(db(), q));
  });

  server.Get("/api/catalog/titles/:id", [db](const Request& req, Response& res) {
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    auto title = catalog_title(db(), id);
    if (!title) return send_error(res, 404, "not_found", "Title not found.");
    res.set_header("Cache-Control", "public, max-age=30");
    send_json(res, 200, *title);
  });

  server.Get("/api/playback/:titleId", [db](const Request& req, Response& res) {
    const auto id = req.path_params.at("titleId");
    std::optional<std::string> episode;
    if (req.has_param("episode")) episode = req.get_param_value("episode");
    if (!is_valid_slug(id) || (episode && !is_valid_slug(*episode))) {
      return send_error(res, 404, "not_found", "Video not found.");
    }
    auto info = playback_info(db(), id, episode);
    if (!info) return send_error(res, 404, "not_found", "Video not found.");
    send_json(res, 200, *info);
  });

  server.Post("/api/playback/events", [db, &app](const Request& req, Response& res) {
    auto body = parse_body(req, res);
    if (!body) return;
    PlaybackEvent event;
    const auto type = parse_event_type(string_field(*body, "type"));
    if (!type) return send_error(res, 400, "invalid_event", "type must be start, heartbeat, pause, end, or error.");
    event.type = *type;
    event.playback_id = string_field(*body, "playbackId");
    event.viewer_id = string_field(*body, "viewerId");
    event.title_id = string_field(*body, "titleId");
    const auto episode = string_field(*body, "episodeId");
    if (!episode.empty()) event.episode_id = episode;
    event.error_code = string_field(*body, "errorCode").substr(0, 64);
    event.error_message = string_field(*body, "errorMessage").substr(0, 300);
    if (!is_valid_client_id(event.playback_id) || !is_valid_client_id(event.viewer_id)) {
      return send_error(res, 400, "invalid_event", "playbackId and viewerId must be 8-64 URL-safe characters.");
    }
    if (!is_valid_slug(event.title_id) || (event.episode_id && !is_valid_slug(*event.episode_id))) {
      return send_error(res, 400, "invalid_event", "titleId or episodeId is not valid.");
    }
    const auto outcome = app.analytics.record(db(), event, now_ms());
    if (outcome == EventOutcome::unknown_title) return send_error(res, 404, "not_found", "Title not found.");
    const char* label = outcome == EventOutcome::recorded    ? "recorded"
                        : outcome == EventOutcome::duplicate ? "duplicate"
                                                             : "ignored";
    send_json(res, 202, {{"status", label}});
  });

  // ---- Admin API --------------------------------------------------------------
  // Every admin route goes through require_admin(); state changes also need the CSRF
  // token issued with the session and an allowed Origin.
  auto require_admin = [db, &app](const Request& req, Response& res, bool state_change) -> std::optional<AdminIdentity> {
    if (state_change && !origin_allowed(app.config, req)) {
      send_error(res, 403, "forbidden_origin", "This request came from a site that is not allowed.");
      return std::nullopt;
    }
    auto identity = app.auth.authenticate(db(), cookie_value(req, AuthService::kCookieName), now_ms());
    if (!identity) {
      send_error(res, 401, "unauthorized", "Sign in as an administrator to continue.");
      return std::nullopt;
    }
    if (state_change && !constant_time_equals(req.get_header_value("X-CSRF-Token"), identity->csrf_token)) {
      send_error(res, 403, "invalid_csrf_token", "Your session token is missing or out of date. Reload the page.");
      return std::nullopt;
    }
    return identity;
  };

  server.Post("/api/admin/sign-in", [db, &app](const Request& req, Response& res) {
    if (!origin_allowed(app.config, req)) {
      return send_error(res, 403, "forbidden_origin", "This request came from a site that is not allowed.");
    }
    auto body = parse_body(req, res);
    if (!body) return;
    const auto username = trim(string_field(*body, "username"));
    const auto password = string_field(*body, "password");
    if (username.empty() || password.empty() || username.size() > 64 || password.size() > 256) {
      return send_error(res, 400, "invalid_credentials_format", "Enter your username and password.");
    }
    const auto address = client_address(app.config, req);
    auto result = app.auth.sign_in(db(), username, password, address, now_ms());
    if (result.status == SignInStatus::rate_limited) {
      res.set_header("Retry-After", std::to_string(result.retry_after_seconds));
      log::warn("Sign-in rate limit reached for " + address);
      return send_error(res, 429, "too_many_attempts",
                        "Too many sign-in attempts. Try again in " + std::to_string(result.retry_after_seconds) +
                            " seconds.");
    }
    if (result.status != SignInStatus::ok) {
      log::warn("Failed administrator sign-in from " + address);
      return send_error(res, 401, "invalid_credentials", "The username or password is incorrect.");
    }
    log::info("Administrator " + result.identity.username + " signed in from " + address);
    res.set_header("Set-Cookie", session_cookie(app.config, result.session_token, app.auth.session_ttl_ms() / 1000));
    send_json(res, 200, {{"authenticated", true},
                         {"username", result.identity.username},
                         {"csrfToken", result.identity.csrf_token}});
  });

  server.Get("/api/admin/session", [require_admin](const Request& req, Response& res) {
    auto identity = require_admin(req, res, false);
    if (!identity) return;
    send_json(res, 200, {{"authenticated", true}, {"username", identity->username}, {"csrfToken", identity->csrf_token}});
  });

  server.Post("/api/admin/sign-out", [db, &app, require_admin](const Request& req, Response& res) {
    auto identity = require_admin(req, res, true);
    if (!identity) return;
    app.auth.sign_out(db(), identity->token_hash);
    res.set_header("Set-Cookie", session_cookie(app.config, "", 0));
    send_json(res, 200, {{"authenticated", false}});
  });

  server.Get("/api/admin/stats", [db, &app, require_admin](const Request& req, Response& res) {
    if (!require_admin(req, res, false)) return;
    const auto range = req.has_param("range") ? req.get_param_value("range") : std::string("7d");
    if (!is_valid_range(range)) return send_error(res, 400, "invalid_range", "range must be 24h, 7d, or 30d.");
    send_json(res, 200, app.analytics.stats(db(), range, now_ms()));
  });

  server.Get("/api/admin/live", [db, &app, require_admin](const Request& req, Response& res) {
    if (!require_admin(req, res, false)) return;
    const auto now = now_ms();
    send_json(res, 200, {{"watchingNow", app.analytics.watching_now(db(), now)}, {"at", now}});
  });
}

int run_server(const Config& config) {
  // Block termination signals in every thread; a dedicated thread waits for them.
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGINT);
  sigaddset(&signals, SIGTERM);
  pthread_sigmask(SIG_BLOCK, &signals, nullptr);

  std::filesystem::create_directories(config.database_path.parent_path());
  std::filesystem::create_directories(config.media_root);
  {
    Database db(config.database_path);
    run_migrations(db);
  }

  AppContext app(config);
  httplib::Server server;
  configure_server(server, app);

  std::thread signal_thread([&server, signals]() mutable {
    int received = 0;
    sigwait(&signals, &received);
    log::info(std::string("Received ") + (received == SIGINT ? "SIGINT" : "SIGTERM") + "; shutting down.");
    server.stop();
  });

  if (!server.bind_to_port(config.bind_address, config.api_port)) {
    log::error("Could not listen on " + config.bind_address + ":" + std::to_string(config.api_port) +
               ". Is another process already using the port?");
    pthread_kill(signal_thread.native_handle(), SIGTERM);
    signal_thread.join();
    return 1;
  }
  log::info("MILF Studios API listening on http://" + config.bind_address + ":" + std::to_string(config.api_port) +
            " (" + config.app_env + ")");
  log::info("Database: " + config.database_path.string());
  log::info("Media root: " + config.media_root.string());
  // Maintenance: checkpoint the WAL every few seconds so it cannot grow without bound
  // under continuous read traffic (see checkpoint_wal in database.hpp).
  std::mutex maintenance_mutex;
  std::condition_variable maintenance_wake;
  bool stopping = false;
  std::thread maintenance_thread([&]() {
    try {
      Database db(config.database_path);
      std::unique_lock<std::mutex> lock(maintenance_mutex);
      while (!maintenance_wake.wait_for(lock, std::chrono::seconds(5), [&] { return stopping; })) {
        lock.unlock();
        if (!checkpoint_wal(db)) log::warn("WAL checkpoint did not complete; will retry.");
        lock.lock();
      }
      checkpoint_wal(db);
    } catch (const std::exception& error) {
      log::error(std::string("Maintenance thread stopped: ") + error.what());
    }
  });

  server.listen_after_bind();
  {
    std::lock_guard<std::mutex> lock(maintenance_mutex);
    stopping = true;
  }
  maintenance_wake.notify_all();
  maintenance_thread.join();
  signal_thread.join();
  log::info("Server stopped.");
  return 0;
}

}  // namespace milf
