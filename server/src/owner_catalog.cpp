#include "owner_catalog.hpp"

#include "artwork.hpp"

#include <algorithm>
#include <array>
#include <filesystem>
#include <fstream>
#include <system_error>

#include "audit.hpp"
#include "catalog.hpp"
#include "importer.hpp"
#include "process.hpp"
#include "publication.hpp"
#include "security.hpp"
#include "web_security.hpp"

namespace milf {
namespace {
using nlohmann::json;
namespace fs = std::filesystem;

constexpr std::array<const char*, 12> kRatings = {"G",     "PG",    "PG-13", "R",     "NC-17", "NR",
                                                  "TV-Y",  "TV-Y7", "TV-G",  "TV-PG", "TV-14", "TV-MA"};

bool has_control_chars(const std::string& s, bool allow_newlines) {
  for (const unsigned char c : s) {
    if (c == 0x7f) return true;
    if (c < 0x20 && !(allow_newlines && (c == '\n' || c == '\r' || c == '\t'))) return true;
  }
  return false;
}

std::string trim(const std::string& s) {
  const auto b = s.find_first_not_of(" \t\r\n");
  if (b == std::string::npos) return {};
  return s.substr(b, s.find_last_not_of(" \t\r\n") - b + 1);
}

// Optional string field: nullopt when absent; error when present with the wrong type.
struct Field {
  bool present = false;
  bool valid = true;
  std::string value;
};

Field string_field(const json& body, const char* key) {
  Field f;
  if (!body.contains(key) || body[key].is_null()) return f;
  f.present = true;
  if (!body[key].is_string()) {
    f.valid = false;
    return f;
  }
  f.value = trim(body[key].get<std::string>());
  return f;
}

std::optional<std::int64_t> int_field(const json& body, const char* key, bool& bad) {
  if (!body.contains(key) || body[key].is_null()) return std::nullopt;
  if (!body[key].is_number_integer()) {
    bad = true;
    return std::nullopt;
  }
  return body[key].get<std::int64_t>();
}

std::string check_name(const std::string& name) {
  if (name.empty() || name.size() > 120 || has_control_chars(name, false)) return "Name must be 1 to 120 characters.";
  return {};
}

std::string check_synopsis(const std::string& synopsis) {
  if (synopsis.size() > 2000 || has_control_chars(synopsis, true)) return "Synopsis must be at most 2000 characters.";
  return {};
}

std::string check_label(const std::string& label) {
  if (label.size() > 60 || has_control_chars(label, false)) return "Label must be at most 60 characters.";
  return {};
}

bool title_exists(Database& db, const std::string& id, std::string* kind = nullptr, std::string* name = nullptr) {
  auto q = db.prepare("SELECT kind, name FROM titles WHERE id = ?1;");
  q.bind(1, id);
  if (!q.step()) return false;
  if (kind) *kind = q.text(0);
  if (name) *name = q.text(1);
  return true;
}

std::optional<std::string> episode_title(Database& db, const std::string& episode_id) {
  auto q = db.prepare("SELECT title_id FROM episodes WHERE id = ?1;");
  q.bind(1, episode_id);
  if (!q.step()) return std::nullopt;
  return q.text(0);
}

void touch_title(Database& db, const std::string& id, std::int64_t now) {
  db.prepare("UPDATE titles SET updated_at = ?1 WHERE id = ?2;").bind(1, now).bind(2, id).run();
}

void audit(Database& db, const AccessIdentity& actor, std::int64_t now, const std::string& action,
           const std::string& target, const std::string& detail = "") {
  record_audit(db, now, role_name(actor.role), actor.audit_id, action, target, detail);
}

json sources_for(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  json out = json::array();
  auto q = db.prepare(std::string("SELECT id, kind, path, origin, label, position FROM media_sources WHERE title_id = ?1 AND ") +
                      (episode_id ? "episode_id = ?2" : "episode_id IS NULL") +
                      " ORDER BY position, CASE kind WHEN 'hls' THEN 0 ELSE 1 END, id;");
  q.bind(1, title_id);
  if (episode_id) q.bind(2, *episode_id);
  while (q.step()) {
    const bool remote = q.text(3) == "remote";
    out.push_back({{"id", q.int64(0)},
                   {"type", q.text(1)},
                   {"url", remote ? q.text(2) : media_prefix() + q.text(2)},
                   {"origin", q.text(3)},
                   {"label", q.text(4)},
                   {"position", q.int64(5)}});
  }
  return out;
}

json captions_for(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  json out = json::array();
  auto q = db.prepare(std::string("SELECT id, language, label, path, is_default, origin FROM caption_tracks WHERE title_id = ?1 AND ") +
                      (episode_id ? "episode_id = ?2" : "episode_id IS NULL") + " ORDER BY is_default DESC, label;");
  q.bind(1, title_id);
  if (episode_id) q.bind(2, *episode_id);
  while (q.step()) {
    out.push_back({{"id", q.int64(0)},
                   {"language", q.text(1)},
                   {"label", q.text(2)},
                   {"url", media_prefix() + q.text(3)},
                   {"default", q.int64(4) != 0},
                   {"origin", q.text(5)}});
  }
  return out;
}

bool valid_language(const std::string& lang) {
  // A simple BCP 47 shape: 2-3 letters, optional -Region/-Script parts (e.g. en, en-US).
  if (lang.size() < 2 || lang.size() > 16) return false;
  size_t part_len = 0;
  for (size_t i = 0; i < lang.size(); ++i) {
    const char c = lang[i];
    if (c == '-') {
      if (part_len == 0) return false;
      part_len = 0;
      continue;
    }
    if (!std::isalnum(static_cast<unsigned char>(c))) return false;
    if (i < 3 && !std::isalpha(static_cast<unsigned char>(c))) return false;
    ++part_len;
  }
  return part_len > 0;
}

bool write_file(const fs::path& path, const std::string& bytes) {
  std::error_code ec;
  fs::create_directories(path.parent_path(), ec);
  const fs::path tmp = path.string() + ".tmp";
  {
    std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
    if (!out) return false;
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    if (!out) return false;
  }
  fs::rename(tmp, path, ec);
  return !ec;
}

bool valid_utf8(const std::string& s) {
  size_t i = 0;
  while (i < s.size()) {
    const unsigned char c = s[i];
    size_t n = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 0;
    if (n == 0 || i + n > s.size()) return false;
    for (size_t k = 1; k < n; ++k) {
      if ((static_cast<unsigned char>(s[i + k]) >> 6) != 0x2) return false;
    }
    i += n;
  }
  return true;
}
}  // namespace

std::string srt_to_vtt(const std::string& srt) {
  std::string text = srt;
  if (text.rfind("\xEF\xBB\xBF", 0) == 0) text.erase(0, 3);
  std::string out = "WEBVTT\n\n";
  size_t pos = 0;
  while (pos <= text.size()) {
    size_t end = text.find('\n', pos);
    if (end == std::string::npos) end = text.size();
    std::string line = text.substr(pos, end - pos);
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.find("-->") != std::string::npos) {
      // 00:00:01,000 --> 00:00:02,000 becomes 00:00:01.000 --> 00:00:02.000
      for (size_t i = 1; i + 1 < line.size(); ++i) {
        if (line[i] == ',' && std::isdigit(static_cast<unsigned char>(line[i - 1])) &&
            std::isdigit(static_cast<unsigned char>(line[i + 1]))) {
          line[i] = '.';
        }
      }
    }
    out += line + "\n";
    pos = end + 1;
  }
  return out;
}

