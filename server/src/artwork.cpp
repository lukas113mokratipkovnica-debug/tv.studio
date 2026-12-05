#include "artwork.hpp"

#include <openssl/evp.h>

#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>

#include <httplib.h>

#include "catalog.hpp"
#include "discovery.hpp"
#include "importer.hpp"
#include "logger.hpp"
#include "owner_catalog.hpp"
#include "process.hpp"
#include "security.hpp"

namespace milf {

namespace fs = std::filesystem;
using json = nlohmann::json;

namespace {

constexpr size_t kMaxJsonBytes = 4 * 1024 * 1024;
constexpr size_t kMaxImageBytes = 20 * 1024 * 1024;
constexpr const char* kProvider = "TMDB";
constexpr const char* kAttribution =
    "Image and metadata from TMDB (themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB.";

std::string env(const char* name) {
  const char* v = std::getenv(name);
  return v ? v : "";
}

std::string lower(std::string s) {
  for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

bool bypass_proxy(const std::string& host) {
  if (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]") return true;
  auto list = env("NO_PROXY");
  if (list.empty()) list = env("no_proxy");
  std::stringstream ss(list);
  std::string entry;
  while (std::getline(ss, entry, ',')) {
    while (!entry.empty() && entry.front() == ' ') entry.erase(entry.begin());
    while (!entry.empty() && entry.back() == ' ') entry.pop_back();
    if (entry.empty()) continue;
    if (entry == "*") return true;
    if (entry.rfind("*.", 0) == 0) entry = entry.substr(1);
    if (entry.front() == '.') {
      if (host.size() > entry.size() && host.compare(host.size() - entry.size(), entry.size(), entry) == 0) return true;
    } else if (lower(host) == lower(entry)) {
      return true;
    }
  }
  return false;
}

struct Url {
  std::string scheme, host, origin, path;
  int port = 0;
};

std::optional<Url> parse_url(const std::string& url) {
  static const std::regex re(R"(^(https?)://([^/:?#]+)(?::(\d+))?([^#]*)$)", std::regex::icase);
  std::smatch m;
  if (!std::regex_match(url, m, re)) return std::nullopt;
  Url u;
  u.scheme = lower(m[1].str());
  u.host = m[2].str();
  u.port = m[3].matched ? std::atoi(m[3].str().c_str()) : (u.scheme == "https" ? 443 : 80);
  u.origin = u.scheme + "://" + u.host + (m[3].matched ? ":" + m[3].str() : "");
  u.path = m[4].str().empty() ? "/" : m[4].str();
  return u;
}

void write_bytes(const fs::path& path, const std::string& bytes) {
  fs::create_directories(path.parent_path());
  const fs::path tmp = path.string() + ".part";
  {
    std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    if (!out) throw std::runtime_error("could not write " + path.filename().string());
  }
  fs::rename(tmp, path);
}

std::optional<std::pair<int, int>> probe_size(const fs::path& file) {
  const auto r = run_process({"ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                              "-of", "csv=p=0:s=x", file.string()},
                             true);
  if (r.exit_code != 0) return std::nullopt;
  int w = 0, h = 0;
  if (std::sscanf(r.output.c_str(), "%dx%d", &w, &h) != 2 || w <= 0 || h <= 0) return std::nullopt;
  return std::make_pair(w, h);
}

struct Placement {
  std::string title_id, episode_id, kind;  // kind: poster, backdrop, episode_still
};

struct Row {
  bool exists = false;
  std::string status, source_url, content_hash;
  bool locked = false;
};

Row load_row(Database& db, const Placement& p) {
  Row r;
  auto q = db.prepare(
      "SELECT status, source_url, content_hash, locked FROM artwork WHERE title_id = ?1 AND episode_id = ?2 AND kind = ?3;");
  q.bind(1, p.title_id).bind(2, p.episode_id).bind(3, p.kind);
  if (q.step()) r = Row{true, q.text(0), q.text(1), q.text(2), q.int64(3) != 0};
  return r;
}

void save_row(Database& db, const Placement& p, const std::string& status, const std::string& provider,
              const std::string& source_url, const std::string& attribution, const std::string& reuse,
              const std::string& hash, std::optional<std::pair<int, int>> size, const std::string& detail) {
  db.prepare(
        "INSERT INTO artwork (title_id, episode_id, kind, status, provider, source_url, attribution, reuse_status,"
        " content_hash, width, height, detail, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)"
        " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET status = excluded.status, provider = excluded.provider,"
        " source_url = excluded.source_url, attribution = excluded.attribution, reuse_status = excluded.reuse_status,"
        " content_hash = excluded.content_hash, width = excluded.width, height = excluded.height,"
        " detail = excluded.detail, updated_at = excluded.updated_at;")
      .bind(1, p.title_id)
      .bind(2, p.episode_id)
      .bind(3, p.kind)
      .bind(4, status)
      .bind(5, provider)
      .bind(6, source_url)
      .bind(7, attribution)
      .bind(8, reuse)
      .bind(9, hash)
      .bind(10, size ? std::optional<std::int64_t>(size->first) : std::nullopt)
      .bind(11, size ? std::optional<std::int64_t>(size->second) : std::nullopt)
      .bind(12, detail)
      .bind(13, now_ms())
      .run();
}

// Keeps the existing image (if any) and only records the outcome.
void mark(Database& db, const Placement& p, const std::string& status, const std::string& reuse, const std::string& detail) {
  db.prepare(
        "INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, detail, updated_at)"
        " VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
        " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET"
        " status = excluded.status,"
        " detail = excluded.detail, updated_at = excluded.updated_at;")
      .bind(1, p.title_id)
      .bind(2, p.episode_id)
      .bind(3, p.kind)
      .bind(4, status)
      .bind(5, status == "placeholder" && reuse == "not_authorized" ? "" : kProvider)
      .bind(6, reuse)
      .bind(7, detail)
      .bind(8, now_ms())
      .run();
}

bool renditions_present(const fs::path& base, const int* widths, size_t count) {
  for (size_t i = 0; i < count; ++i) {
    if (!fs::exists(base.string() + "-" + std::to_string(widths[i]) + ".jpg")) return false;
  }
  return true;
}

class Run {
 public:
  Run(const Config& config, Database& db, const ArtworkOptions& options, ArtworkReport& report)
      : config_(config), db_(db), options_(options), report_(report) {}

  // Returns false when the whole run must stop (token rejected, rate limited).
  bool title(const std::string& id, const std::string& kind, const std::string& name, std::optional<int> year,
             const std::string& external_key, const std::string& synopsis) {
    ++report_.titles;
    const auto ref = tmdb_ref(external_key);
    if (!ref || config_.tmdb_read_access_token.empty()) {
      const std::string why = !ref ? (external_key.empty() ? "No stable ID: match the title to a TMDB record in the Owner Panel."
                                                           : "The stable ID " + external_key + " has no artwork provider.")
                                   : "No authorized artwork provider is configured (TMDB_READ_ACCESS_TOKEN).";
      for (const char* k : {"poster", "backdrop"}) placeholder_unless_set({id, "", k}, why);
      if (!ref) note(id, name, "review", why);
      return true;
    }
    const auto& [path_kind, tmdb_id] = *ref;
    if ((path_kind == "movie") != (kind == "movie")) {
      const std::string why = "The stable ID " + external_key + " is not a " + kind + ".";
      for (const char* k : {"poster", "backdrop"}) mark_review({id, "", k}, why);
      note(id, name, "review", why);
      return true;
    }
    const auto detail = api("/" + path_kind + "/" + std::to_string(tmdb_id) + "?language=en-US");
    if (!detail.ok) {
      if (detail.fatal) return false;
      const std::string why = detail.status == 404 ? "TMDB has no " + kind + " with ID " + std::to_string(tmdb_id) + "."
                                                   : "TMDB lookup failed: " + detail.error;
      for (const char* k : {"poster", "backdrop"}) {
        if (detail.status == 404) mark_review({id, "", k}, why);
        else mark_failed({id, "", k}, why);
      }
      note(id, name, detail.status == 404 ? "review" : "failed", why);
      return true;
    }
    const json& d = detail.body;
    // Verify the match: the same title (or original title) and a year within one.
    const auto tmdb_name = d.value(kind == "movie" ? "title" : "name", std::string());
    const auto tmdb_original = d.value(kind == "movie" ? "original_title" : "original_name", std::string());
    const auto date = d.value(kind == "movie" ? "release_date" : "first_air_date", std::string());
    std::optional<int> tmdb_year;
    if (date.size() >= 4) tmdb_year = std::atoi(date.substr(0, 4).c_str());
    const auto norm = normalize_title(name);
    const bool same_name = norm == normalize_title(tmdb_name) || norm == normalize_title(tmdb_original);
    const bool same_year = !year || !tmdb_year || std::abs(*year - *tmdb_year) <= 1;
    if (!same_name || !same_year) {
      const std::string why = "TMDB " + std::to_string(tmdb_id) + " is \"" + tmdb_name + "\"" +
                              (tmdb_year ? " (" + std::to_string(*tmdb_year) + ")" : "") + ", not \"" + name + "\"" +
                              (year ? " (" + std::to_string(*year) + ")" : "") + ". Correct the match in the Owner Panel.";
      for (const char* k : {"poster", "backdrop"}) mark_review({id, "", k}, why);
      note(id, name, "review", why);
      return true;
    }
    // Metadata: fill an empty synopsis; never overwrite the owner's text.
    if (synopsis.empty() && d.contains("overview") && d["overview"].is_string() && !d["overview"].get<std::string>().empty()) {
      db_.prepare("UPDATE titles SET synopsis = ?2, updated_at = ?3 WHERE id = ?1 AND synopsis = '';")
          .bind(1, id)
          .bind(2, d["overview"].get<std::string>().substr(0, 2000))
          .bind(3, now_ms())
          .run();
      ++report_.metadata_filled;
    }
    image({id, "", "poster"}, json_path(d, "poster_path"), name);
    image({id, "", "backdrop"}, json_path(d, "backdrop_path"), name);
    if (kind == "series") return episodes(id, name, tmdb_id);
    return true;
  }

 private:
  struct ApiResult {
    bool ok = false, fatal = false;
    int status = 0;
    json body;
    std::string error;
  };

  static std::string json_path(const json& d, const char* key) {
    return d.contains(key) && d[key].is_string() ? d[key].get<std::string>() : std::string();
  }

  ApiResult api(const std::string& path) {
    ApiResult r;
    const auto res = http_get(config_.tmdb_api_base + path, config_.tmdb_read_access_token, kMaxJsonBytes);
    r.status = res.status;
    if (res.status == 401 || res.status == 403) {
      r.fatal = true;
      report_.error = "TMDB rejected the access token (HTTP " + std::to_string(res.status) +
                      "). Check TMDB_READ_ACCESS_TOKEN; it must be the API Read Access Token.";
      return r;
    }
    if (res.status == 429) {
      r.fatal = true;
      report_.error = "TMDB rate limit reached; the rest is retried at the next run.";
      return r;
    }
    if (res.status != 200) {
      r.error = res.status ? "HTTP " + std::to_string(res.status) : res.error;
      return r;
    }
    try {
      r.body = json::parse(res.body);
      r.ok = r.body.is_object();
      if (!r.ok) r.error = "unexpected response";
    } catch (const std::exception&) {
      r.error = "the response was not JSON";
    }
    return r;
  }

  bool episodes(const std::string& id, const std::string& name, long long tmdb_id) {
    std::map<int, std::vector<std::pair<std::string, int>>> by_season;
    {
      auto q = db_.prepare("SELECT id, season_number, episode_number FROM episodes WHERE title_id = ?1 ORDER BY 2, 3;");
      q.bind(1, id);
      while (q.step()) by_season[static_cast<int>(q.int64(1))].push_back({q.text(0), static_cast<int>(q.int64(2))});
    }
    for (const auto& [season, list] : by_season) {
      // Skip the season request when every still is already settled (owner, locked, current).
      bool needed = options_.force;
      for (const auto& [eid, number] : list) {
        const auto row = load_row(db_, {id, eid, "episode_still"});
        if (!row.exists || row.status == "placeholder" || row.status == "failed" || row.status == "review") needed = true;
      }
      if (!needed) {
        for (const auto& [eid, number] : list) {
          const auto row = load_row(db_, {id, eid, "episode_still"});
          row.locked ? ++report_.locked : row.status == "owner" ? ++report_.owner_kept : ++report_.unchanged;
        }
        continue;
      }
      const auto s = api("/tv/" + std::to_string(tmdb_id) + "/season/" + std::to_string(season) + "?language=en-US");
      if (!s.ok) {
        if (s.fatal) return false;
        const std::string why = s.status == 404 ? "TMDB has no season " + std::to_string(season) + " for this series."
                                                : "TMDB season lookup failed: " + s.error;
        for (const auto& [eid, number] : list) placeholder_unless_set({id, eid, "episode_still"}, why);
        note(id, name, "review", why);
        continue;
      }
      std::map<int, json> tmdb_eps;
      if (s.body.contains("episodes") && s.body["episodes"].is_array()) {
        for (const auto& e : s.body["episodes"]) {
          if (e.contains("episode_number") && e["episode_number"].is_number_integer()) tmdb_eps[e["episode_number"].get<int>()] = e;
        }
      }
      for (const auto& [eid, number] : list) {
        const auto it = tmdb_eps.find(number);
        if (it == tmdb_eps.end()) {
          placeholder_unless_set({id, eid, "episode_still"},
                                 "TMDB lists no episode " + std::to_string(number) + " in season " + std::to_string(season) + ".");
          continue;
        }
        const auto overview = json_path(it->second, "overview");
        if (!overview.empty()) {
          auto u = db_.prepare("UPDATE episodes SET synopsis = ?2 WHERE id = ?1 AND synopsis = '';");
          u.bind(1, eid).bind(2, overview.substr(0, 2000)).run();
          if (db_.changes() > 0) ++report_.metadata_filled;
        }
        image({id, eid, "episode_still"}, json_path(it->second, "still_path"), name);
      }
    }
    return true;
  }

  void image(const Placement& p, const std::string& tmdb_path, const std::string& name) {
    const auto row = load_row(db_, p);
    if (row.locked) {
      ++report_.locked;
      return;
    }
    if (row.exists && row.status == "owner" && !options_.force) {
      ++report_.owner_kept;
      return;
    }
    const std::string label = p.kind == "episode_still" ? "still" : p.kind;
    if (tmdb_path.empty() || tmdb_path.find("..") != std::string::npos || tmdb_path.front() != '/') {
      if (row.exists && row.status == "provider") {
        ++report_.unchanged;  // Keep the earlier import.
        return;
      }
      mark(db_, p, "placeholder", "licensed", "TMDB has no " + label + " for this record.");
      ++report_.placeholders;
      if (p.kind != "episode_still") note(p.title_id, name, "placeholder", "TMDB has no " + label + ".");
      return;
    }
    const std::string source_url = config_.tmdb_image_base + tmdb_path;
    const fs::path base = rendition_base(p);
    const int* widths = p.kind == "poster" ? kPosterWidths : p.kind == "backdrop" ? kBackdropWidths : kStillWidths;
    const size_t count = p.kind == "poster" ? std::size(kPosterWidths)
                         : p.kind == "backdrop" ? std::size(kBackdropWidths) : std::size(kStillWidths);
    if (row.exists && row.status == "provider" && row.source_url == source_url && !options_.force &&
        renditions_present(base, widths, count)) {
      ++report_.unchanged;
      return;
    }
    const auto res = http_get(source_url, "", kMaxImageBytes);
    const auto type = lower(res.content_type.substr(0, res.content_type.find(';')));
    std::string why;
    if (res.status != 200) why = "Image download failed: " + (res.status ? "HTTP " + std::to_string(res.status) : res.error) + ".";
    else if (type != "image/jpeg" && type != "image/png") why = "The image URL returned " + (type.empty() ? "no content type" : type) + ".";
    const auto ext = why.empty() ? image_type(res.body) : std::string();
    if (why.empty() && ext.empty()) why = "The downloaded file is not a JPEG or PNG image.";
    if (!why.empty()) {
      mark_failed(p, why);
      note(p.title_id, name, "failed", label + ": " + why);
      return;
    }
    const auto hash = sha256_hex(res.body);
    const fs::path original = config_.media_root / "artwork" / "originals" / (hash + "." + ext);
    if (fs::exists(original)) ++report_.deduplicated;
    else write_bytes(original, res.body);
    const auto size = probe_size(original);
    if (!size) {
      fs::remove(original);
      mark_failed(p, "The image could not be decoded.");
      note(p.title_id, name, "failed", label + ": the image could not be decoded.");
      return;
    }
    // Shape check: a portrait poster is never stretched across a wide placement.
    const bool portrait = size->second * 10 >= size->first * 12;
    const bool wide = size->first * 10 >= size->second * 13;
    if ((p.kind == "poster" && !portrait) || (p.kind != "poster" && !wide)) {
      const std::string w = "The " + label + " is " + std::to_string(size->first) + "x" + std::to_string(size->second) +
                            ", the wrong shape for this placement.";
      mark_review(p, w);
      note(p.title_id, name, "review", w);
      return;
    }
    try {
      fs::create_directories(base.parent_path());
      make_renditions(original, base, widths, count, p.kind == "poster" ? 1.5 : 9.0 / 16.0,
                      row.content_hash != hash || options_.force);
    } catch (const std::exception&) {
      mark_failed(p, "The variants could not be generated.");
      note(p.title_id, name, "failed", label + ": the variants could not be generated.");
      return;
    }
    Transaction tx(db_);
    save_row(db_, p, "provider", kProvider, source_url, kAttribution, "licensed", hash, size, "");
    if (p.kind == "episode_still") {
      db_.prepare("UPDATE episodes SET has_still = 1 WHERE id = ?1;").bind(1, p.episode_id).run();
    } else {
      db_.prepare(std::string("UPDATE titles SET ") +
                  (p.kind == "poster" ? "poster_mode = 'library', poster_url = ''" : "backdrop_mode = 'library', backdrop_url = ''") +
                  " WHERE id = ?1;")
          .bind(1, p.title_id)
          .run();
    }
    db_.prepare("UPDATE titles SET artwork_version = artwork_version + 1, updated_at = ?2 WHERE id = ?1;")
        .bind(1, p.title_id)
        .bind(2, now_ms())
        .run();
    tx.commit();
    ++report_.imported;
  }

  fs::path rendition_base(const Placement& p) const {
    const fs::path dir = config_.media_root / "library" / p.title_id;
    if (p.kind == "episode_still") return dir / p.episode_id / "still";
    return dir / p.kind;
  }

  void placeholder_unless_set(const Placement& p, const std::string& why) {
    const auto row = load_row(db_, p);
    if (row.locked) {
      ++report_.locked;
      return;
    }
    if (row.exists && (row.status == "owner" || row.status == "provider")) {
      row.status == "owner" ? ++report_.owner_kept : ++report_.unchanged;
      return;
    }
    mark(db_, p, "placeholder", "not_authorized", why);
    ++report_.placeholders;
  }

  void mark_review(const Placement& p, const std::string& why) {
    const auto row = load_row(db_, p);
    if (row.locked || (row.exists && row.status == "owner" && !options_.force)) {
      row.locked ? ++report_.locked : ++report_.owner_kept;
      return;
    }
    mark(db_, p, "review", "licensed", why);
    ++report_.review;
  }

  void mark_failed(const Placement& p, const std::string& why) {
    mark(db_, p, "failed", "licensed", why);
    ++report_.failed;
  }

  void note(const std::string& id, const std::string& name, const std::string& status, const std::string& detail) {
    if (report_.notes.size() < 200) report_.notes.push_back({{"titleId", id}, {"name", name}, {"status", status}, {"detail", detail}});
  }

  const Config& config_;
  Database& db_;
  const ArtworkOptions& options_;
  ArtworkReport& report_;
};

}  // namespace

std::optional<std::pair<std::string, long long>> tmdb_ref(const std::string& external_key) {
  static const std::regex re(R"(^tmdb:(movie|series):(\d{1,12})$)");
  std::smatch m;
  if (!std::regex_match(external_key, m, re)) return std::nullopt;
  return std::make_pair(m[1].str() == "movie" ? std::string("movie") : std::string("tv"), std::stoll(m[2].str()));
}

std::string sha256_hex(const std::string& bytes) {
  unsigned char digest[EVP_MAX_MD_SIZE];
  unsigned int len = 0;
  EVP_Digest(bytes.data(), bytes.size(), digest, &len, EVP_sha256(), nullptr);
  static const char* hex = "0123456789abcdef";
  std::string out;
  for (unsigned int i = 0; i < len; ++i) {
    out += hex[digest[i] >> 4];
    out += hex[digest[i] & 15];
  }
  return out;
}

HttpResult http_get(const std::string& url, const std::string& bearer, size_t max_bytes) {
  HttpResult r;
  const auto u = parse_url(url);
  if (!u) {
    r.error = "invalid URL";
    return r;
  }
  try {
    httplib::Client client(u->origin);
    client.set_connection_timeout(10, 0);
    client.set_read_timeout(30, 0);
    client.set_follow_location(true);
    client.set_keep_alive(false);
    if (!bypass_proxy(u->host)) {
      auto proxy = u->scheme == "https" ? env("HTTPS_PROXY") : env("HTTP_PROXY");
      if (proxy.empty()) proxy = u->scheme == "https" ? env("https_proxy") : env("http_proxy");
      if (const auto p = parse_url(proxy); p) client.set_proxy(p->host, p->port);
    }
    if (u->scheme == "https") {
      if (const auto ca = env("SSL_CERT_FILE"); !ca.empty() && fs::exists(ca)) client.set_ca_cert_path(ca);
    }
    httplib::Headers headers{{"Accept", "application/json, image/*"}, {"User-Agent", "MILFStudios-Artwork/1.0"}};
    if (!bearer.empty()) headers.emplace("Authorization", "Bearer " + bearer);
    bool too_large = false;
    auto result = client.Get(u->path, headers, [&](const char* data, size_t length) {
      if (r.body.size() + length > max_bytes) {
        too_large = true;
        return false;
      }
      r.body.append(data, length);
      return true;
    });
    if (!result) {
      r.error = too_large ? "the response is larger than allowed" : httplib::to_string(result.error());
      r.body.clear();
      return r;
    }
    r.status = result->status;
    r.content_type = result->get_header_value("Content-Type");
  } catch (const std::exception& error) {
    r.error = error.what();
  }
  return r;
}

json ArtworkReport::to_json() const {
  return {{"titles", titles},       {"imported", imported},   {"unchanged", unchanged},
          {"ownerKept", owner_kept}, {"locked", locked},       {"placeholders", placeholders},
          {"review", review},       {"failed", failed},       {"deduplicated", deduplicated},
          {"metadataFilled", metadata_filled}, {"error", error.empty() ? json(nullptr) : json(error)}, {"notes", notes}};
}

ArtworkReport ArtworkService::refresh(Database& db, const ArtworkOptions& options) {
  ArtworkReport report;
  struct T {
    std::string id, kind, name, key, synopsis;
    std::optional<int> year;
  };
  std::vector<T> titles;
  {
    auto q = db.prepare(
        "SELECT id, kind, name, year, external_key, synopsis FROM titles"
        " WHERE (?1 IS NULL OR id = ?1) ORDER BY (external_key = ''), id;");
    q.bind(1, options.title_id);
    while (q.step()) {
      T t{q.text(0), q.text(1), q.text(2), q.text(4), q.text(5), std::nullopt};
      if (!q.is_null(3)) t.year = static_cast<int>(q.int64(3));
      titles.push_back(std::move(t));
    }
  }
  Run run(config_, db, options, report);
  for (const auto& t : titles) {
    if (options.limit > 0 && report.titles >= options.limit) break;
    try {
      if (!run.title(t.id, t.kind, t.name, t.year, t.key, t.synopsis)) break;
    } catch (const std::exception& error) {
      ++report.failed;
      report.notes.push_back({{"titleId", t.id}, {"name", t.name}, {"status", "failed"}, {"detail", error.what()}});
    }
  }
  log::info("Artwork refresh: " + std::to_string(report.titles) + " titles, " + std::to_string(report.imported) +
            " imported, " + std::to_string(report.unchanged) + " unchanged, " + std::to_string(report.placeholders) +
            " placeholders, " + std::to_string(report.review) + " to review, " + std::to_string(report.failed) + " failed" +
            (report.error.empty() ? "." : ". Stopped: " + report.error));
  return report;
}

json ArtworkService::check_provider() const {
  if (!provider_enabled()) return {{"configured", false}, {"authenticated", false}, {"status", 0}};
  const auto r = http_get(config_.tmdb_api_base + "/authentication", config_.tmdb_read_access_token, 64 * 1024);
  bool ok = false;
  try {
    ok = r.status == 200 && json::parse(r.body).value("success", false);
  } catch (const std::exception&) {
  }
  return {{"configured", true}, {"authenticated", ok}, {"status", r.status}, {"error", r.error.empty() ? json(nullptr) : json(r.error)}};
}

json ArtworkService::suggestions(const std::string& kind, const std::string& name, std::optional<int> year, int limit) const {
  json out = json::array();
  if (!provider_enabled()) return out;
  std::string q;
  for (unsigned char c : name) {
    if (std::isalnum(c)) q += static_cast<char>(c);
    else {
      char buf[4];
      std::snprintf(buf, sizeof buf, "%%%02X", c);
      q += buf;
    }
  }
  const auto r = http_get(config_.tmdb_api_base + "/search/" + (kind == "movie" ? "movie" : "tv") + "?query=" + q +
                              "&include_adult=false&language=en-US&page=1",
                          config_.tmdb_read_access_token, kMaxJsonBytes);
  if (r.status != 200) return out;
  try {
    const auto body = json::parse(r.body);
    for (const auto& item : body.value("results", json::array())) {
      if (static_cast<int>(out.size()) >= limit) break;
      const auto title = item.value(kind == "movie" ? "title" : "name", std::string());
      const auto date = item.value(kind == "movie" ? "release_date" : "first_air_date", std::string());
      json s = {{"externalKey", std::string("tmdb:") + (kind == "movie" ? "movie:" : "series:") +
                                    std::to_string(item.value("id", 0LL))},
                {"name", title},
                {"year", date.size() >= 4 ? json(std::atoi(date.substr(0, 4).c_str())) : json(nullptr)},
                {"sameName", normalize_title(title) == normalize_title(name)}};
      s["sameYear"] = year && s["year"].is_number() && s["year"].get<int>() == *year;
      out.push_back(s);
    }
  } catch (const std::exception&) {
  }
  return out;
}

json ArtworkService::summary(Database& db) const {
  json by_kind = json::object();
  for (const char* k : {"poster", "backdrop", "episode_still"}) {
    by_kind[k] = {{"provider", 0}, {"owner", 0}, {"placeholder", 0}, {"review", 0}, {"failed", 0}, {"locked", 0}};
  }
  {
    auto q = db.prepare("SELECT kind, status, COUNT(*), SUM(locked) FROM artwork GROUP BY kind, status;");
    while (q.step()) {
      by_kind[q.text(0)][q.text(1)] = q.int64(2);
      by_kind[q.text(0)]["locked"] = by_kind[q.text(0)]["locked"].get<std::int64_t>() + q.int64(3);
    }
  }
  // Titles with no artwork row at all have never been looked at: they show the placeholder.
  std::int64_t unchecked = 0;
  {
    auto q = db.prepare("SELECT COUNT(*) FROM titles t WHERE NOT EXISTS (SELECT 1 FROM artwork a WHERE a.title_id = t.id AND a.episode_id = '');");
    q.step();
    unchecked = q.int64(0);
  }
  json attention = json::array();
  {
    auto q = db.prepare(
        "SELECT a.title_id, t.name, a.episode_id, a.kind, a.status, a.detail, a.updated_at FROM artwork a"
        " JOIN titles t ON t.id = a.title_id WHERE a.status IN ('review', 'failed', 'placeholder') AND a.locked = 0"
        " ORDER BY CASE a.status WHEN 'failed' THEN 0 WHEN 'review' THEN 1 ELSE 2 END, a.updated_at DESC LIMIT 50;");
    while (q.step()) {
      attention.push_back({{"titleId", q.text(0)}, {"name", q.text(1)}, {"episodeId", q.text(2)}, {"kind", q.text(3)},
                           {"status", q.text(4)}, {"detail", q.text(5)}, {"updatedAt", q.int64(6)}});
    }
  }
  return {{"provider", provider_enabled() ? "tmdb" : "none"}, {"byKind", by_kind}, {"uncheckedTitles", unchecked},
          {"attention", attention}};
}

}  // namespace milf
