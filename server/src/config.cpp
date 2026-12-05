#include "config.hpp"

#include "web_security.hpp"

#include <chrono>
#include <cstdlib>
#include <fstream>
#include <optional>
#include <stdexcept>
#include <system_error>
#include <unistd.h>

namespace fs = std::filesystem;

namespace milf {
namespace {

std::string trim(const std::string& s) {
  const auto b = s.find_first_not_of(" \t\r\n");
  if (b == std::string::npos) return {};
  const auto e = s.find_last_not_of(" \t\r\n");
  return s.substr(b, e - b + 1);
}

bool is_root(const fs::path& dir) {
  std::error_code ec;
  return fs::exists(dir / "server" / "CMakeLists.txt", ec);
}

std::optional<fs::path> search_up(fs::path dir) {
  std::error_code ec;
  dir = fs::weakly_canonical(dir, ec);
  while (!dir.empty()) {
    if (is_root(dir)) return dir;
    const auto parent = dir.parent_path();
    if (parent == dir) break;
    dir = parent;
  }
  return std::nullopt;
}

int to_int(const std::string& key, const std::string& value) {
  try {
    size_t used = 0;
    const int v = std::stoi(value, &used);
    if (used != value.size()) throw std::invalid_argument("trailing characters");
    return v;
  } catch (const std::exception&) {
    throw std::runtime_error("Setting " + key + " must be a whole number, got \"" + value + "\".");
  }
}

bool to_bool(const std::string& value) {
  return value == "1" || value == "true" || value == "TRUE" || value == "yes" || value == "on";
}

}  // namespace

fs::path find_repo_root() {
  if (const char* env = std::getenv("MILF_STUDIOS_ROOT"); env && *env) {
    if (is_root(env)) return fs::weakly_canonical(env);
    throw std::runtime_error(std::string("MILF_STUDIOS_ROOT does not point to the repository: ") + env);
  }
  char buf[4096];
  const auto n = ::readlink("/proc/self/exe", buf, sizeof(buf) - 1);
  if (n > 0) {
    buf[n] = '\0';
    if (auto found = search_up(fs::path(buf).parent_path())) return *found;
  }
  if (auto found = search_up(fs::current_path())) return *found;
  throw std::runtime_error(
      "Could not find the repository root. Run the command from inside the repository "
      "or set MILF_STUDIOS_ROOT.");
}

std::map<std::string, std::string> parse_env_file(const fs::path& file) {
  std::map<std::string, std::string> values;
  std::ifstream in(file);
  if (!in) return values;
  std::string line;
  while (std::getline(in, line)) {
    line = trim(line);
    if (line.empty() || line[0] == '#') continue;
    if (line.rfind("export ", 0) == 0) line = trim(line.substr(7));
    const auto eq = line.find('=');
    if (eq == std::string::npos) continue;
    auto key = trim(line.substr(0, eq));
    auto value = trim(line.substr(eq + 1));
    if (value.size() >= 2 && (value.front() == '"' || value.front() == '\'') && value.back() == value.front()) {
      value = value.substr(1, value.size() - 2);
    } else if (const auto hash = value.find(" #"); hash != std::string::npos) {
      value = trim(value.substr(0, hash));
    }
    if (!key.empty()) values[key] = value;
  }
  return values;
}

std::string origin_of(const std::string& url) {
  const auto scheme = url.find("://");
  if (scheme == std::string::npos) return url;
  const auto slash = url.find('/', scheme + 3);
  return slash == std::string::npos ? url : url.substr(0, slash);
}

std::vector<std::string> Config::allowed_origins() const {
  std::vector<std::string> origins{origin_of(app_public_url)};
  if (!render_external_url.empty() && origin_of(render_external_url) != origins.front()) {
    origins.push_back(origin_of(render_external_url));
  }
  if (!is_production()) {
    for (const auto* host : {"127.0.0.1", "localhost"}) {
      for (const int port : {web_port, 4173}) {
        origins.push_back(std::string("http://") + host + ":" + std::to_string(port));
      }
    }
  }
  return origins;
}

Config load_config() {
  Config c;
  c.repo_root = find_repo_root();
  auto file_values = parse_env_file(c.repo_root / ".env");
  auto get = [&](const std::string& key, const std::string& fallback) {
    if (const char* env = std::getenv(key.c_str()); env != nullptr) return std::string(env);
    if (auto it = file_values.find(key); it != file_values.end()) return it->second;
    return fallback;
  };
  auto resolve = [&](const std::string& p) {
    fs::path path(p);
    return path.is_absolute() ? path.lexically_normal() : (c.repo_root / path).lexically_normal();
  };

  c.app_name = get("APP_NAME", c.app_name);
  c.app_env = get("APP_ENV", c.app_env);
  c.render_external_url = get("RENDER_EXTERNAL_URL", "");
  while (!c.render_external_url.empty() && c.render_external_url.back() == '/') c.render_external_url.pop_back();
  {
    const auto url = get("APP_PUBLIC_URL", "");
    if (!url.empty()) {
      c.app_public_url = url;
    } else if (!c.render_external_url.empty()) {
      c.app_public_url = c.render_external_url;
    }
  }
  c.bind_address = get("BIND_ADDRESS", c.bind_address);
  c.web_port = to_int("WEB_PORT", get("WEB_PORT", "5173"));
  // Hosting platforms such as Render provide the port in PORT.
  c.api_port = to_int("API_PORT", get("API_PORT", get("PORT", "8080")));
  c.database_path = resolve(get("DATABASE_PATH", "./var/data/milf-studios.sqlite3"));
  c.media_root = resolve(get("MEDIA_ROOT", "./var/media"));
  c.log_level = get("LOG_LEVEL", c.log_level);
  c.session_ttl_hours = to_int("SESSION_TTL_HOURS", get("SESSION_TTL_HOURS", "12"));
  c.session_idle_minutes = to_int("SESSION_IDLE_MINUTES", get("SESSION_IDLE_MINUTES", "120"));
  c.trust_proxy = to_bool(get("TRUST_PROXY", "false"));
  if (const auto web_root = get("WEB_ROOT", ""); !web_root.empty()) c.web_root = resolve(web_root);
  c.media_allowed_origins = parse_origin_allowlist(get("MEDIA_ALLOWED_ORIGINS", ""));
  c.discovery_schedule_enabled = to_bool(get("DISCOVERY_SCHEDULE_ENABLED", "true"));
  {
    const auto time = get("DISCOVERY_TIME", "04:00");
    const auto colon = time.find(':');
    if (colon == std::string::npos) throw std::runtime_error("DISCOVERY_TIME must look like 04:00 (24-hour HH:MM).");
    c.discovery_hour = to_int("DISCOVERY_TIME", time.substr(0, colon));
    c.discovery_minute = to_int("DISCOVERY_TIME", time.substr(colon + 1));
    if (c.discovery_hour < 0 || c.discovery_hour > 23 || c.discovery_minute < 0 || c.discovery_minute > 59) {
      throw std::runtime_error("DISCOVERY_TIME must be between 00:00 and 23:59.");
    }
  }
  c.discovery_timezone = get("DISCOVERY_TIMEZONE", "Europe/Zagreb");
  try {
    (void)std::chrono::locate_zone(c.discovery_timezone);
  } catch (const std::exception&) {
    throw std::runtime_error("DISCOVERY_TIMEZONE \"" + c.discovery_timezone +
                             "\" is not a known time zone (install tzdata, or use a name such as Europe/Zagreb).");
  }
  c.discovery_feed_token = get("DISCOVERY_FEED_TOKEN", "");
  c.discovery_retry_base_ms = to_int("DISCOVERY_RETRY_BASE_MS", get("DISCOVERY_RETRY_BASE_MS", "2000"));
  if (c.discovery_retry_base_ms < 0 || c.discovery_retry_base_ms > 60000) {
    throw std::runtime_error("DISCOVERY_RETRY_BASE_MS must be 0-60000.");
  }
  c.discovery_collector_command = get("DISCOVERY_COLLECTOR_COMMAND", "");
  c.discovery_collector_timeout_seconds =
      to_int("DISCOVERY_COLLECTOR_TIMEOUT_SECONDS", get("DISCOVERY_COLLECTOR_TIMEOUT_SECONDS", "600"));
  if (c.discovery_collector_timeout_seconds < 1 || c.discovery_collector_timeout_seconds > 840) {
    throw std::runtime_error("DISCOVERY_COLLECTOR_TIMEOUT_SECONDS must be 1-840 (the run lock lasts 15 minutes).");
  }

  c.tmdb_read_access_token = get("TMDB_READ_ACCESS_TOKEN", "");
  c.tmdb_api_base = get("TMDB_API_BASE", c.tmdb_api_base);
  c.tmdb_image_base = get("TMDB_IMAGE_BASE", c.tmdb_image_base);
  while (!c.tmdb_api_base.empty() && c.tmdb_api_base.back() == '/') c.tmdb_api_base.pop_back();
  while (!c.tmdb_image_base.empty() && c.tmdb_image_base.back() == '/') c.tmdb_image_base.pop_back();

  const auto secure = get("COOKIE_SECURE", "auto");
  c.cookie_secure = secure == "auto" ? c.is_production() : to_bool(secure);

  if (c.session_ttl_hours < 1 || c.session_ttl_hours > 720) {
    throw std::runtime_error("SESSION_TTL_HOURS must be between 1 and 720.");
  }
  if (c.session_idle_minutes < 5) throw std::runtime_error("SESSION_IDLE_MINUTES must be at least 5.");
  if (c.api_port < 1 || c.api_port > 65535) throw std::runtime_error("API_PORT must be between 1 and 65535.");
  return c;
}

}  // namespace milf