bool looks_like_vtt(const std::string& text) {
  const std::string body = text.rfind("\xEF\xBB\xBF", 0) == 0 ? text.substr(3) : text;
  if (body.rfind("WEBVTT", 0) != 0) return false;
  return body.size() == 6 || body[6] == '\n' || body[6] == '\r' || body[6] == ' ' || body[6] == '\t';
}

std::string image_type(const std::string& bytes) {
  if (bytes.size() >= 3 && static_cast<unsigned char>(bytes[0]) == 0xFF && static_cast<unsigned char>(bytes[1]) == 0xD8 &&
      static_cast<unsigned char>(bytes[2]) == 0xFF) {
    return "jpg";
  }
  if (bytes.size() >= 8 && bytes.compare(0, 8, std::string("\x89PNG\r\n\x1a\n", 8)) == 0) return "png";
  return {};
}

json OwnerCatalog::list_titles(Database& db) {
  json items = json::array();
  auto q = db.prepare(
      "SELECT t.id, t.kind, t.name, t.year, t.status, t.featured, t.updated_at,"
      " (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id),"
      " (SELECT COUNT(*) FROM media_sources m WHERE m.title_id = t.id),"
      " (SELECT COUNT(*) FROM incidents i WHERE i.title_id = t.id AND i.status != 'resolved'), t.origin"
      " FROM titles t ORDER BY t.status DESC, t.name COLLATE NOCASE;");
  while (q.step()) {
    items.push_back({{"id", q.text(0)},
                     {"kind", q.text(1)},
                     {"name", q.text(2)},
                     {"year", q.int64(3)},
                     {"status", q.text(4)},
                     {"featured", q.int64(5) != 0},
                     {"updatedAt", q.int64(6)},
                     {"episodeCount", q.int64(7)},
                     {"sourceCount", q.int64(8)},
                     {"activeReports", q.int64(9)},
                     {"origin", q.text(10)}});
  }
  return {{"items", items}, {"mediaAllowedOrigins", config_.media_allowed_origins}};
}

OwnerResult OwnerCatalog::title_detail(Database& db, const std::string& id) {
  auto title = catalog_title(db, id, true);
  if (!title) return OwnerResult::fail(404, "not_found", "Title not found.");
  json& t = *title;
  {
    auto q = db.prepare("SELECT poster_mode, poster_url, backdrop_mode, backdrop_url, backdrop_focus FROM titles WHERE id = ?1;");
    q.bind(1, id);
    q.step();
    t["artwork"] = {{"posterMode", q.text(0)}, {"posterUrl", q.text(1)}, {"backdropMode", q.text(2)}, {"backdropUrl", q.text(3)}};
    t["backdropFocus"] = backdrop_focus_json(q.text(4));
  }
  {
    auto q = db.prepare("SELECT origin FROM titles WHERE id = ?1;");
    q.bind(1, id);
    q.step();
    t["origin"] = q.text(0);
  }
  {
    auto q = db.prepare("SELECT external_key, source_page_url FROM titles WHERE id = ?1;");
    q.bind(1, id);
    q.step();
    t["externalKey"] = q.text(0);
    t["sourcePageUrl"] = q.text(1);
  }
  {
    json records = json::array();
    auto q = db.prepare(
        "SELECT episode_id, kind, status, provider, source_url, attribution, reuse_status, content_hash, width, height,"
        " locked, detail, updated_at FROM artwork WHERE title_id = ?1 ORDER BY episode_id <> '', episode_id, kind;");
    q.bind(1, id);
    while (q.step()) {
      records.push_back({{"episodeId", q.text(0)}, {"kind", q.text(1)}, {"status", q.text(2)}, {"provider", q.text(3)},
                         {"sourceUrl", q.text(4)}, {"attribution", q.text(5)}, {"reuseStatus", q.text(6)},
                         {"contentHash", q.text(7).substr(0, 12)},
                         {"width", q.is_null(8) ? json(nullptr) : json(q.int64(8))},
                         {"height", q.is_null(9) ? json(nullptr) : json(q.int64(9))}, {"locked", q.int64(10) != 0},
                         {"detail", q.text(11)}, {"updatedAt", q.int64(12)}});
    }
    t["artworkRecords"] = records;
  }
  t["readiness"] = publication_readiness(db, id, std::nullopt).to_json();
  if (t["kind"] == "movie") {
    t["sources"] = sources_for(db, id, std::nullopt);
    t["captions"] = captions_for(db, id, std::nullopt);
  } else {
    for (auto& season : t["seasons"]) {
      for (auto& episode : season["episodes"]) {
        const std::string eid = episode["id"].get<std::string>();
        episode["sources"] = sources_for(db, id, eid);
        episode["captions"] = captions_for(db, id, eid);
        episode["readiness"] = publication_readiness(db, id, eid).to_json();
        auto q = db.prepare("SELECT origin, published_at FROM episodes WHERE id = ?1;");
        q.bind(1, eid);
        q.step();
        episode["origin"] = q.text(0);
        episode["publishedAt"] = q.is_null(1) ? json(nullptr) : json(q.int64(1));
      }
    }
  }
  return OwnerResult::ok(t);
}

