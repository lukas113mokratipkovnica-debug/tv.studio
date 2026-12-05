#include "http_server.hpp"

#include "publication.hpp"

#include <csignal>
#include <pthread.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string_view>
#include <thread>

#include <json.hpp>

#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>

#include "audit.hpp"
#include "catalog.hpp"
#include "database.hpp"
#include "logger.hpp"
#include "migrations.hpp"
#include "operations.hpp"
#include "security.hpp"
#include "web_security.hpp"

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

// Public catalog responses: browsers and proxies may keep a copy but must revalidate it
// on every use (no-cache + ETag), so a title or episode the owner publishes appears on
// the next request, with no rebuild, restart or cache purge. Unchanged data costs a 304.
void send_catalog_json(const Request& req, Response& res, const json& body) {
  const auto text = body.dump(-1, ' ', false, json::error_handler_t::replace);
  std::uint64_t hash = 1469598103934665603ULL;  // FNV-1a
  for (const unsigned char c : text) {
    hash ^= c;
    hash *= 1099511628211ULL;
  }
  char etag[24];
  std::snprintf(etag, sizeof(etag), "\"%016llx\"", static_cast<unsigned long long>(hash));
  res.set_header("Cache-Control", "public, no-cache");
  res.set_header("ETag", etag);
  const auto match = req.get_header_value("If-None-Match");
  if (!match.empty() && match.find(etag) != std::string::npos) {
    res.status = 304;
    return;
  }
  res.status = 200;
  res.set_content(text, kJson);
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

// The private session cookie is scoped to /api: page loads never carry it.
std::string session_cookie(const Config& config, const std::string& value, std::int64_t max_age_seconds) {
  std::string cookie = std::string(AccessService::kCookieName) + "=" + value +
                       "; Path=/api; HttpOnly; SameSite=Strict; Max-Age=" + std::to_string(max_age_seconds);
  if (config.cookie_secure) cookie += "; Secure";
  return cookie;
}

constexpr size_t kMaxJsonBody = 64 * 1024;
constexpr size_t kMaxUploadBody = 11 * 1024 * 1024;

// Upload routes read their body only after the session check (content reader).
bool is_upload_route(const Request& req) {
  static const std::regex pattern(
      R"(^/api/owner/(titles/[a-z0-9-]{1,80}/(captions|artwork/(poster|backdrop))|sync/import)$)");
  return req.method == "POST" && std::regex_match(req.path, pattern);
}

std::string read_text_file(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary);
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

// True when Accept-Encoding allows gzip (a "gzip" or "*" entry without q=0).
bool accepts_gzip(const std::string& header) {
  std::istringstream entries(header);
  std::string entry;
  while (std::getline(entries, entry, ',')) {
    const auto semicolon = entry.find(';');
    auto name = entry.substr(0, semicolon);
    name.erase(0, name.find_first_not_of(" \t"));
    name.erase(name.find_last_not_of(" \t") + 1);
    std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return std::tolower(c); });
    if (name != "gzip" && name != "*") continue;
    if (semicolon == std::string::npos) return true;
    auto params = entry.substr(semicolon + 1);
    params.erase(std::remove_if(params.begin(), params.end(), [](unsigned char c) { return std::isspace(c); }),
                 params.end());
    if (!starts_with(params, "q=")) return true;
    try {
      return std::stod(params.substr(2)) > 0.0;
    } catch (const std::exception&) {
      return false;
    }
  }
  return false;
}