OwnerResult OwnerCatalog::create_title(Database& db, const json& body, const AccessIdentity& actor,
                                       const std::string& origin) {
  const auto id = string_field(body, "id");
  const auto kind = string_field(body, "kind");
  const auto name = string_field(body, "name");
  const auto synopsis = string_field(body, "synopsis");
  bool bad = false;
  const auto year = int_field(body, "year", bad);
  if (!id.valid || !is_valid_slug(id.value)) {
    return OwnerResult::fail(400, "invalid_id", "ID must use lowercase letters, numbers, and single hyphens (1-80).");
  }
  if (!kind.valid || (kind.value != "movie" && kind.value != "series")) {
    return OwnerResult::fail(400, "invalid_kind", "Type must be movie or series.");
  }
  if (auto e = check_name(name.value); !name.valid || !e.empty()) return OwnerResult::fail(400, "invalid_name", e);
  if (auto e = check_synopsis(synopsis.value); !synopsis.valid || !e.empty()) {
    return OwnerResult::fail(400, "invalid_synopsis", e);
  }
  if (bad || !year || *year < 1888 || *year > 2100) return OwnerResult::fail(400, "invalid_year", "Year must be 1888-2100.");
  if (title_exists(db, id.value)) return OwnerResult::fail(409, "id_taken", "A title with this ID already exists.");
  const std::int64_t now = now_ms();
  Transaction tx(db);
  // New titles start as drafts with no artwork until the owner adds it.
  db.prepare(
        "INSERT INTO titles (id, kind, name, synopsis, year, maturity_rating, runtime_seconds, featured, created_at,"
        " updated_at, status, poster_mode, backdrop_mode, origin) VALUES (?1, ?2, ?3, ?4, ?5, 'NR', NULL, 0, ?6, ?6,"
        " 'draft', 'none', 'none', ?7);")
      .bind(1, id.value)
      .bind(2, kind.value)
      .bind(3, name.value)
      .bind(4, synopsis.value)
      .bind(5, *year)
      .bind(6, now)
      .bind(7, origin)
      .run();
  audit(db, actor, now, "title.created", id.value, name.value);
  tx.commit();
  return title_detail(db, id.value).status == 200 ? OwnerResult::ok(title_detail(db, id.value).body, 201)
                                                   : OwnerResult::fail(500, "internal_error", "Title was not saved.");
}

OwnerResult OwnerCatalog::update_title(Database& db, const std::string& id, const json& body, const AccessIdentity& actor) {
  std::string kind;
  if (!title_exists(db, id, &kind)) return OwnerResult::fail(404, "not_found", "Title not found.");
  const auto name = string_field(body, "name");
  const auto synopsis = string_field(body, "synopsis");
  const auto rating = string_field(body, "maturityRating");
  const auto status = string_field(body, "status");
  bool bad = false;
  const auto year = int_field(body, "year", bad);
  const auto runtime = int_field(body, "runtimeMinutes", bad);
  if (bad) return OwnerResult::fail(400, "invalid_number", "Year and runtime must be whole numbers.");
  if (name.present && (!name.valid || !check_name(name.value).empty())) {
    return OwnerResult::fail(400, "invalid_name", "Name must be 1 to 120 characters.");
  }
  if (synopsis.present && (!synopsis.valid || !check_synopsis(synopsis.value).empty())) {
    return OwnerResult::fail(400, "invalid_synopsis", "Synopsis must be at most 2000 characters.");
  }
  if (rating.present && (!rating.valid || std::find(kRatings.begin(), kRatings.end(), rating.value) == kRatings.end())) {
    return OwnerResult::fail(400, "invalid_rating", "Choose a listed maturity rating.");
  }
  if (status.present && (!status.valid || (status.value != "published" && status.value != "draft"))) {
    return OwnerResult::fail(400, "invalid_status", "Status must be published or draft.");
  }
  if (year && (*year < 1888 || *year > 2100)) return OwnerResult::fail(400, "invalid_year", "Year must be 1888-2100.");
  if (runtime && (*runtime < 0 || *runtime > 1000 || kind != "movie")) {
    return OwnerResult::fail(400, "invalid_runtime", "Runtime (movies only) must be 0-1000 minutes.");
  }
  std::optional<std::string> focus;
  if (body.contains("backdropFocus")) {
    focus = parse_backdrop_focus(body["backdropFocus"]);
    if (!focus) {
      return OwnerResult::fail(400, "invalid_focus", "backdropFocus must be null or {x, y} percentages from 0 to 100.");
    }
  }
  std::optional<bool> featured;
  if (body.contains("featured")) {
    if (!body["featured"].is_boolean()) return OwnerResult::fail(400, "invalid_featured", "featured must be true or false.");
    featured = body["featured"].get<bool>();
  }
  std::optional<std::vector<std::string>> genres;
  if (body.contains("genres")) {
    if (!body["genres"].is_array() || body["genres"].size() > 8) {
      return OwnerResult::fail(400, "invalid_genres", "Genres must be a list of up to 8 names.");
    }
    genres.emplace();
    for (const auto& g : body["genres"]) {
      if (!g.is_string()) return OwnerResult::fail(400, "invalid_genres", "Each genre must be text.");
      const auto value = trim(g.get<std::string>());
      if (value.empty() || value.size() > 40 || has_control_chars(value, false)) {
        return OwnerResult::fail(400, "invalid_genres", "Each genre must be 1 to 40 characters.");
      }
      genres->push_back(value);
    }
  }
  const std::int64_t now = now_ms();
  std::vector<std::string> changed;
  Transaction tx(db);
  if (name.present) {
    db.prepare("UPDATE titles SET name = ?1 WHERE id = ?2;").bind(1, name.value).bind(2, id).run();
    changed.push_back("name");
  }
  if (synopsis.present) {
    db.prepare("UPDATE titles SET synopsis = ?1 WHERE id = ?2;").bind(1, synopsis.value).bind(2, id).run();
    changed.push_back("synopsis");
  }
  if (rating.present) {
    db.prepare("UPDATE titles SET maturity_rating = ?1 WHERE id = ?2;").bind(1, rating.value).bind(2, id).run();
    changed.push_back("rating");
  }
  if (year) {
    db.prepare("UPDATE titles SET year = ?1 WHERE id = ?2;").bind(1, *year).bind(2, id).run();
    changed.push_back("year");
  }
  if (runtime) {
    db.prepare("UPDATE titles SET runtime_seconds = ?1 WHERE id = ?2;").bind(1, *runtime * 60).bind(2, id).run();
    changed.push_back("runtime");
  }
  if (focus) {
    db.prepare("UPDATE titles SET backdrop_focus = ?1 WHERE id = ?2;").bind(1, *focus).bind(2, id).run();
    changed.push_back("backdrop focus");
  }
  if (featured) {
    // One featured title at a time keeps the home page hero unambiguous.
    if (*featured) db.prepare("UPDATE titles SET featured = 0 WHERE featured = 1;").run();
    db.prepare("UPDATE titles SET featured = ?1 WHERE id = ?2;").bind(1, *featured ? 1 : 0).bind(2, id).run();
    changed.push_back(*featured ? "featured" : "unfeatured");
  }
  if (genres) {
    db.prepare("DELETE FROM title_genres WHERE title_id = ?1;").bind(1, id).run();
    for (const auto& g : *genres) {
      db.prepare("INSERT OR IGNORE INTO title_genres (title_id, genre) VALUES (?1, ?2);").bind(1, id).bind(2, g).run();
    }
    changed.push_back("genres");
  }
  if (status.present && status.value == "published") {
    // Discovery titles publish only when every publication check passes.
    const auto readiness = publication_readiness(db, id, std::nullopt);
    if (readiness.gated && !readiness.ready()) {
      std::string missing;
      for (const auto& m : readiness.missing) missing += (missing.empty() ? "" : " ") + m;
      return OwnerResult::fail(409, "not_ready", "This title cannot be published yet. " + missing);
    }
  }
  if (status.present) {
    db.prepare("UPDATE titles SET status = ?1 WHERE id = ?2;").bind(1, status.value).bind(2, id).run();
    if (status.value == "published") {
      // The first publication date is kept; it drives "Recently Added".
      db.prepare("UPDATE titles SET published_at = COALESCE(published_at, ?1) WHERE id = ?2;").bind(1, now).bind(2, id).run();
    }
    audit(db, actor, now, status.value == "published" ? "title.published" : "title.unpublished", id);
  }
  touch_title(db, id, now);
  if (!changed.empty()) {
    std::string detail;
    for (const auto& c : changed) detail += (detail.empty() ? "" : ", ") + c;
    audit(db, actor, now, "title.updated", id, detail);
  }
  tx.commit();
  return title_detail(db, id);
}

OwnerResult OwnerCatalog::delete_preview(Database& db, const std::string& id) {
  std::string name;
  std::string kind;
  if (!title_exists(db, id, &kind, &name)) return OwnerResult::fail(404, "not_found", "Title not found.");
  auto count = [&](const char* sql) {
    auto q = db.prepare(sql);
    q.bind(1, id);
    q.step();
    return q.int64(0);
  };
  return OwnerResult::ok({{"titleId", id},
                          {"name", name},
                          {"kind", kind},
                          {"episodes", count("SELECT COUNT(*) FROM episodes WHERE title_id = ?1;")},
                          {"sources", count("SELECT COUNT(*) FROM media_sources WHERE title_id = ?1;")},
                          {"captions", count("SELECT COUNT(*) FROM caption_tracks WHERE title_id = ?1;")},
                          {"playbackSessions", count("SELECT COUNT(*) FROM playback_sessions WHERE title_id = ?1;")},
                          {"mediaFolder", "library/" + id}});
}

OwnerResult OwnerCatalog::delete_title(Database& db, const std::string& id, const std::string& confirm_name,
                                       const AccessIdentity& actor) {
  std::string name;
  if (!title_exists(db, id, nullptr, &name)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (confirm_name != name) {
    return OwnerResult::fail(400, "confirmation_mismatch", "Type the exact title name to confirm deletion.");
  }
  const auto preview = delete_preview(db, id).body;
  const std::int64_t now = now_ms();
  Transaction tx(db);
  // Episodes, sources, captions, and genres cascade. Viewing statistics and reports keep
  // the title ID; media files stay on disk.
  db.prepare("DELETE FROM titles WHERE id = ?1;").bind(1, id).run();
  audit(db, actor, now, "title.deleted", id,
        name + " (" + std::to_string(preview["episodes"].get<std::int64_t>()) + " episodes, " +
            std::to_string(preview["sources"].get<std::int64_t>()) + " sources)");
  tx.commit();
  return OwnerResult::ok({{"deleted", true}, {"removed", preview}});
}

OwnerResult OwnerCatalog::create_episode(Database& db, const std::string& title_id, const json& body,
                                         const AccessIdentity& actor, const std::string& origin) {
  std::string kind;
  if (!title_exists(db, title_id, &kind)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (kind != "series") return OwnerResult::fail(400, "not_a_series", "Episodes can only be added to a series.");
  const auto id = string_field(body, "id");
  const auto name = string_field(body, "name");
  const auto synopsis = string_field(body, "synopsis");
  bool bad = false;
  const auto season = int_field(body, "season", bad);
  const auto number = int_field(body, "episode", bad);
  const auto runtime = int_field(body, "runtimeMinutes", bad);
  if (!id.valid || !is_valid_slug(id.value)) return OwnerResult::fail(400, "invalid_id", "Episode ID must be a slug.");
  if (auto e = check_name(name.value); !name.valid || !e.empty()) return OwnerResult::fail(400, "invalid_name", e);
  if (auto e = check_synopsis(synopsis.value); !synopsis.valid || !e.empty()) {
    return OwnerResult::fail(400, "invalid_synopsis", e);
  }
  if (bad || !season || !number || *season < 1 || *season > 999 || *number < 1 || *number > 9999) {
    return OwnerResult::fail(400, "invalid_number", "Season (1-999) and episode (1-9999) numbers are required.");
  }
  if (runtime && (*runtime < 0 || *runtime > 1000)) {
    return OwnerResult::fail(400, "invalid_runtime", "Runtime must be 0-1000 minutes.");
  }
  const auto status = string_field(body, "status");
  if (status.present && (!status.valid || (status.value != "published" && status.value != "draft"))) {
    return OwnerResult::fail(400, "invalid_status", "Status must be published or draft.");
  }
  // Discovery episodes always start as drafts; owner-made episodes are published unless
  // the owner asks for a draft (the behavior before episode statuses existed).
  const std::string episode_status = origin == "discovery" ? "draft" : (status.present ? status.value : "published");
  if (episode_title(db, id.value)) return OwnerResult::fail(409, "id_taken", "An episode with this ID already exists.");
  {
    auto q = db.prepare("SELECT 1 FROM episodes WHERE title_id = ?1 AND season_number = ?2 AND episode_number = ?3;");
    q.bind(1, title_id).bind(2, *season).bind(3, *number);
    if (q.step()) return OwnerResult::fail(409, "number_taken", "This season already has an episode with that number.");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare(
        "INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds, has_still,"
        " status, origin, published_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10);")
      .bind(1, id.value)
      .bind(2, title_id)
      .bind(3, *season)
      .bind(4, *number)
      .bind(5, name.value)
      .bind(6, synopsis.value)
      .bind(7, runtime.value_or(0) * 60)
      .bind(8, episode_status)
      .bind(9, origin)
      .bind(10, episode_status == "published" ? std::optional<std::int64_t>(now) : std::nullopt)
      .run();
  touch_title(db, title_id, now);
  audit(db, actor, now, "episode.created", title_id + "/" + id.value, name.value);
  tx.commit();
  return OwnerResult::ok(title_detail(db, title_id).body, 201);
}

OwnerResult OwnerCatalog::update_episode(Database& db, const std::string& episode_id, const json& body,
                                         const AccessIdentity& actor) {
  const auto title_id = episode_title(db, episode_id);
  if (!title_id) return OwnerResult::fail(404, "not_found", "Episode not found.");
  const auto name = string_field(body, "name");
  const auto synopsis = string_field(body, "synopsis");
  bool bad = false;
  const auto runtime = int_field(body, "runtimeMinutes", bad);
  if (bad) return OwnerResult::fail(400, "invalid_number", "Runtime must be a whole number.");
  if (name.present && (!name.valid || !check_name(name.value).empty())) {
    return OwnerResult::fail(400, "invalid_name", "Name must be 1 to 120 characters.");
  }
  if (synopsis.present && (!synopsis.valid || !check_synopsis(synopsis.value).empty())) {
    return OwnerResult::fail(400, "invalid_synopsis", "Synopsis must be at most 2000 characters.");
  }
  if (runtime && (*runtime < 0 || *runtime > 1000)) return OwnerResult::fail(400, "invalid_runtime", "Runtime must be 0-1000 minutes.");
  const auto status = string_field(body, "status");
  if (status.present && (!status.valid || (status.value != "published" && status.value != "draft"))) {
    return OwnerResult::fail(400, "invalid_status", "Status must be published or draft.");
  }
  if (status.present && status.value == "published") {
    const auto readiness = publication_readiness(db, *title_id, episode_id);
    if (readiness.gated && !readiness.ready()) {
      std::string missing;
      for (const auto& m : readiness.missing) missing += (missing.empty() ? "" : " ") + m;
      return OwnerResult::fail(409, "not_ready", "This episode cannot be published yet. " + missing);
    }
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  if (status.present) {
    db.prepare("UPDATE episodes SET status = ?1 WHERE id = ?2;").bind(1, status.value).bind(2, episode_id).run();
    if (status.value == "published") {
      db.prepare("UPDATE episodes SET published_at = COALESCE(published_at, ?1) WHERE id = ?2;")
          .bind(1, now)
          .bind(2, episode_id)
          .run();
    }
    audit(db, actor, now, status.value == "published" ? "episode.published" : "episode.unpublished",
          *title_id + "/" + episode_id);
  }
  if (name.present) db.prepare("UPDATE episodes SET name = ?1 WHERE id = ?2;").bind(1, name.value).bind(2, episode_id).run();
  if (synopsis.present) {
    db.prepare("UPDATE episodes SET synopsis = ?1 WHERE id = ?2;").bind(1, synopsis.value).bind(2, episode_id).run();
  }
  if (runtime) {
    db.prepare("UPDATE episodes SET runtime_seconds = ?1 WHERE id = ?2;").bind(1, *runtime * 60).bind(2, episode_id).run();
  }
  touch_title(db, *title_id, now);
  audit(db, actor, now, "episode.updated", *title_id + "/" + episode_id);
  tx.commit();
  return title_detail(db, *title_id);
}

OwnerResult OwnerCatalog::delete_episode(Database& db, const std::string& episode_id, const AccessIdentity& actor) {
  const auto title_id = episode_title(db, episode_id);
  if (!title_id) return OwnerResult::fail(404, "not_found", "Episode not found.");
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare("DELETE FROM episodes WHERE id = ?1;").bind(1, episode_id).run();
  db.prepare("DELETE FROM artwork WHERE episode_id = ?1;").bind(1, episode_id).run();
  touch_title(db, *title_id, now);
  audit(db, actor, now, "episode.deleted", *title_id + "/" + episode_id);
  tx.commit();
  return title_detail(db, *title_id);
}

OwnerResult OwnerCatalog::add_source(Database& db, const json& body, const AccessIdentity& actor) {
  const auto title_id = string_field(body, "titleId");
  const auto episode_id = string_field(body, "episodeId");
  const auto type = string_field(body, "type");
  const auto url = string_field(body, "url");
  const auto label = string_field(body, "label");
  bool bad = false;
  const auto position = int_field(body, "position", bad);
  std::string kind;
  if (!title_id.valid || !is_valid_slug(title_id.value) || !title_exists(db, title_id.value, &kind)) {
    return OwnerResult::fail(404, "not_found", "Title not found.");
  }
  std::optional<std::string> episode;
  if (kind == "series") {
    if (!episode_id.valid || !is_valid_slug(episode_id.value) || episode_title(db, episode_id.value) != title_id.value) {
      return OwnerResult::fail(400, "invalid_episode", "Choose an episode of this series.");
    }
    episode = episode_id.value;
  } else if (episode_id.present && !episode_id.value.empty()) {
    return OwnerResult::fail(400, "invalid_episode", "Movies do not have episodes.");
  }
  if (!url.valid) return OwnerResult::fail(400, "invalid_url", "Enter a URL.");
  const auto check = check_media_url(url.value, config_.media_allowed_origins);
  if (!check.ok) return OwnerResult::fail(400, "invalid_url", check.error);
  std::string source_type = type.valid ? type.value : "";
  if (source_type.empty() || source_type == "auto") {
    std::string path = url.value.substr(0, url.value.find_first_of("?#"));
    std::transform(path.begin(), path.end(), path.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (path.size() > 5 && path.compare(path.size() - 5, 5, ".m3u8") == 0) source_type = "hls";
    else if (path.size() > 4 && (path.compare(path.size() - 4, 4, ".mp4") == 0 || path.compare(path.size() - 4, 4, ".m4v") == 0)) {
      source_type = "mp4";
    } else {
      return OwnerResult::fail(400, "unknown_type", "Choose HLS or MP4: the URL does not end in .m3u8 or .mp4.");
    }
  }
  if (source_type != "hls" && source_type != "mp4") return OwnerResult::fail(400, "invalid_type", "Type must be hls or mp4.");
  if (auto e = check_label(label.value); !label.valid || !e.empty()) return OwnerResult::fail(400, "invalid_label", e);
  if (bad || (position && (*position < 0 || *position > 10000))) {
    return OwnerResult::fail(400, "invalid_position", "Position must be 0-10000.");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare(
        "INSERT INTO media_sources (title_id, episode_id, kind, path, origin, label, position)"
        " VALUES (?1, ?2, ?3, ?4, 'remote', ?5, ?6);")
      .bind(1, title_id.value)
      .bind(2, episode)
      .bind(3, source_type)
      .bind(4, url.value)
      .bind(5, label.value)
      .bind(6, position.value_or(10))
      .run();
  const auto id = db.last_insert_rowid();
  clear_playback_check(db, title_id.value, episode);
  touch_title(db, title_id.value, now);
  // Record the origin only: full URLs can carry signed access tokens.
  audit(db, actor, now, "source.added", title_id.value + (episode ? "/" + *episode : ""),
        source_type + " from " + check.origin + " (#" + std::to_string(id) + ")");
  tx.commit();
  return OwnerResult::ok(title_detail(db, title_id.value).body, 201);
}

OwnerResult OwnerCatalog::update_source(Database& db, std::int64_t id, const json& body, const AccessIdentity& actor) {
  std::string title_id;
  std::optional<std::string> source_episode;
  {
    auto q = db.prepare("SELECT title_id, episode_id FROM media_sources WHERE id = ?1;");
    q.bind(1, id);
    if (!q.step()) return OwnerResult::fail(404, "not_found", "Source not found.");
    title_id = q.text(0);
    if (!q.is_null(1)) source_episode = q.text(1);
  }
  const auto label = string_field(body, "label");
  bool bad = false;
  const auto position = int_field(body, "position", bad);
  if (label.present && (!label.valid || !check_label(label.value).empty())) {
    return OwnerResult::fail(400, "invalid_label", "Label must be at most 60 characters.");
  }
  if (bad || (position && (*position < 0 || *position > 10000))) {
    return OwnerResult::fail(400, "invalid_position", "Position must be 0-10000.");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  if (label.present) db.prepare("UPDATE media_sources SET label = ?1 WHERE id = ?2;").bind(1, label.value).bind(2, id).run();
  if (position) {
    db.prepare("UPDATE media_sources SET position = ?1 WHERE id = ?2;").bind(1, *position).bind(2, id).run();
    clear_playback_check(db, title_id, source_episode);  // A different source may now play first.
  }
  touch_title(db, title_id, now);
  audit(db, actor, now, "source.updated", title_id, "#" + std::to_string(id));
  tx.commit();
  return title_detail(db, title_id);
}

OwnerResult OwnerCatalog::delete_source(Database& db, std::int64_t id, const AccessIdentity& actor) {
  std::string title_id;
  std::optional<std::string> source_episode;
  {
    auto q = db.prepare("SELECT title_id, episode_id FROM media_sources WHERE id = ?1;");
    q.bind(1, id);
    if (!q.step()) return OwnerResult::fail(404, "not_found", "Source not found.");
    title_id = q.text(0);
    if (!q.is_null(1)) source_episode = q.text(1);
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare("DELETE FROM media_sources WHERE id = ?1;").bind(1, id).run();
  clear_playback_check(db, title_id, source_episode);
  touch_title(db, title_id, now);
  audit(db, actor, now, "source.removed", title_id, "#" + std::to_string(id));
  tx.commit();
  return title_detail(db, title_id);
}

OwnerResult OwnerCatalog::upload_caption(Database& db, const std::string& title_id,
                                         const std::optional<std::string>& episode_id, const std::string& language,
                                         const std::string& label, bool make_default, const std::string& body,
                                         const AccessIdentity& actor) {
  std::string kind;
  if (!is_valid_slug(title_id) || !title_exists(db, title_id, &kind)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (kind == "series") {
    if (!episode_id || !is_valid_slug(*episode_id) || episode_title(db, *episode_id) != title_id) {
      return OwnerResult::fail(400, "invalid_episode", "Choose an episode of this series.");
    }
  } else if (episode_id) {
    return OwnerResult::fail(400, "invalid_episode", "Movies do not have episodes.");
  }
  if (!valid_language(language)) return OwnerResult::fail(400, "invalid_language", "Language must look like en or en-US.");
  if (label.empty() || !check_label(label).empty()) return OwnerResult::fail(400, "invalid_label", "Label must be 1 to 60 characters.");
  if (body.empty() || body.size() > kMaxCaptionBytes) {
    return OwnerResult::fail(413, "invalid_size", "Caption files must be between 1 byte and 2 MiB.");
  }
  if (!valid_utf8(body) || body.find('\0') != std::string::npos) {
    return OwnerResult::fail(400, "invalid_encoding", "Caption files must be UTF-8 text.");
  }
  std::string vtt;
  if (looks_like_vtt(body)) vtt = body;
  else if (body.find("-->") != std::string::npos) vtt = srt_to_vtt(body);
  else return OwnerResult::fail(400, "invalid_caption", "Upload a WebVTT (.vtt) or SubRip (.srt) file.");

  const std::string file_name = "captions-upload-" + hex(random_bytes(6)) + ".vtt";
  const std::string relative = "library/" + title_id + (episode_id ? "/" + *episode_id : "") + "/" + file_name;
  if (!write_file(config_.media_root / relative, vtt)) {
    return OwnerResult::fail(500, "write_failed", "The caption file could not be saved.");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  if (make_default) {
    auto clear = db.prepare(std::string("UPDATE caption_tracks SET is_default = 0 WHERE title_id = ?1 AND ") +
                            (episode_id ? "episode_id = ?2;" : "episode_id IS NULL;"));
    clear.bind(1, title_id);
    if (episode_id) clear.bind(2, *episode_id);
    clear.run();
  }
  db.prepare(
        "INSERT INTO caption_tracks (title_id, episode_id, language, label, path, is_default, origin)"
        " VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'upload');")
      .bind(1, title_id)
      .bind(2, episode_id)
      .bind(3, language)
      .bind(4, label)
      .bind(5, relative)
      .bind(6, make_default ? 1 : 0)
      .run();
  touch_title(db, title_id, now);
  audit(db, actor, now, "caption.uploaded", title_id + (episode_id ? "/" + *episode_id : ""), language + " " + label);
  tx.commit();
  return OwnerResult::ok(title_detail(db, title_id).body, 201);
}

OwnerResult OwnerCatalog::delete_caption(Database& db, std::int64_t id, const AccessIdentity& actor) {
  std::string title_id;
  {
    auto q = db.prepare("SELECT title_id FROM caption_tracks WHERE id = ?1;");
    q.bind(1, id);
    if (!q.step()) return OwnerResult::fail(404, "not_found", "Caption track not found.");
    title_id = q.text(0);
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare("DELETE FROM caption_tracks WHERE id = ?1;").bind(1, id).run();
  touch_title(db, title_id, now);
  audit(db, actor, now, "caption.removed", title_id, "#" + std::to_string(id));
  tx.commit();
  return title_detail(db, title_id);
}

namespace {

// The owner's own artwork choice: recorded as owner-supplied and locked, so a sync never
// replaces it (the owner can unlock it in the Content Library).
void record_owner_artwork(Database& db, const std::string& title_id, const std::string& kind, const std::string& provider,
                          const std::string& url, std::int64_t now) {
  db.prepare(
        "INSERT INTO artwork (title_id, episode_id, kind, status, provider, source_url, reuse_status, locked, updated_at)"
        " VALUES (?1, '', ?2, 'owner', ?3, ?4, 'owner_supplied', 1, ?5)"
        " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET status = 'owner', provider = excluded.provider,"
        " source_url = excluded.source_url, attribution = '', reuse_status = 'owner_supplied', content_hash = '',"
        " width = NULL, height = NULL, locked = 1, detail = '', updated_at = excluded.updated_at;")
      .bind(1, title_id)
      .bind(2, kind)
      .bind(3, provider)
      .bind(4, url)
      .bind(5, now)
      .run();
}

}  // namespace

OwnerResult OwnerCatalog::set_links(Database& db, const std::string& title_id, const json& body, const AccessIdentity& actor) {
  if (!is_valid_slug(title_id) || !title_exists(db, title_id)) return OwnerResult::fail(404, "not_found", "Title not found.");
  std::string kind;
  {
    auto q = db.prepare("SELECT kind, external_key, source_page_url FROM titles WHERE id = ?1;");
    q.bind(1, title_id);
    q.step();
    kind = q.text(0);
  }
  std::optional<std::string> key, page;
  if (body.contains("externalKey")) {
    if (!body["externalKey"].is_string()) return OwnerResult::fail(400, "invalid_key", "The stable ID must be text.");
    key = body["externalKey"].get<std::string>();
    if (!key->empty()) {
      const auto ref = tmdb_ref(*key);
      if (!ref) return OwnerResult::fail(400, "invalid_key", "Use a TMDB ID such as tmdb:movie:603 or tmdb:series:1396.");
      if ((ref->first == "movie") != (kind == "movie")) {
        return OwnerResult::fail(400, "invalid_key", "This title is a " + kind + "; use tmdb:" + (kind == "movie" ? "movie" : "series") + ":<id>.");
      }
      auto dup = db.prepare("SELECT id FROM titles WHERE external_key = ?1 AND id <> ?2;");
      dup.bind(1, *key).bind(2, title_id);
      if (dup.step()) return OwnerResult::fail(409, "duplicate_key", "Another title (" + dup.text(0) + ") already has this stable ID.");
    }
  }
  if (body.contains("sourcePageUrl")) {
    if (!body["sourcePageUrl"].is_string()) return OwnerResult::fail(400, "invalid_url", "The source page must be a URL.");
    page = body["sourcePageUrl"].get<std::string>();
    if (!page->empty() && (page->size() > 2048 || page->rfind("https://", 0) != 0)) {
      return OwnerResult::fail(400, "invalid_url", "The source page must be an https:// address.");
    }
  }
  if (!key && !page) return OwnerResult::fail(400, "nothing_to_change", "Send externalKey or sourcePageUrl.");
  const auto now = now_ms();
  Transaction tx(db);
  if (key) {
    db.prepare("UPDATE titles SET external_key = ?2, updated_at = ?3 WHERE id = ?1;").bind(1, title_id).bind(2, *key).bind(3, now).run();
    // A corrected match: provider artwork that is not locked is looked up again.
    db.prepare("UPDATE artwork SET status = 'placeholder', detail = 'Match changed; artwork is refreshed at the next run.'"
               " WHERE title_id = ?1 AND locked = 0 AND status IN ('provider', 'review', 'failed');")
        .bind(1, title_id)
        .run();
    audit(db, actor, now, "title.match_changed", title_id, key->empty() ? "cleared" : *key);
  }
  if (page) {
    db.prepare("UPDATE titles SET source_page_url = ?2, updated_at = ?3 WHERE id = ?1;").bind(1, title_id).bind(2, *page).bind(3, now).run();
    audit(db, actor, now, "title.source_page_changed", title_id, page->empty() ? "cleared" : "set");
  }
  tx.commit();
  return title_detail(db, title_id);
}

OwnerResult OwnerCatalog::set_artwork_lock(Database& db, const std::string& title_id, const std::string& kind,
                                           const std::string& episode_id, bool locked, const AccessIdentity& actor) {
  if (!is_valid_slug(title_id) || !title_exists(db, title_id)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (kind != "poster" && kind != "backdrop" && kind != "episode_still") {
    return OwnerResult::fail(400, "invalid_kind", "Artwork must be poster, backdrop or episode_still.");
  }
  if ((kind == "episode_still") == episode_id.empty()) {
    return OwnerResult::fail(400, "invalid_kind", "Episode stills need an episode; posters and backdrops do not.");
  }
  if (!episode_id.empty()) {
    auto e = db.prepare("SELECT 1 FROM episodes WHERE id = ?1 AND title_id = ?2;");
    e.bind(1, episode_id).bind(2, title_id);
    if (!e.step()) return OwnerResult::fail(404, "not_found", "That episode is not part of this title.");
  }
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare(
        "INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, locked, detail, updated_at)"
        " VALUES (?1, ?2, ?3, 'placeholder', '', 'not_authorized', ?4, '', ?5)"
        " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET locked = excluded.locked, updated_at = excluded.updated_at;")
      .bind(1, title_id)
      .bind(2, episode_id)
      .bind(3, kind)
      .bind(4, locked ? 1 : 0)
      .bind(5, now)
      .run();
  audit(db, actor, now, locked ? "artwork.locked" : "artwork.unlocked", title_id, episode_id.empty() ? kind : episode_id);
  tx.commit();
  return title_detail(db, title_id);
}

OwnerResult OwnerCatalog::upload_artwork(Database& db, const std::string& title_id, const std::string& kind,
                                         const std::string& body, const AccessIdentity& actor) {
  if (!is_valid_slug(title_id) || !title_exists(db, title_id)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (kind != "poster" && kind != "backdrop") return OwnerResult::fail(400, "invalid_kind", "Artwork must be poster or backdrop.");
  if (body.empty() || body.size() > kMaxArtworkBytes) {
    return OwnerResult::fail(413, "invalid_size", "Artwork must be between 1 byte and 10 MiB.");
  }
  const std::string type = image_type(body);
  if (type.empty()) return OwnerResult::fail(400, "invalid_image", "Upload a JPEG or PNG image.");
  if (!program_available("ffmpeg")) return OwnerResult::fail(503, "ffmpeg_missing", "FFmpeg is required on the server to resize artwork.");
  const fs::path dir = config_.media_root / "library" / title_id;
  const fs::path source = dir / (kind + "-upload." + type);
  if (!write_file(source, body)) return OwnerResult::fail(500, "write_failed", "The image could not be saved.");
  try {
    if (kind == "poster") make_renditions(source, dir / "poster", kPosterWidths, std::size(kPosterWidths), 1.5, true);
    else make_renditions(source, dir / "backdrop", kBackdropWidths, std::size(kBackdropWidths), 9.0 / 16.0, true);
  } catch (const std::exception&) {
    return OwnerResult::fail(400, "invalid_image", "The image could not be read. Upload a valid JPEG or PNG file.");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare(std::string("UPDATE titles SET ") + (kind == "poster" ? "poster_mode = 'library', poster_url = ''"
                                                                     : "backdrop_mode = 'library', backdrop_url = ''") +
             ", artwork_version = artwork_version + 1, updated_at = ?1 WHERE id = ?2;")
      .bind(1, now)
      .bind(2, title_id)
      .run();
  record_owner_artwork(db, title_id, kind, "Owner upload", "", now);
  audit(db, actor, now, "artwork.uploaded", title_id, kind);
  tx.commit();
  return title_detail(db, title_id);
}

OwnerResult OwnerCatalog::set_artwork(Database& db, const std::string& title_id, const std::string& kind, const json& body,
                                      const AccessIdentity& actor) {
  if (!is_valid_slug(title_id) || !title_exists(db, title_id)) return OwnerResult::fail(404, "not_found", "Title not found.");
  if (kind != "poster" && kind != "backdrop") return OwnerResult::fail(400, "invalid_kind", "Artwork must be poster or backdrop.");
  const auto mode = string_field(body, "mode");
  const auto url = string_field(body, "url");
  std::string stored_url;
  std::string detail = kind;
  if (mode.value == "remote") {
    const auto check = check_media_url(url.value, config_.media_allowed_origins);
    if (!url.valid || !check.ok) return OwnerResult::fail(400, "invalid_url", url.valid ? check.error : "Enter a URL.");
    stored_url = url.value;
    detail += " from " + check.origin;
  } else if (mode.value != "none") {
    return OwnerResult::fail(400, "invalid_mode", "Mode must be remote or none (upload a file for library artwork).");
  }
  const std::int64_t now = now_ms();
  Transaction tx(db);
  // Only the two fixed column pairs below can ever be named in this SQL.
  const std::string columns = kind == "poster" ? "poster_mode = ?1, poster_url = ?2" : "backdrop_mode = ?1, backdrop_url = ?2";
  db.prepare("UPDATE titles SET " + columns + ", artwork_version = artwork_version + 1, updated_at = ?3 WHERE id = ?4;")
      .bind(1, mode.value)
      .bind(2, stored_url)
      .bind(3, now)
      .bind(4, title_id)
      .run();
  if (mode.value == "none") {
    // Removed by the owner: the branded placeholder stays, and syncs do not refill it.
    db.prepare(
          "INSERT INTO artwork (title_id, episode_id, kind, status, provider, reuse_status, locked, detail, updated_at)"
          " VALUES (?1, '', ?2, 'placeholder', '', 'owner_supplied', 1, 'Removed by the owner.', ?3)"
          " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET status = 'placeholder', provider = '', source_url = '',"
          " attribution = '', reuse_status = 'owner_supplied', content_hash = '', locked = 1,"
          " detail = 'Removed by the owner.', updated_at = excluded.updated_at;")
        .bind(1, title_id)
        .bind(2, kind)
        .bind(3, now)
        .run();
  } else {
    record_owner_artwork(db, title_id, kind, "Owner link", stored_url, now);
  }
  audit(db, actor, now, mode.value == "none" ? "artwork.removed" : "artwork.linked", title_id, detail);
  tx.commit();
  return title_detail(db, title_id);
}

}  // namespace milf