// Serves dist/assets/<file>.gz (written by scripts/compress-assets.mjs at build time) to
// clients that accept gzip, so single-service hosting sends compressed JavaScript and CSS
// without compressing on every request. Anything else falls through to the static mount.
bool serve_precompressed_asset(const std::filesystem::path& web_root, const Request& req, Response& res) {
  static const std::regex pattern(R"(^/assets/[A-Za-z0-9_.-]{1,160}\.(js|css|svg|json)$)");
  if (web_root.empty() || !std::regex_match(req.path, pattern) || req.path.find("..") != std::string::npos) return false;
  if (!accepts_gzip(req.get_header_value("Accept-Encoding"))) return false;
  const auto file = web_root / "assets" / (req.path.substr(std::string_view("/assets/").size()) + ".gz");
  std::error_code ec;
  if (!std::filesystem::is_regular_file(file, ec)) return false;
  std::string type = "application/octet-stream";
  if (ends_with(req.path, ".js")) type = "text/javascript; charset=utf-8";
  else if (ends_with(req.path, ".css")) type = "text/css; charset=utf-8";
  else if (ends_with(req.path, ".svg")) type = "image/svg+xml";
  else if (ends_with(req.path, ".json")) type = "application/json";
  res.status = 200;
  res.set_header("Content-Encoding", "gzip");
  res.set_header("Vary", "Accept-Encoding");
  res.set_content(read_text_file(file), type);
  return true;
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

  // The global limit fits artwork uploads; the pre-routing handler below holds every
  // other request to 64 KiB before its body is read.
  server.set_payload_max_length(kMaxUploadBody);
  server.set_keep_alive_timeout(5);
  server.set_read_timeout(30);

  server.set_pre_routing_handler([&config](const Request& req, Response& res) {
    if (req.method == "GET" || req.method == "HEAD") {
      return serve_precompressed_asset(config.web_root, req, res) ? httplib::Server::HandlerResponse::Handled
                                                                  : httplib::Server::HandlerResponse::Unhandled;
    }
    if (req.method != "POST" && req.method != "PUT" && req.method != "PATCH" && req.method != "DELETE") {
      return httplib::Server::HandlerResponse::Unhandled;
    }
    const bool upload = is_upload_route(req);
    if (req.has_header("Transfer-Encoding") && !req.has_header("Content-Length")) {
      send_error(res, 411, "length_required", "Send a Content-Length header.");
      return httplib::Server::HandlerResponse::Handled;
    }
    const auto length_header = req.get_header_value("Content-Length");
    size_t length = 0;
    try {
      length = length_header.empty() ? 0 : static_cast<size_t>(std::stoull(length_header));
    } catch (const std::exception&) {
      send_error(res, 400, "invalid_length", "Content-Length is not valid.");
      return httplib::Server::HandlerResponse::Handled;
    }
    if (length > (upload ? kMaxUploadBody : kMaxJsonBody)) {
      send_error(res, 413, "payload_too_large", "The request body is too large.");
      return httplib::Server::HandlerResponse::Handled;
    }
    return httplib::Server::HandlerResponse::Unhandled;
  });

  // Static media with byte ranges, ETag/Last-Modified and conditional requests.
  if (!server.set_mount_point("/media", config.media_root.string())) {
    throw std::runtime_error("MEDIA_ROOT is not a readable folder: " + config.media_root.string());
  }
  server.set_file_extension_and_mimetype_mapping("m3u8", "application/vnd.apple.mpegurl");
  server.set_file_extension_and_mimetype_mapping("ts", "video/mp2t");
  server.set_file_extension_and_mimetype_mapping("m4s", "video/iso.segment");
  server.set_file_extension_and_mimetype_mapping("vtt", "text/vtt; charset=utf-8");

  // Built web app (single-service hosting). Mounted after /media so media wins.
  const bool serve_web = !config.web_root.empty() && std::filesystem::is_directory(config.web_root);
  if (serve_web && !server.set_mount_point("/", config.web_root.string())) {
    throw std::runtime_error("WEB_ROOT is not a readable folder: " + config.web_root.string());
  }
  if (!config.web_root.empty() && !serve_web) {
    log::warn("WEB_ROOT " + config.web_root.string() + " does not exist; the web app is not served by the API.");
  }

  const std::string csp = content_security_policy(config.media_allowed_origins);
  server.set_post_routing_handler([csp, &config](const Request& req, Response& res) {
    res.set_header("X-Content-Type-Options", "nosniff");
    res.set_header("Referrer-Policy", "strict-origin-when-cross-origin");
    res.set_header("X-Frame-Options", "DENY");
    res.set_header("Content-Security-Policy", csp);
    res.set_header("Cross-Origin-Opener-Policy", "same-origin");
    res.set_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    if (config.cookie_secure) res.set_header("Strict-Transport-Security", "max-age=31536000");
    if (starts_with(req.path, "/media/")) {
      if (res.status == 200 || res.status == 206 || res.status == 304) {
        res.set_header("Cache-Control", cache_control_for_media(req.path));
        if (!res.has_header("Accept-Ranges")) res.set_header("Accept-Ranges", "bytes");
      } else {
        res.set_header("Cache-Control", "no-store");
      }
    } else if (starts_with(req.path, "/api/private/") || starts_with(req.path, "/api/ops/") ||
               starts_with(req.path, "/api/owner/")) {
      // Private data never enters shared or browser caches.
      res.set_header("Cache-Control", "no-store, private");
      res.set_header("Vary", "Cookie");
      res.set_header("X-Robots-Tag", "noindex, nofollow");
    } else if (starts_with(req.path, "/assets/") && res.status == 200) {
      res.set_header("Cache-Control", "public, max-age=31536000, immutable");
      if (!res.has_header("Vary")) res.set_header("Vary", "Accept-Encoding");
    } else if (!starts_with(req.path, "/api/") && res.status == 200 && !res.has_header("Cache-Control")) {
      // index.html and other top-level files: always revalidate.
      res.set_header("Cache-Control", "no-cache");
    } else if (!res.has_header("Cache-Control")) {
      res.set_header("Cache-Control", "no-store");
    }
    if (starts_with(req.path, "/owner") || starts_with(req.path, "/moderator")) {
      res.set_header("X-Robots-Tag", "noindex, nofollow");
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

  server.set_error_handler([serve_web, &config](const Request& req, Response& res) {
    if (!res.body.empty()) return;
    if (res.status == 404 && serve_web && (req.method == "GET" || req.method == "HEAD") &&
        !starts_with(req.path, "/api/") && !starts_with(req.path, "/media/") && !starts_with(req.path, "/assets/")) {
      // Single-page app: client-side routes (/title/..., /owner) load index.html.
      res.status = 200;
      res.set_content(read_text_file(config.web_root / "index.html"), "text/html; charset=utf-8");
      res.set_header("Cache-Control", "no-cache");
      return;
    }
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

  server.Get("/api/catalog/home", [db](const Request& req, Response& res) {
    send_catalog_json(req, res, catalog_home(db(), now_ms()));
  });

  server.Get("/api/catalog/genres", [db](const Request& req, Response& res) {
    send_catalog_json(req, res, catalog_genres(db()));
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
    send_catalog_json(req, res, catalog_list(db(), q));
  });

  server.Get("/api/catalog/titles/:id", [db](const Request& req, Response& res) {
    // Published titles only (drafts are visible in the Owner Panel).
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    auto title = catalog_title(db(), id);
    if (!title) return send_error(res, 404, "not_found", "Title not found.");
    send_catalog_json(req, res, *title);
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

  // ---- Private access (owner and moderator) ------------------------------------
  // Permission matrix, enforced here for every protected route:
  //   /api/ops/*    owner and moderator (live viewers, operational reports)
  //   /api/owner/*  owner only (analytics, catalog, audit, sessions, system health)
  // A missing, expired, or revoked session is 401; a moderator on an owner route is 403.
  // State changes also need an allowed Origin and the session's CSRF token.
  enum class Need { any_role, owner };
  auto require_role = [db, &app](const Request& req, Response& res, Need need,
                                 bool state_change) -> std::optional<AccessIdentity> {
    if (state_change && !origin_allowed(app.config, req)) {
      send_error(res, 403, "forbidden_origin", "This request came from a site that is not allowed.");
      return std::nullopt;
    }
    auto identity = app.access.authenticate(db(), cookie_value(req, AccessService::kCookieName), now_ms());
    if (!identity) {
      send_error(res, 401, "unauthorized", "Your private session has ended. Open Private Access again.");
      return std::nullopt;
    }
    if (need == Need::owner && identity->role != Role::owner) {
      send_error(res, 403, "forbidden", "This action is available in the Owner Panel only.");
      return std::nullopt;
    }
    if (state_change && !constant_time_equals(req.get_header_value("X-CSRF-Token"), identity->csrf_token)) {
      send_error(res, 403, "invalid_csrf_token", "Your session token is missing or out of date. Reload the page.");
      return std::nullopt;
    }
    return identity;
  };
  auto send_owner = [](Response& res, const OwnerResult& r) {
    if (r.status >= 400) return send_error(res, r.status, r.code, r.message);
    send_json(res, r.status, r.body);
  };
  auto session_json = [](const AccessIdentity& id) {
    return json{{"authenticated", true},
                {"role", role_name(id.role)},
                {"auditId", id.audit_id},
                {"csrfToken", id.csrf_token},
                {"expiresAt", id.expires_at},
                {"home", id.role == Role::owner ? "/owner" : "/moderator"}};
  };

  server.Post("/api/private/sign-in", [db, &app, session_json](const Request& req, Response& res) {
    if (!origin_allowed(app.config, req)) {
      return send_error(res, 403, "forbidden_origin", "This request came from a site that is not allowed.");
    }
    auto body = parse_body(req, res);
    if (!body) return;
    const auto password = string_field(*body, "password");
    const auto next = string_field(*body, "next");
    const auto address = client_address(app.config, req);
    const std::string generic = "That password did not open Private Access.";
    if (password.empty() || password.size() > 256) {
      return send_error(res, 401, "invalid_credentials", generic);
    }
    auto result = app.access.sign_in(db(), password, address, cookie_value(req, AccessService::kCookieName), now_ms());
    if (result.status == SignInStatus::rate_limited) {
      res.set_header("Retry-After", std::to_string(result.retry_after_seconds));
      log::warn("Private access rate limit reached for " + address);
      return send_error(res, 429, "too_many_attempts",
                        "Too many attempts. Try again in " + std::to_string(result.retry_after_seconds) + " seconds.");
    }
    if (result.status != SignInStatus::ok) {
      log::warn("Failed private access attempt from " + address);
      return send_error(res, 401, "invalid_credentials", generic);
    }
    log::info(std::string("Private access: ") + role_name(result.identity.role) + " session " +
              result.identity.audit_id + " started from " + address);
    res.set_header("Set-Cookie", session_cookie(app.config, result.session_token, app.access.session_ttl_ms() / 1000));
    json out = session_json(result.identity);
    // Only same-origin panel paths for the signed-in role are honored.
    const std::string prefix = result.identity.role == Role::owner ? "/owner" : "/moderator";
    if (is_safe_redirect_path(next) && next.rfind(prefix, 0) == 0) out["home"] = next;
    send_json(res, 200, out);
  });

  server.Get("/api/private/session", [require_role, session_json](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, false);
    if (!identity) return;
    send_json(res, 200, session_json(*identity));
  });

  server.Post("/api/private/sign-out", [db, &app, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, true);
    if (!identity) return;
    app.access.sign_out(db(), identity->token_hash);
    record_audit(db(), now_ms(), role_name(identity->role), identity->audit_id, "session.signed_out", "", "");
    res.set_header("Set-Cookie", session_cookie(app.config, "", 0));
    res.set_header("Clear-Site-Data", "\"cache\"");
    send_json(res, 200, {{"authenticated", false}});
  });

  // ---- Operations: owner and moderator --------------------------------------------
  server.Get("/api/ops/live", [db, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::any_role, false)) return;
    send_json(res, 200, live_overview(db(), now_ms()));
  });

  server.Get("/api/ops/incidents", [db, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, false);
    if (!identity) return;
    const auto status = req.has_param("status") ? req.get_param_value("status") : std::string("active");
    if (status != "active" && status != "open" && status != "acknowledged" && status != "resolved" && status != "all") {
      return send_error(res, 400, "invalid_status", "status must be active, open, acknowledged, resolved, or all.");
    }
    send_json(res, 200, list_incidents(db(), identity->role, status, 200));
  });

  server.Post("/api/ops/incidents/:id", [db, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, true);
    if (!identity) return;
    std::int64_t id = 0;
    try {
      id = std::stoll(req.path_params.at("id"));
    } catch (const std::exception&) {
      return send_error(res, 404, "not_found", "Report not found.");
    }
    auto body = parse_body(req, res);
    if (!body) return;
    const auto action = parse_incident_action(string_field(*body, "action"));
    if (!action) return send_error(res, 400, "invalid_action", "action must be acknowledge, resolve, reopen, or note.");
    const auto note = trim(string_field(*body, "note"));
    if (note.size() > 500) return send_error(res, 400, "invalid_note", "Notes must be 500 characters or fewer.");
    for (const unsigned char c : note) {
      if ((c < 0x20 && c != '\n') || c == 0x7f) return send_error(res, 400, "invalid_note", "Notes must be plain text.");
    }
    const auto result = update_incident(db(), id, *action, note, *identity, now_ms());
    if (!result.found) return send_error(res, 404, "not_found", "Report not found.");
    if (!result.error.empty()) return send_error(res, 409, "invalid_transition", result.error);
    send_json(res, 200, result.incident);
  });

  // ---- Owner only -------------------------------------------------------------------
  server.Get("/api/owner/overview", [db, &app, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    send_json(res, 200, owner_overview(db(), app.config, app.started_at, now_ms()));
  });

  server.Get("/api/owner/stats", [db, &app, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto range = req.has_param("range") ? req.get_param_value("range") : std::string("7d");
    if (!is_valid_range(range)) return send_error(res, 400, "invalid_range", "range must be 24h, 7d, or 30d.");
    send_json(res, 200, app.analytics.stats(db(), range, now_ms()));
  });

  server.Get("/api/owner/audit", [db, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto role = req.get_param_value("role");
    if (!role.empty() && role != "owner" && role != "moderator" && role != "console") {
      return send_error(res, 400, "invalid_role", "role must be owner, moderator, or console.");
    }
    send_json(res, 200, {{"items", list_audit(db(), role, 200)}});
  });

  server.Post("/api/owner/sessions/revoke-moderators", [db, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto now = now_ms();
    const auto ended = revoke_role_sessions(db(), Role::moderator, now);
    record_audit(db(), now, "owner", identity->audit_id, "sessions.revoked", "moderator",
                 std::to_string(ended) + " session(s) ended");
    send_json(res, 200, {{"ended", ended}});
  });

  server.Get("/api/owner/titles", [db, &app, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    send_json(res, 200, app.owner.list_titles(db()));
  });

  server.Post("/api/owner/titles", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.create_title(db(), *body, *identity));
  });

  server.Get("/api/owner/titles/:id", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    send_owner(res, app.owner.title_detail(db(), id));
  });

  server.Patch("/api/owner/titles/:id", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.update_title(db(), id, *body, *identity));
  });

  server.Get("/api/owner/titles/:id/delete-preview", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    send_owner(res, app.owner.delete_preview(db(), id));
  });

  server.Delete("/api/owner/titles/:id", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.delete_title(db(), id, string_field(*body, "confirmName"), *identity));
  });

  server.Post("/api/owner/titles/:id/episodes", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Title not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.create_episode(db(), id, *body, *identity));
  });

  server.Patch("/api/owner/episodes/:id", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Episode not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.update_episode(db(), id, *body, *identity));
  });

  server.Delete("/api/owner/episodes/:id", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = req.path_params.at("id");
    if (!is_valid_slug(id)) return send_error(res, 404, "not_found", "Episode not found.");
    send_owner(res, app.owner.delete_episode(db(), id, *identity));
  });

  server.Post("/api/owner/sources", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.add_source(db(), *body, *identity));
  });

  auto numeric_id = [](const Request& req) -> std::optional<std::int64_t> {
    try {
      const auto& raw = req.path_params.at("id");
      size_t used = 0;
      const auto v = std::stoll(raw, &used);
      if (used != raw.size() || v <= 0) return std::nullopt;
      return v;
    } catch (const std::exception&) {
      return std::nullopt;
    }
  };

  server.Patch("/api/owner/sources/:id", [db, &app, require_role, send_owner, numeric_id](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = numeric_id(req);
    if (!id) return send_error(res, 404, "not_found", "Source not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.update_source(db(), *id, *body, *identity));
  });

  server.Delete("/api/owner/sources/:id", [db, &app, require_role, send_owner, numeric_id](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = numeric_id(req);
    if (!id) return send_error(res, 404, "not_found", "Source not found.");
    send_owner(res, app.owner.delete_source(db(), *id, *identity));
  });

  server.Delete("/api/owner/captions/:id", [db, &app, require_role, send_owner, numeric_id](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = numeric_id(req);
    if (!id) return send_error(res, 404, "not_found", "Caption track not found.");
    send_owner(res, app.owner.delete_caption(db(), *id, *identity));
  });

  // Uploads: authenticate first, then read at most the allowed bytes.
  auto read_limited = [](const httplib::ContentReader& reader, size_t limit, std::string& body) {
    bool too_large = false;
    reader([&](const char* data, size_t length) {
      if (body.size() + length > limit) {
        too_large = true;
        return false;
      }
      body.append(data, length);
      return true;
    });
    return !too_large;
  };

  server.Post("/api/owner/titles/:id/captions",
              [db, &app, require_role, send_owner, read_limited](const Request& req, Response& res,
                                                                const httplib::ContentReader& reader) {
                auto identity = require_role(req, res, Need::owner, true);
                if (!identity) return;
                std::string body;
                if (!read_limited(reader, OwnerCatalog::kMaxCaptionBytes, body)) {
                  return send_error(res, 413, "invalid_size", "Caption files must be 2 MiB or smaller.");
                }
                std::optional<std::string> episode;
                if (req.has_param("episode") && !req.get_param_value("episode").empty()) {
                  episode = req.get_param_value("episode");
                }
                send_owner(res, app.owner.upload_caption(db(), req.path_params.at("id"), episode,
                                                         req.get_param_value("language"), trim(req.get_param_value("label")),
                                                         req.get_param_value("default") == "1", body, *identity));
              });

  server.Post("/api/owner/titles/:id/artwork/:kind",
              [db, &app, require_role, send_owner, read_limited](const Request& req, Response& res,
                                                                const httplib::ContentReader& reader) {
                auto identity = require_role(req, res, Need::owner, true);
                if (!identity) return;
                std::string body;
                if (!read_limited(reader, OwnerCatalog::kMaxArtworkBytes, body)) {
                  return send_error(res, 413, "invalid_size", "Artwork must be 10 MiB or smaller.");
                }
                send_owner(res, app.owner.upload_artwork(db(), req.path_params.at("id"), req.path_params.at("kind"),
                                                         body, *identity));
              });

  server.Put("/api/owner/titles/:id/artwork/:kind", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.set_artwork(db(), req.path_params.at("id"), req.path_params.at("kind"), *body, *identity));
  });

  // ---- Matches and artwork (owner) ------------------------------------------------------
  // The TMDB token stays on the server: these routes return outcomes only.
  server.Put("/api/owner/titles/:id/links", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.owner.set_links(db(), req.path_params.at("id"), *body, *identity));
  });
  server.Put("/api/owner/titles/:id/artwork-lock", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    if (!body->contains("locked") || !(*body)["locked"].is_boolean() || !body->contains("kind") || !(*body)["kind"].is_string()) {
      return send_error(res, 400, "invalid_body", "Send kind and locked (true or false).");
    }
    const auto episode = body->value("episodeId", std::string());
    send_owner(res, app.owner.set_artwork_lock(db(), req.path_params.at("id"), (*body)["kind"].get<std::string>(), episode,
                                               (*body)["locked"].get<bool>(), *identity));
  });
  server.Post("/api/owner/titles/:id/artwork-refresh", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto& id = req.path_params.at("id");
    auto detail = app.owner.title_detail(db(), id);
    if (detail.status >= 400) return send_owner(res, detail);
    bool force = false;
    if (!req.body.empty()) {
      auto body = parse_body(req, res);
      if (!body) return;
      force = body->value("force", false);
    }
    ArtworkOptions options;
    options.title_id = id;
    options.force = force;
    const auto report = app.artwork.refresh(db(), options);
    record_audit(db(), now_ms(), role_name(identity->role), identity->audit_id, "artwork.refreshed", id,
                 std::to_string(report.imported) + " imported" + (force ? " (replace owner artwork that is not locked)" : ""));
    json out = report.to_json();
    out["title"] = app.owner.title_detail(db(), id).body;
    send_json(res, report.error.empty() ? 200 : 502, out);
  });
  server.Get("/api/owner/titles/:id/artwork-suggestions", [db, &app, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, false);
    if (!identity) return;
    auto q = db().prepare("SELECT kind, name, year FROM titles WHERE id = ?1;");
    q.bind(1, req.path_params.at("id"));
    if (!q.step()) return send_error(res, 404, "not_found", "Title not found.");
    std::optional<int> year;
    if (!q.is_null(2)) year = static_cast<int>(q.int64(2));
    send_json(res, 200, {{"provider", app.artwork.provider_enabled() ? "tmdb" : "none"},
                         {"suggestions", app.artwork.suggestions(q.text(0), q.text(1), year, 5)}});
  });
  server.Post("/api/owner/artwork/check", [&app, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    send_json(res, 200, app.artwork.check_provider());
  });

  // ---- Catalog Sync (daily catalog check) --------------------------------------------
  // Moderators: read-only health and candidate list (reduced fields) plus "flag a
  // mismatch". Settings, runs, imports, review, drafts, publication: owner only.
  auto item_id = [](const Request& req, const char* key) -> std::optional<std::int64_t> {
    const auto& raw = req.path_params.at(key);
    if (raw.empty() || raw.size() > 12 || raw.find_first_not_of("0123456789") != std::string::npos) return std::nullopt;
    return std::stoll(raw);
  };
  auto send_run = [](Response& res, const RunOutcome& out) {
    if (out.http_status >= 400) {
      json body{{"error", {{"code", out.code}, {"message", out.message}}}, {"run", out.run}};
      return send_json(res, out.http_status, body);
    }
    send_json(res, 200, {{"run", out.run}});
  };
  server.Get("/api/ops/sync", [db, &app, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, false);
    if (!identity) return;
    send_json(res, 200, app.discovery.health(db(), identity->role == Role::owner, now_ms()));
  });
  server.Get("/api/ops/sync/items", [db, &app, require_role](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, false);
    if (!identity) return;
    int limit = 100;
    if (req.has_param("limit")) limit = std::atoi(req.get_param_value("limit").c_str());
    send_json(res, 200,
              app.discovery.list_items(db(), req.get_param_value("status"), req.get_param_value("q").substr(0, 120),
                                       limit, identity->role == Role::owner));
  });
  server.Post("/api/ops/sync/items/:id/flag", [db, &app, require_role, send_owner, item_id](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::any_role, true);
    if (!identity) return;
    const auto id = item_id(req, "id");
    if (!id) return send_error(res, 404, "not_found", "Candidate not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.discovery.flag_item(db(), *id, *body, *identity));
  });
  server.Patch("/api/owner/sync/settings", [db, &app, require_role, send_owner](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.discovery.update_settings(db(), *body, *identity));
  });
  server.Post("/api/owner/sync/run", [db, &app, require_role, send_run](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    record_audit(db(), now_ms(), role_name(identity->role), identity->audit_id, "discovery.run_requested", "catalog-sync", "");
    send_run(res, app.discovery.run_feed(db(), "manual", role_name(identity->role), identity->audit_id));
  });
  server.Post("/api/owner/sync/import", [db, &app, require_role, send_run](const Request& req, Response& res,
                                                                         const httplib::ContentReader& reader) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    std::string body;
    bool too_large = false;
    reader([&](const char* data, size_t length) {
      if (body.size() + length > DiscoveryService::kMaxCsvBytes) {
        too_large = true;
        return false;
      }
      body.append(data, length);
      return true;
    });
    if (too_large) return send_error(res, 413, "invalid_size", "CSV files must be 2 MiB or smaller.");
    record_audit(db(), now_ms(), role_name(identity->role), identity->audit_id, "discovery.csv_imported", "catalog-sync",
                 std::to_string(body.size()) + " bytes");
    send_run(res, app.discovery.import_csv(db(), body, role_name(identity->role), identity->audit_id));
  });
  server.Get("/api/owner/sync/items/:id", [db, &app, require_role, send_owner, item_id](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto id = item_id(req, "id");
    if (!id) return send_error(res, 404, "not_found", "Candidate not found.");
    send_owner(res, app.discovery.item_detail(db(), *id));
  });
  server.Patch("/api/owner/sync/items/:id", [db, &app, require_role, send_owner, item_id](const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = item_id(req, "id");
    if (!id) return send_error(res, 404, "not_found", "Candidate not found.");
    auto body = parse_body(req, res);
    if (!body) return;
    send_owner(res, app.discovery.update_item(db(), *id, *body, *identity));
  });
  server.Post("/api/owner/sync/items/:id/:action", [db, &app, require_role, send_owner, item_id](const Request& req,
                                                                                                Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = item_id(req, "id");
    if (!id) return send_error(res, 404, "not_found", "Candidate not found.");
    const auto& action = req.path_params.at("action");
    if (action == "publish") return send_owner(res, app.discovery.publish_item(db(), app.owner, *id, *identity));
    auto body = parse_body(req, res);
    if (!body) return;
    if (action == "match") return send_owner(res, app.discovery.match_item(db(), *id, *body, *identity));
    if (action == "draft") return send_owner(res, app.discovery.create_draft(db(), app.owner, *id, *body, *identity));
    send_error(res, 404, "not_found", "Not found.");
  });
  server.Post("/api/owner/sync/flags/:id/resolve", [db, &app, require_role, send_owner, item_id](const Request& req,
                                                                                               Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    const auto id = item_id(req, "id");
    if (!id) return send_error(res, 404, "not_found", "Flag not found.");
    send_owner(res, app.discovery.resolve_flag(db(), *id, *identity));
  });

  // ---- Publication checks (owner) --------------------------------------------------
  auto publication_target = [db](const json& body, Response& res, std::string& title_id,
                                 std::optional<std::string>& episode_id) {
    title_id = string_field(body, "titleId");
    const auto episode = string_field(body, "episodeId");
    if (!is_valid_slug(title_id) || (!episode.empty() && !is_valid_slug(episode))) {
      send_error(res, 400, "invalid_target", "titleId (and optional episodeId) must be valid IDs.");
      return false;
    }
    if (!episode.empty()) episode_id = episode;
    auto q = episode_id ? db().prepare("SELECT 1 FROM episodes WHERE id = ?2 AND title_id = ?1;")
                        : db().prepare("SELECT 1 FROM titles WHERE id = ?1;");
    q.bind(1, title_id);
    if (episode_id) q.bind(2, *episode_id);
    if (!q.step()) {
      send_error(res, 404, "not_found", "Title or episode not found.");
      return false;
    }
    return true;
  };
  auto readiness_json = [db](const std::string& title_id, const std::optional<std::string>& episode_id) {
    json out{{"readiness", publication_readiness(db(), title_id, episode_id).to_json()}};
    if (episode_id) out["seriesReadiness"] = publication_readiness(db(), title_id, std::nullopt).to_json();
    return out;
  };
  server.Post("/api/owner/publication/rights", [db, require_role, publication_target, readiness_json](const Request& req,
                                                                                                    Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    std::string title_id;
    std::optional<std::string> episode_id;
    if (!publication_target(*body, res, title_id, episode_id)) return;
    const bool confirmed = body->contains("confirmed") && (*body)["confirmed"].is_boolean() && (*body)["confirmed"].get<bool>();
    const auto note = trim(string_field(*body, "note"));
    if (confirmed && (note.size() < 3 || note.size() > 300)) {
      return send_error(res, 400, "invalid_note",
                        "Describe the permission in 3-300 characters (for example, the licence or agreement reference).");
    }
    const bool include_series = body->contains("includeSeries") && (*body)["includeSeries"].is_boolean() &&
                                (*body)["includeSeries"].get<bool>();
    const auto now = now_ms();
    Transaction tx(db());
    record_rights(db(), title_id, episode_id, confirmed, note, identity->audit_id, now);
    if (episode_id && include_series) record_rights(db(), title_id, std::nullopt, confirmed, note, identity->audit_id, now);
    record_audit(db(), now, role_name(identity->role), identity->audit_id,
                 confirmed ? "publication.rights_confirmed" : "publication.rights_withdrawn",
                 title_id + (episode_id ? "/" + *episode_id : ""), note.substr(0, 120));
    tx.commit();
    send_json(res, 200, readiness_json(title_id, episode_id));
  });
  server.Post("/api/owner/publication/playback-check", [db, require_role, publication_target, readiness_json](
                                                           const Request& req, Response& res) {
    auto identity = require_role(req, res, Need::owner, true);
    if (!identity) return;
    auto body = parse_body(req, res);
    if (!body) return;
    std::string title_id;
    std::optional<std::string> episode_id;
    if (!publication_target(*body, res, title_id, episode_id)) return;
    if (!body->contains("sourceId") || !(*body)["sourceId"].is_number_integer()) {
      return send_error(res, 400, "invalid_source", "sourceId is required.");
    }
    const auto now = now_ms();
    Transaction tx(db());
    if (!record_playback_check(db(), title_id, episode_id, (*body)["sourceId"].get<std::int64_t>(), now)) {
      return send_error(res, 400, "invalid_source", "That source does not belong to this title or episode.");
    }
    record_audit(db(), now, role_name(identity->role), identity->audit_id, "publication.playback_checked",
                 title_id + (episode_id ? "/" + *episode_id : ""), "source " + std::to_string((*body)["sourceId"].get<std::int64_t>()));
    tx.commit();
    send_json(res, 200, readiness_json(title_id, episode_id));
  });
  // Owner preview: playback for drafts too, so a candidate can be checked before publishing.
  server.Get("/api/owner/preview/:titleId", [db, require_role](const Request& req, Response& res) {
    if (!require_role(req, res, Need::owner, false)) return;
    const auto id = req.path_params.at("titleId");
    std::optional<std::string> episode;
    if (req.has_param("episode") && !req.get_param_value("episode").empty()) episode = req.get_param_value("episode");
    if (!is_valid_slug(id) || (episode && !is_valid_slug(*episode))) return send_error(res, 404, "not_found", "Video not found.");
    auto info = playback_info(db(), id, episode, true);
    if (!info) return send_error(res, 404, "not_found", "Video not found.");
    res.set_header("Cache-Control", "no-store");
    send_json(res, 200, *info);
  });

  // Any other /api path: JSON 404 (never the web app).
  server.Get(R"(/api/.*)", [](const Request&, Response& res) { send_error(res, 404, "not_found", "Not found."); });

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
    run_migrations(db, migration_backup_path(config.database_path, latest_migration_version()));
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

  // Daily catalog check, in this process so it shares the database file.
  DiscoveryScheduler scheduler(app.discovery, config);
  scheduler.start();

  server.listen_after_bind();
  scheduler.stop();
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
