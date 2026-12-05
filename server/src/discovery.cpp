#include "discovery.hpp"

#include "artwork.hpp"

#include <algorithm>
#include <cctype>
#include <map>
#include <set>
#include <sstream>
#include <thread>

#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

#include <httplib.h>

#include "audit.hpp"
#include "logger.hpp"
#include "publication.hpp"
#include "security.hpp"

namespace milf {
namespace {
using nlohmann::json;

constexpr size_t kMaxPageBytes = 8 * 1024 * 1024;
constexpr int kMaxCsvRows = 5000;
constexpr double kMaxInvalidShare = 0.2;
constexpr std::int64_t kSuspiciousMinimum = 20;

std::string trim(const std::string& s) {
  const auto b = s.find_first_not_of(" \t\r\n");
  if (b == std::string::npos) return {};
  return s.substr(b, s.find_last_not_of(" \t\r\n") - b + 1);
}

bool has_control_chars(const std::string& s) {
  for (const unsigned char c : s) {
    if (c < 0x20 || c == 0x7f) return true;
  }
  return false;
}

std::string lower(std::string s) {
  for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

bool ends_with(const std::string& s, const std::string& suffix) {
  return s.size() >= suffix.size() && s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

// Folds common Latin accents (including Croatian č ć đ š ž) to ASCII.
const char* fold_codepoint(unsigned cp) {
  if (cp >= 0xC0 && cp <= 0xC5) return "a";
  if (cp >= 0xE0 && cp <= 0xE5) return "a";
  if (cp == 0xC6 || cp == 0xE6) return "ae";
  if (cp == 0xC7 || cp == 0xE7 || (cp >= 0x106 && cp <= 0x10D)) return "c";
  if (cp == 0x110 || cp == 0x111 || cp == 0x10E || cp == 0x10F) return "d";
  if ((cp >= 0xC8 && cp <= 0xCB) || (cp >= 0xE8 && cp <= 0xEB) || (cp >= 0x112 && cp <= 0x11B)) return "e";
  if ((cp >= 0xCC && cp <= 0xCF) || (cp >= 0xEC && cp <= 0xEF) || (cp >= 0x128 && cp <= 0x131)) return "i";
  if (cp == 0xD1 || cp == 0xF1 || (cp >= 0x143 && cp <= 0x148)) return "n";
  if ((cp >= 0xD2 && cp <= 0xD6) || cp == 0xD8 || (cp >= 0xF2 && cp <= 0xF6) || cp == 0xF8 ||
      (cp >= 0x14C && cp <= 0x151))
    return "o";
  if (cp == 0x152 || cp == 0x153) return "oe";
  if (cp >= 0x15A && cp <= 0x161) return "s";
  if (cp == 0xDF) return "ss";
  if ((cp >= 0xD9 && cp <= 0xDC) || (cp >= 0xF9 && cp <= 0xFC) || (cp >= 0x168 && cp <= 0x173)) return "u";
  if (cp == 0xDD || cp == 0xFD || cp == 0xFF) return "y";
  if (cp >= 0x179 && cp <= 0x17E) return "z";
  if (cp == 0x2019 || cp == 0x2018) return "";  // Curly apostrophes vanish like ASCII ones.
  return nullptr;
}


json opt_i64(Statement& q, int col) { return q.is_null(col) ? json(nullptr) : json(q.int64(col)); }
json opt_text(Statement& q, int col) { return q.is_null(col) ? json(nullptr) : json(q.text(col)); }

std::string slugify(const std::string& text) {
  std::string out;
  for (const char c : normalize_title(text)) {
    if (std::isalnum(static_cast<unsigned char>(c))) {
      out += c;
    } else if (!out.empty() && out.back() != '-') {
      out += '-';
    }
  }
  while (!out.empty() && out.back() == '-') out.pop_back();
  if (out.size() > 60) out.resize(60);
  while (!out.empty() && out.back() == '-') out.pop_back();
  return out.empty() ? "title" : out;
}

// ---- Row validation (shared by the JSON feed and CSV import) -------------------
struct RawRow {
  std::string id, type, title, year, release_date, url, series_id, series_title, season, episode, episode_title;
};

std::optional<int> parse_int(const std::string& s, bool& bad) {
  const auto t = trim(s);
  if (t.empty()) return std::nullopt;
  for (const char c : t) {
    if (!std::isdigit(static_cast<unsigned char>(c))) {
      bad = true;
      return std::nullopt;
    }
  }
  if (t.size() > 6) {
    bad = true;
    return std::nullopt;
  }
  return std::stoi(t);
}

bool valid_date(const std::string& d) {
  if (d.size() != 10 || d[4] != '-' || d[7] != '-') return false;
  for (const int i : {0, 1, 2, 3, 5, 6, 8, 9}) {
    if (!std::isdigit(static_cast<unsigned char>(d[i]))) return false;
  }
  const int month = std::stoi(d.substr(5, 2));
  const int day = std::stoi(d.substr(8, 2));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

// "tmdb:movie:603" style IDs name their own namespace: the key is the ID itself, so the
// same title keeps one key whether it arrives by CSV, feed or collector. Plain IDs stay
// scoped to the channel they came from ("csv:42", "feed:42").
bool namespaced_id(const std::string& id) {
  const auto colon = id.find(':');
  if (colon == std::string::npos || colon == 0 || colon + 1 >= id.size() || colon > 20) return false;
  for (size_t i = 0; i < colon; ++i) {
    const unsigned char c = static_cast<unsigned char>(id[i]);
    if (!std::islower(c) && !std::isdigit(c) && c != '-' && c != '_') return false;
  }
  return true;
}

std::string scoped_key(const std::string& channel, const std::string& id) {
  return namespaced_id(id) ? id : channel + ":" + id;
}

std::string fallback_key(const std::string& kind, const std::string& title, const std::optional<int>& year) {
  return "fb:" + kind + ":" + normalize_title(title) + ":" + (year ? std::to_string(*year) : "");
}

std::optional<DiscoveryEntry> make_entry(const RawRow& row, const std::string& channel, std::string& error) {
  DiscoveryEntry e;
  e.kind = lower(trim(row.type));
  if (e.kind == "tv" || e.kind == "show" || e.kind == "tv_show") e.kind = "series";
  if (e.kind != "movie" && e.kind != "series" && e.kind != "episode") {
    error = "type must be movie, series or episode";
    return std::nullopt;
  }
  const auto id = trim(row.id);
  if (id.size() > 120 || has_control_chars(id)) {
    error = "id must be at most 120 characters";
    return std::nullopt;
  }
  bool bad = false;
  e.year = parse_int(row.year, bad);
  if (bad || (e.year && (*e.year < 1888 || *e.year > 2100))) {
    error = "year must be 1888-2100";
    return std::nullopt;
  }
  const auto date = trim(row.release_date);
  if (!date.empty()) {
    const auto day = date.substr(0, 10);  // Accept full ISO timestamps; keep the date.
    if (!valid_date(day)) {
      error = "releaseDate must be YYYY-MM-DD";
      return std::nullopt;
    }
    e.release_date = day;
  }
  e.source_url = clean_listing_url(trim(row.url));
  const auto title = trim(row.title);
  if (e.kind == "episode") {
    e.series_title = trim(row.series_title);
    e.episode_title = trim(row.episode_title);
    if (e.episode_title.empty() && !row.series_title.empty()) e.episode_title = title;
    if (e.series_title.empty()) e.series_title = title;  // Some listings put the show name in title.
    if (e.series_title.empty() || e.series_title.size() > 200 || has_control_chars(e.series_title)) {
      error = "episodes need a series title (1-200 characters)";
      return std::nullopt;
    }
    if (e.episode_title.size() > 200 || has_control_chars(e.episode_title)) {
      error = "episodeTitle must be at most 200 characters";
      return std::nullopt;
    }
    e.season = parse_int(row.season, bad);
    e.episode = parse_int(row.episode, bad);
    if (bad || !e.season || !e.episode || *e.season < 1 || *e.season > 999 || *e.episode < 1 || *e.episode > 9999) {
      error = "episodes need season (1-999) and episode (1-9999) numbers";
      return std::nullopt;
    }
    e.title = e.series_title;
    const auto series_id = trim(row.series_id);
    e.series_key = !series_id.empty() ? scoped_key(channel, series_id) : fallback_key("series", e.series_title, std::nullopt);
    e.source_key = !id.empty() ? scoped_key(channel, id)
                               : "fb:episode:" + normalize_title(e.series_title) + ":" + std::to_string(*e.season) +
                                     ":" + std::to_string(*e.episode);
  } else {
    if (title.empty() || title.size() > 200 || has_control_chars(title)) {
      error = "title must be 1-200 characters";
      return std::nullopt;
    }
    e.title = title;
    e.source_key = !id.empty() ? scoped_key(channel, id) : fallback_key(e.kind, title, e.year);
  }
  if (normalize_title(e.title).empty()) {
    error = "title has no letters or digits";
    return std::nullopt;
  }
  return e;
}

std::string json_scalar(const json& v) {
  if (v.is_string()) return v.get<std::string>();
  if (v.is_number_integer()) return std::to_string(v.get<std::int64_t>());
  return {};
}

// ---- Matching -----------------------------------------------------------------
struct CatalogTitle {
  std::string id, kind, name, norm;
  std::optional<int> year;
  std::string external_key;  // stable ID (tmdb:movie:603), or empty
};

// Titles matched or drafted from a candidate keep its stable ID and listing page, unless
// they already have one. Stable IDs, not names, are what artwork is looked up by.
void link_titles(Database& db) {
  db.exec(
      "UPDATE titles SET external_key = (SELECT d.source_key FROM discovery_items d"
      "   WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id"
      "     AND d.source_key NOT LIKE 'fb:%' ORDER BY d.id LIMIT 1)"
      " WHERE external_key = '' AND EXISTS (SELECT 1 FROM discovery_items d"
      "   WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id"
      "     AND d.source_key NOT LIKE 'fb:%');"
      "UPDATE titles SET source_page_url = (SELECT d.source_url FROM discovery_items d"
      "   WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id"
      "     AND d.source_url <> '' ORDER BY d.id LIMIT 1)"
      " WHERE source_page_url = '' AND EXISTS (SELECT 1 FROM discovery_items d"
      "   WHERE d.kind = titles.kind AND COALESCE(d.draft_title_id, d.matched_title_id) = titles.id AND d.source_url <> '');");
}

struct KnownItem {
  std::int64_t id = 0;
  std::string kind, source_key, norm, series_key, series_norm, status;
  std::optional<int> year, season, episode;
  std::string title_ref;  // matched or draft catalog title, if any
};

struct Classification {
  std::string status;
  std::string reason;
  std::optional<std::int64_t> duplicate_of;
  std::optional<std::string> matched_title_id;
  std::optional<std::string> matched_episode_id;
};

std::string describe(const CatalogTitle& t) {
  return t.name + (t.year ? " (" + std::to_string(*t.year) + ")" : "") + " [" + t.id + "]";
}

class Matcher {
 public:
  explicit Matcher(Database& db) : db_(db) {
    auto q = db.prepare("SELECT id, kind, name, year, external_key FROM titles;");
    while (q.step()) {
      CatalogTitle t{q.text(0), q.text(1), q.text(2), normalize_title(q.text(2)), std::nullopt, q.text(4)};
      if (!q.is_null(3)) t.year = static_cast<int>(q.int64(3));
      titles_.push_back(std::move(t));
    }
    auto d = db.prepare(
        "SELECT id, kind, source_key, title, year, series_key, series_title, season, episode, status,"
        " COALESCE(draft_title_id, matched_title_id, '') FROM discovery_items;");
    while (d.step()) {
      KnownItem k;
      k.id = d.int64(0);
      k.kind = d.text(1);
      k.source_key = d.text(2);
      k.norm = normalize_title(d.text(3));
      if (!d.is_null(4)) k.year = static_cast<int>(d.int64(4));
      k.series_key = d.text(5);
      k.series_norm = normalize_title(d.text(6));
      if (!d.is_null(7)) k.season = static_cast<int>(d.int64(7));
      if (!d.is_null(8)) k.episode = static_cast<int>(d.int64(8));
      k.status = d.text(9);
      k.title_ref = d.text(10);
      by_key_[k.source_key] = items_.size();
      items_.push_back(std::move(k));
    }
  }

  const KnownItem* known(const std::string& key) const {
    auto it = by_key_.find(key);
    return it == by_key_.end() ? nullptr : &items_[it->second];
  }

  void remember(const DiscoveryEntry& e, std::int64_t id, const std::string& status, const std::string& title_ref) {
    KnownItem k{id, e.kind, e.source_key, normalize_title(e.title), e.series_key, normalize_title(e.series_title),
                status, e.year, e.season, e.episode, title_ref};
    by_key_[k.source_key] = items_.size();
    items_.push_back(std::move(k));
  }

  Classification classify(const DiscoveryEntry& e) const {
    return e.kind == "episode" ? classify_episode(e) : classify_title(e);
  }

 private:
  Classification classify_title(const DiscoveryEntry& e) const {
    const auto norm = normalize_title(e.title);
    Classification c;
    // 1. The stable ID decides when the catalog title has one.
    for (const auto& t : titles_) {
      if (!t.external_key.empty() && t.external_key == e.source_key && t.kind == e.kind) {
        c.status = "in_catalog";
        c.matched_title_id = t.id;
        return c;
      }
    }
    // 2. Otherwise title, year and type. A catalog title with a different stable ID is a
    //    different work (a remake, or another film of the same name).
    std::vector<const CatalogTitle*> exact, near, other_id;
    for (const auto& t : titles_) {
      if (t.norm != norm) continue;
      if (!t.external_key.empty() && t.external_key.rfind("fb:", 0) != 0 && namespaced_id(e.source_key)) {
        if (t.kind == e.kind && e.year && t.year == e.year) other_id.push_back(&t);
        continue;
      }
      const bool same_kind = t.kind == e.kind;
      if (same_kind && e.year && t.year == e.year) {
        exact.push_back(&t);
      } else if (same_kind || (e.year && t.year == e.year)) {
        // Missing year, a year one off (release vs. festival year), or movie vs. series.
        if (!e.year || !t.year || std::abs(*t.year - *e.year) <= 1) near.push_back(&t);
      }
    }
    if (exact.size() == 1) {
      c.status = "in_catalog";
      c.matched_title_id = exact.front()->id;
      return c;
    }
    if (exact.empty() && !other_id.empty()) {
      c.status = "needs_review";
      c.reason = "Same title and year as " + describe(*other_id.front()) + ", which has a different stable ID (" +
                 other_id.front()->external_key + ").";
      return c;
    }
    if (exact.size() > 1) {
      c.status = "needs_review";
      c.reason = "Several catalog titles match: ";
      for (size_t i = 0; i < exact.size(); ++i) c.reason += (i ? ", " : "") + describe(*exact[i]);
      c.reason += ".";
      return c;
    }
    for (const auto& k : items_) {
      if (k.kind == e.kind && k.norm == norm && k.year == e.year && k.source_key != e.source_key) {
        c.status = "duplicate";
        c.duplicate_of = k.id;
        c.reason = "Same title and year as candidate #" + std::to_string(k.id) + ".";
        return c;
      }
    }
    if (!near.empty()) {
      c.status = "needs_review";
      c.reason = "Possible match in the catalog: ";
      for (size_t i = 0; i < near.size() && i < 4; ++i) c.reason += (i ? ", " : "") + describe(*near[i]);
      c.reason += e.year ? "." : ". The listing has no year.";
      return c;
    }
    for (const auto& k : items_) {
      if (k.kind == e.kind && k.norm == norm && k.source_key != e.source_key &&
          (!k.year || !e.year || std::abs(*k.year - *e.year) <= 1)) {
        c.status = "needs_review";
        c.reason = "Possible duplicate of candidate #" + std::to_string(k.id) + " (different or missing year).";
        return c;
      }
    }
    c.status = "new";
    return c;
  }

  Classification classify_episode(const DiscoveryEntry& e) const {
    Classification c;
    const auto series_norm = normalize_title(e.series_title);
    // 1. Resolve the series: by its listing key, then by name in the catalog, then by
    //    name among candidates.
    std::optional<std::string> series_id;
    bool series_in_listing = false;
    if (const auto* s = known(e.series_key); s && s->kind == "series") {
      series_in_listing = true;
      if (!s->title_ref.empty()) series_id = s->title_ref;
    }
    if (!series_id) {
      for (const auto& t : titles_) {
        if (t.kind == "series" && !t.external_key.empty() && t.external_key == e.series_key) series_id = t.id;
      }
    }
    if (!series_id) {
      std::vector<const CatalogTitle*> found;
      for (const auto& t : titles_) {
        if (t.kind == "series" && t.norm == series_norm &&
            (t.external_key.empty() || t.external_key == e.series_key || !namespaced_id(e.series_key))) {
          found.push_back(&t);
        }
      }
      if (found.size() > 1) {
        c.status = "needs_review";
        c.reason = "Several series in the catalog are named \"" + e.series_title + "\".";
        return c;
      }
      if (found.size() == 1) series_id = found.front()->id;
    }
    if (!series_id && !series_in_listing) {
      for (const auto& k : items_) {
        if (k.kind == "series" && k.norm == series_norm) {
          series_in_listing = true;
          if (!k.title_ref.empty()) series_id = k.title_ref;
          break;
        }
      }
    }
    // 2. Already in the catalog?
    if (series_id) {
      auto q = db_.prepare("SELECT id FROM episodes WHERE title_id = ?1 AND season_number = ?2 AND episode_number = ?3;");
      q.bind(1, *series_id).bind(2, *e.season).bind(3, *e.episode);
      if (q.step()) {
        c.status = "in_catalog";
        c.matched_title_id = series_id;
        c.matched_episode_id = q.text(0);
        return c;
      }
    }
    // 3. Already a candidate under another key?
    for (const auto& k : items_) {
      if (k.kind == "episode" && k.series_norm == series_norm && k.season == e.season && k.episode == e.episode &&
          k.source_key != e.source_key) {
        c.status = "duplicate";
        c.duplicate_of = k.id;
        c.reason = "Same series, season and episode as candidate #" + std::to_string(k.id) + ".";
        return c;
      }
    }
    c.matched_title_id = series_id;
    if (!series_id && !series_in_listing) {
      c.status = "needs_review";
      c.reason = "Series \"" + e.series_title + "\" is not in the catalog or the listing yet.";
      return c;
    }
    c.status = "new";
    return c;
  }

  Database& db_;
  std::vector<CatalogTitle> titles_;
  std::vector<KnownItem> items_;
  std::map<std::string, size_t> by_key_;
};

bool field_edited(const std::string& edited, const std::string& field) {
  std::stringstream ss(edited);
  std::string part;
  while (std::getline(ss, part, ',')) {
    if (part == field) return true;
  }
  return false;
}

json item_json(Statement& q, bool owner) {
  // Column order: see kItemColumns.
  json j{{"id", q.int64(0)},
         {"kind", q.text(2)},
         {"title", q.text(3)},
         {"year", opt_i64(q, 4)},
         {"seriesTitle", q.text(6)},
         {"season", opt_i64(q, 7)},
         {"episode", opt_i64(q, 8)},
         {"episodeTitle", q.text(9)},
         {"releaseDate", q.text(11)},
         {"firstSeenAt", q.int64(12)},
         {"lastSeenAt", q.int64(13)},
         {"status", q.text(14)},
         {"reviewReason", q.text(15)},
         {"flagCount", q.int64(23)}};
  if (owner) {
    j["channel"] = q.text(1);
    j["seriesKey"] = q.text(5);
    j["sourceUrl"] = q.text(10);
    j["duplicateOf"] = opt_i64(q, 16);
    j["matchedTitleId"] = opt_text(q, 17);
    j["matchedEpisodeId"] = opt_text(q, 18);
    j["draftTitleId"] = opt_text(q, 19);
    j["draftEpisodeId"] = opt_text(q, 20);
    std::vector<std::string> edited;
    std::stringstream ss(q.text(21));
    std::string part;
    while (std::getline(ss, part, ',')) {
      if (!part.empty()) edited.push_back(part);
    }
    j["editedFields"] = edited;
    j["ownerNote"] = q.text(22);
    j["sourceKey"] = q.text(24);
    j["updatedAt"] = q.int64(25);
  }
  return j;
}

constexpr const char* kItemColumns =
    "id, channel, kind, title, year, series_key, series_title, season, episode, episode_title, source_url,"
    " release_date, first_seen_at, last_seen_at, status, review_reason, duplicate_of, matched_title_id,"
    " matched_episode_id, draft_title_id, draft_episode_id, edited_fields, owner_note, flag_count, source_key,"
    " updated_at";

std::string role_label(Role role) { return role_name(role); }

void audit_actor(Database& db, const AccessIdentity& actor, std::int64_t now, const std::string& action,
                 const std::string& target, const std::string& detail = "") {
  record_audit(db, now, role_label(actor.role), actor.audit_id, action, target, detail);
}

}  // namespace

// ---- Public helpers -------------------------------------------------------------

std::string normalize_title(const std::string& title) {
  std::string folded;
  for (size_t i = 0; i < title.size();) {
    const unsigned char c = static_cast<unsigned char>(title[i]);
    if (c < 0x80) {
      if (c == '&') {
        folded += " and ";
      } else if (c == '\'') {
        // Apostrophes join words: "Ocean's" -> "oceans".
      } else if (std::isalnum(c)) {
        folded += static_cast<char>(std::tolower(c));
      } else {
        folded += ' ';
      }
      ++i;
      continue;
    }
    unsigned cp = 0;
    size_t len = 1;
    if ((c & 0xE0) == 0xC0 && i + 1 < title.size()) {
      cp = ((c & 0x1F) << 6) | (static_cast<unsigned char>(title[i + 1]) & 0x3F);
      len = 2;
    } else if ((c & 0xF0) == 0xE0 && i + 2 < title.size()) {
      cp = ((c & 0x0F) << 12) | ((static_cast<unsigned char>(title[i + 1]) & 0x3F) << 6) |
           (static_cast<unsigned char>(title[i + 2]) & 0x3F);
      len = 3;
    } else if ((c & 0xF8) == 0xF0 && i + 3 < title.size()) {
      len = 4;
    }
    if (const char* f = fold_codepoint(cp)) {
      folded += f;
    } else {
      folded += title.substr(i, len);  // Other scripts compare as-is.
    }
    i += len;
  }
  // Collapse spaces and drop a leading article.
  std::stringstream ss(folded);
  std::vector<std::string> words;
  std::string word;
  while (ss >> word) words.push_back(word);
  if (words.size() > 1 && (words[0] == "the" || words[0] == "a" || words[0] == "an")) words.erase(words.begin());
  std::string out;
  for (const auto& w : words) out += (out.empty() ? "" : " ") + w;
  return out;
}

std::string clean_listing_url(const std::string& url) {
  const auto scheme_end = url.find("://");
  if (scheme_end == std::string::npos || url.size() > 2048 || has_control_chars(url)) return {};
  const auto scheme = lower(url.substr(0, scheme_end));
  if (scheme != "https" && scheme != "http") return {};
  auto rest = url.substr(scheme_end + 3);
  const auto cut = rest.find_first_of("?#");
  if (cut != std::string::npos) rest = rest.substr(0, cut);
  const auto slash = rest.find('/');
  auto host = slash == std::string::npos ? rest : rest.substr(0, slash);
  const auto path = slash == std::string::npos ? std::string("/") : rest.substr(slash);
  if (host.empty() || host.find('@') != std::string::npos) return {};
  const auto lpath = lower(path);
  // Listing pages only: never a stream, media file or embedded player.
  for (const char* ext : {".m3u8", ".mp4", ".m4v", ".ts", ".mpd", ".webm", ".mkv", ".mov", ".m4s", ".vtt", ".srt"}) {
    if (ends_with(lpath, ext)) return {};
  }
  if (lpath.find("/embed") != std::string::npos || lpath.find("/player") != std::string::npos ||
      lpath.find("/stream") != std::string::npos) {
    return {};
  }
  return scheme + "://" + lower(host) + path;
}

ParsedListing parse_feed_json(const std::string& body) {
  ParsedListing out;
  const auto doc = json::parse(body, nullptr, false);
  if (doc.is_discarded() || !doc.is_object() || !doc.contains("items") || !doc["items"].is_array()) {
    out.ok = false;
    out.error_code = "structure_changed";
    out.error_message = "The listing is not a JSON object with an \"items\" array. Nothing was changed.";
    return out;
  }
  for (const auto& item : doc["items"]) {
    ++out.rows;
    std::string error;
    if (!item.is_object()) {
      ++out.invalid_rows;
      continue;
    }
    RawRow r;
    auto str = [&](const char* key) { return item.contains(key) ? json_scalar(item[key]) : std::string(); };
    r.id = str("id");
    r.type = str("type");
    r.title = str("title");
    r.year = str("year");
    r.release_date = str("releaseDate");
    r.url = str("url");
    if (item.contains("series") && item["series"].is_object()) {
      const auto& s = item["series"];
      if (s.contains("id")) r.series_id = json_scalar(s["id"]);
      if (s.contains("title")) r.series_title = json_scalar(s["title"]);
    } else {
      r.series_id = str("seriesId");
      r.series_title = str("seriesTitle");
    }
    r.season = str("season");
    r.episode = str("episode");
    r.episode_title = str("episodeTitle");
    if (auto e = make_entry(r, "feed", error)) {
      out.entries.push_back(std::move(*e));
    } else {
      ++out.invalid_rows;
      if (out.row_errors.size() < 5) out.row_errors.push_back("Item " + std::to_string(out.rows) + ": " + error + ".");
    }
  }
  if (out.rows > 0 && out.invalid_rows > out.rows * kMaxInvalidShare) {
    out.ok = false;
    out.error_code = "structure_changed";
    out.error_message = std::to_string(out.invalid_rows) + " of " + std::to_string(out.rows) +
                        " listing items could not be read, so the format probably changed. Nothing was changed.";
    return out;
  }
  if (doc.contains("next") && doc["next"].is_string()) out.next_url = doc["next"].get<std::string>();
  // Optional "coverage" object: what the listing covered (shown in the Owner Panel).
  if (doc.contains("coverage") && doc["coverage"].is_object()) {
    auto text = doc["coverage"].dump(-1, ' ', false, json::error_handler_t::replace);
    if (text.size() <= 8192) out.coverage = std::move(text);
  }
  return out;
}

ParsedListing parse_discovery_csv(const std::string& input) {
  ParsedListing out;
  std::string body = input;
  if (body.rfind("\xEF\xBB\xBF", 0) == 0) body = body.substr(3);
  // RFC 4180 records: quoted fields may contain commas, quotes ("") and newlines.
  std::vector<std::vector<std::string>> records;
  std::vector<std::string> record;
  std::string field;
  bool quoted = false, any = false;
  for (size_t i = 0; i < body.size(); ++i) {
    const char c = body[i];
    if (quoted) {
      if (c == '"') {
        if (i + 1 < body.size() && body[i + 1] == '"') {
          field += '"';
          ++i;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c == '"' && field.empty()) {
      quoted = true;
      any = true;
    } else if (c == ',') {
      record.push_back(field);
      field.clear();
      any = true;
    } else if (c == '\n' || c == '\r') {
      if (c == '\r' && i + 1 < body.size() && body[i + 1] == '\n') ++i;
      if (any || !field.empty()) {
        record.push_back(field);
        records.push_back(record);
      }
      record.clear();
      field.clear();
      any = false;
    } else {
      field += c;
      any = true;
    }
    if (records.size() > static_cast<size_t>(kMaxCsvRows) + 1) break;
  }
  if (any || !field.empty()) {
    record.push_back(field);
    records.push_back(record);
  }
  if (quoted) {
    out.ok = false;
    out.error_code = "invalid_csv";
    out.error_message = "The CSV file ends inside a quoted field.";
    return out;
  }
  if (records.empty()) {
    out.ok = false;
    out.error_code = "empty_listing";
    out.error_message = "The CSV file is empty.";
    return out;
  }
  if (records.size() > static_cast<size_t>(kMaxCsvRows) + 1) {
    out.ok = false;
    out.error_code = "invalid_csv";
    out.error_message = "CSV imports are limited to 5,000 rows.";
    return out;
  }
  std::map<std::string, size_t> column;
  for (size_t i = 0; i < records[0].size(); ++i) {
    auto name = lower(trim(records[0][i]));
    for (auto& ch : name) {
      if (ch == ' ' || ch == '-') ch = '_';
    }
    column[name] = i;
  }
  if (!column.count("type") || (!column.count("title") && !column.count("series_title"))) {
    out.ok = false;
    out.error_code = "invalid_csv";
    out.error_message =
        "The first row must be a header with at least the columns type and title (or series_title) (see README, \"CSV import\").";
    return out;
  }
  auto get = [&](const std::vector<std::string>& rec, std::initializer_list<const char*> names) {
    for (const char* n : names) {
      if (auto it = column.find(n); it != column.end() && it->second < rec.size()) return trim(rec[it->second]);
    }
    return std::string();
  };
  for (size_t r = 1; r < records.size(); ++r) {
    ++out.rows;
    const auto& rec = records[r];
    RawRow row;
    row.id = get(rec, {"id"});
    row.type = get(rec, {"type"});
    row.title = get(rec, {"title"});
    row.year = get(rec, {"year"});
    row.release_date = get(rec, {"release_date", "releasedate"});
    row.url = get(rec, {"source_url", "url"});
    row.series_id = get(rec, {"series_id", "seriesid"});
    row.series_title = get(rec, {"series_title", "seriestitle", "series"});
    row.season = get(rec, {"season"});
    row.episode = get(rec, {"episode"});
    row.episode_title = get(rec, {"episode_title", "episodetitle"});
    std::string error;
    if (auto e = make_entry(row, "csv", error)) {
      out.entries.push_back(std::move(*e));
    } else {
      ++out.invalid_rows;
      if (out.row_errors.size() < 10) out.row_errors.push_back("Row " + std::to_string(r + 1) + ": " + error + ".");
    }
  }
  if (out.rows == 0) {
    out.ok = false;
    out.error_code = "empty_listing";
    out.error_message = "The CSV file has a header but no rows.";
  } else if (out.invalid_rows > out.rows * kMaxInvalidShare) {
    out.ok = false;
    out.error_code = "invalid_csv";
    out.error_message = std::to_string(out.invalid_rows) + " of " + std::to_string(out.rows) +
                        " rows are not valid, so nothing was imported. Fix the rows listed below and try again.";
  }
  return out;
}

std::int64_t next_daily_run(std::int64_t now_ms_value, int hour, int minute, const std::string& time_zone) {
  using namespace std::chrono;
  const auto* zone = locate_zone(time_zone);
  const sys_time<milliseconds> now{milliseconds(now_ms_value)};
  const auto local_now = zone->to_local(now);
  const auto today = floor<days>(local_now);
  for (int offset = -1; offset <= 2; ++offset) {
    const local_time<minutes> slot = today + days(offset) + hours(hour) + minutes(minute);
    const auto when = zone->to_sys(slot, choose::earliest);
    if (when > now) return duration_cast<milliseconds>(when.time_since_epoch()).count();
  }
  return now_ms_value + 24LL * 3600 * 1000;
}

std::int64_t previous_daily_run(std::int64_t now_ms_value, int hour, int minute, const std::string& time_zone) {
  using namespace std::chrono;
  const auto* zone = locate_zone(time_zone);
  const sys_time<milliseconds> now{milliseconds(now_ms_value)};
  const auto today = floor<days>(zone->to_local(now));
  for (int offset = 1; offset >= -2; --offset) {
    const local_time<minutes> slot = today + days(offset) + hours(hour) + minutes(minute);
    const auto when = zone->to_sys(slot, choose::earliest);
    if (when <= now) return duration_cast<milliseconds>(when.time_since_epoch()).count();
  }
  return now_ms_value - 24LL * 3600 * 1000;
}

std::string redact_url(const std::string& url) {
  const auto cut = url.find_first_of("?#");
  return cut == std::string::npos ? url : url.substr(0, cut) + "?…";
}

std::string check_feed_url(const std::string& url, bool production) {
  if (url.empty()) return {};
  if (url.size() > 2048 || has_control_chars(url)) return "The feed URL is too long or contains control characters.";
  const auto scheme_end = url.find("://");
  if (scheme_end == std::string::npos) return "The feed URL must start with https://.";
  const auto scheme = lower(url.substr(0, scheme_end));
  const auto rest = url.substr(scheme_end + 3);
  const auto host_end = rest.find_first_of("/?#");
  const auto authority = rest.substr(0, host_end);
  if (authority.empty()) return "The feed URL has no host.";
  if (authority.find('@') != std::string::npos) {
    return "Do not put credentials in the feed URL. Set DISCOVERY_FEED_TOKEN on the server instead.";
  }
  auto host = authority;
  if (host.front() != '[') host = host.substr(0, host.find(':'));
  const bool loopback = host == "127.0.0.1" || host == "localhost" || host == "[::1]";
  if (scheme == "https") return {};
  if (scheme == "http" && loopback && !production) return {};  // Local fixtures during development.
  return "The feed URL must use https://.";
}

FetchResponse http_fetch(const std::string& url, const std::string& token) {
  FetchResponse r;
  const auto scheme_end = url.find("://");
  if (scheme_end == std::string::npos) {
    r.error = "invalid URL";
    return r;
  }
  const auto path_start = url.find('/', scheme_end + 3);
  const auto origin = path_start == std::string::npos ? url : url.substr(0, path_start);
  const auto path = path_start == std::string::npos ? std::string("/") : url.substr(path_start);
  try {
    httplib::Client client(origin);
    client.set_connection_timeout(10, 0);
    client.set_read_timeout(20, 0);
    client.set_write_timeout(10, 0);
    client.set_follow_location(false);
    client.set_keep_alive(false);
    httplib::Headers headers{{"Accept", "application/json"}, {"User-Agent", "MILFStudios-CatalogCheck/1.0"}};
    if (!token.empty()) headers.emplace("Authorization", "Bearer " + token);
    std::string body;
    auto result = client.Get(path, headers, [&](const char* data, size_t length) {
      if (body.size() + length > kMaxPageBytes) {
        r.too_large = true;
        return false;
      }
      body.append(data, length);
      return true;
    });
    if (!result) {
      if (r.too_large) return r;
      r.error = httplib::to_string(result.error());
      return r;
    }
    r.status = result->status;
    r.body = std::move(body);
    if (result->has_header("Retry-After")) {
      bool bad = false;
      if (auto v = parse_int(result->get_header_value("Retry-After"), bad); v && !bad) r.retry_after_seconds = *v;
    }
  } catch (const std::exception& error) {
    r.error = error.what();
  }
  return r;
}

FetchResponse run_collector(const std::string& command, int timeout_seconds) {
  FetchResponse r;
  int out_pipe[2], err_pipe[2];
  if (pipe(out_pipe) != 0) {
    r.error = "could not start the collector (pipe)";
    return r;
  }
  if (pipe(err_pipe) != 0) {
    close(out_pipe[0]);
    close(out_pipe[1]);
    r.error = "could not start the collector (pipe)";
    return r;
  }
  const pid_t pid = fork();
  if (pid < 0) {
    for (int fd : {out_pipe[0], out_pipe[1], err_pipe[0], err_pipe[1]}) close(fd);
    r.error = "could not start the collector (fork)";
    return r;
  }
  if (pid == 0) {
    setpgid(0, 0);  // Own process group: a timeout stops the browser it starts, too.
    dup2(out_pipe[1], STDOUT_FILENO);
    dup2(err_pipe[1], STDERR_FILENO);
    const int devnull = open("/dev/null", O_RDONLY);
    if (devnull >= 0) dup2(devnull, STDIN_FILENO);
    for (int fd : {out_pipe[0], out_pipe[1], err_pipe[0], err_pipe[1]}) close(fd);
    execl("/bin/sh", "sh", "-c", command.c_str(), static_cast<char*>(nullptr));
    _exit(127);
  }
  setpgid(pid, pid);
  close(out_pipe[1]);
  close(err_pipe[1]);
  std::string err;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(timeout_seconds);
  bool timed_out = false;
  pollfd fds[2] = {{out_pipe[0], POLLIN, 0}, {err_pipe[0], POLLIN, 0}};
  int open_fds = 2;
  char buffer[65536];
  while (open_fds > 0) {
    const auto left =
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
    if (left <= 0) {
      timed_out = true;
      break;
    }
    const int ready = poll(fds, 2, static_cast<int>(std::min<long long>(left, 1000)));
    if (ready < 0 && errno != EINTR) break;
    for (auto& f : fds) {
      if (f.fd < 0 || !(f.revents & (POLLIN | POLLHUP | POLLERR))) continue;
      const auto n = read(f.fd, buffer, sizeof(buffer));
      if (n <= 0) {
        close(f.fd);
        f.fd = -1;
        --open_fds;
        continue;
      }
      if (f.fd == out_pipe[0]) {
        if (r.body.size() + static_cast<size_t>(n) > kMaxPageBytes) r.too_large = true;
        else r.body.append(buffer, static_cast<size_t>(n));
      } else {
        err.append(buffer, static_cast<size_t>(n));
        if (err.size() > 4096) err.erase(0, err.size() - 4096);
      }
    }
  }
  if (timed_out || r.too_large) kill(-pid, SIGKILL);
  for (auto& f : fds) {
    if (f.fd >= 0) close(f.fd);
  }
  int wstatus = 0;
  while (waitpid(pid, &wstatus, 0) < 0 && errno == EINTR) {
  }
  if (timed_out) {
    r.error = "the collector did not finish within " + std::to_string(timeout_seconds) + " s and was stopped";
    r.body.clear();
    return r;
  }
  if (r.too_large) return r;
  const int code = WIFEXITED(wstatus) ? WEXITSTATUS(wstatus) : 128 + (WIFSIGNALED(wstatus) ? WTERMSIG(wstatus) : 0);
  if (code == 0) {
    r.status = 200;
    return r;
  }
  // Last non-empty stderr line (the collector writes plain English messages there).
  std::string last;
  std::istringstream lines(err);
  for (std::string line; std::getline(lines, line);) {
    if (!trim(line).empty()) last = trim(line);
  }
  if (last.size() > 300) last = last.substr(0, 300) + "…";
  r.error = "the collector exited with code " + std::to_string(code) + (last.empty() ? "" : ": " + last);
  r.body.clear();
  // Exit code 4 means the source's structure changed: retrying cannot help.
  r.retry_after_seconds = code == 4 ? -1 : 0;
  return r;
}

bool cinejoy_collector(const Config& config) {
  return config.discovery_collector_command.find("cinejoy-collect") != std::string::npos;
}

json cinejoy_status(const Config& config) {
  const bool connected = cinejoy_collector(config);
  return {
      {"name", "CineJoy (cinejoy.pk)"},
      {"status", connected ? "connected" : "available"},
      {"label", connected ? "Connected: public listing collector" : "Public listing available; collector not configured"},
      {"checkedOn", "2026-12-05"},
      {"summary",
       "CineJoy offers no feed, sitemap or API, but its robots.txt permits its public pages. Its listings are "
       "rendered in the browser, so the CineJoy collector (scripts/cinejoy-collect.mjs) opens them in a headless "
       "browser and keeps metadata only: TMDB IDs from the page addresses, titles, years, and season and episode "
       "numbers. It never reads CineJoy's access key, stream links or player pages."},
      {"fields",
       "Movies (Popular listing), series (Popular, On Air and Airing Today listings) and, for series that are on "
       "air, the episodes of their latest season that have already aired. Listings scroll endlessly (about 20 "
       "titles per load), so each run reads a bounded window; see the run's coverage."},
      {"alternative",
       connected ? "Discovered titles wait in the review queue. Nothing is published without an approved playback "
                   "source, confirmed permission and a playback check."
                 : "Set DISCOVERY_COLLECTOR_COMMAND on a server that has Node.js and a Chromium browser, run the "
                   "collector elsewhere and import its CSV here, or use a partner feed."}};
}

json run_to_json(Database& db, std::int64_t run_id) {
  auto q = db.prepare(
      "SELECT id, trigger, channel, started_at, finished_at, status, error_code, error_message, attempts, items_seen,"
      " new_movies, new_series, new_episodes, duplicates_skipped, needs_review, unchanged, triggered_by, coverage"
      " FROM discovery_runs WHERE id = ?1;");
  q.bind(1, run_id);
  if (!q.step()) return nullptr;
  return {{"id", q.int64(0)},
          {"trigger", q.text(1)},
          {"channel", q.text(2)},
          {"startedAt", q.int64(3)},
          {"finishedAt", opt_i64(q, 4)},
          {"status", q.text(5)},
          {"errorCode", q.text(6)},
          {"errorMessage", q.text(7)},
          {"attempts", q.int64(8)},
          {"itemsSeen", q.int64(9)},
          {"newMovies", q.int64(10)},
          {"newSeries", q.int64(11)},
          {"newEpisodes", q.int64(12)},
          {"duplicatesSkipped", q.int64(13)},
          {"needsReview", q.int64(14)},
          {"unchanged", q.int64(15)},
          {"triggeredBy", q.text(16)},
          {"coverage", [&]() -> json {
             if (q.text(17).empty()) return nullptr;
             auto c = json::parse(q.text(17), nullptr, false);
             return c.is_object() ? c : json(nullptr);
           }()}};
}

// ---- Runs -------------------------------------------------------------------------

DiscoveryService::Started DiscoveryService::start_run(Database& db, const std::string& trigger,
                                                      const std::string& channel, const std::string& by) {
  Started s;
  const auto now = now_ms();
  Transaction tx(db);
  auto q = db.prepare("SELECT lock_run_id, lock_expires_at FROM discovery_state WHERE id = 1;");
  q.step();
  if (!q.is_null(0)) {
    const auto holder = q.int64(0);
    const auto expires = q.is_null(1) ? 0 : q.int64(1);
    if (expires > now) {
      s.busy.http_status = 409;
      s.busy.code = "run_in_progress";
      s.busy.message = "A catalog check is already running (run #" + std::to_string(holder) + "). Try again shortly.";
      s.busy.run = run_to_json(db, holder);
      return s;
    }
    // The previous run stopped without releasing its lease (crash or restart).
    db.prepare(
          "UPDATE discovery_runs SET status = 'interrupted', finished_at = ?2, error_code = 'interrupted',"
          " error_message = 'The run stopped before finishing (for example, the server restarted). Nothing from it"
          " was applied.' WHERE id = ?1 AND status = 'running';")
        .bind(1, holder)
        .bind(2, now)
        .run();
    log::warn("Catalog check run #" + std::to_string(holder) + " was interrupted; its lock expired.");
  }
  db.prepare(
        "INSERT INTO discovery_runs (trigger, channel, started_at, status, triggered_by) VALUES (?1, ?2, ?3,"
        " 'running', ?4);")
      .bind(1, trigger)
      .bind(2, channel)
      .bind(3, now)
      .bind(4, by)
      .run();
  const auto id = db.last_insert_rowid();
  db.prepare("UPDATE discovery_state SET lock_run_id = ?1, lock_expires_at = ?2 WHERE id = 1;")
      .bind(1, id)
      .bind(2, now + kLockLeaseMs)
      .run();
  tx.commit();
  s.run_id = id;
  return s;
}

RunOutcome DiscoveryService::finish_failed(Database& db, std::int64_t run_id, const std::string& code,
                                           const std::string& message, int attempts) {
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare(
        "UPDATE discovery_runs SET status = 'failed', finished_at = ?2, error_code = ?3, error_message = ?4,"
        " attempts = ?5 WHERE id = ?1;")
      .bind(1, run_id)
      .bind(2, now)
      .bind(3, code)
      .bind(4, message)
      .bind(5, attempts)
      .run();
  db.prepare("UPDATE discovery_state SET lock_run_id = NULL, lock_expires_at = NULL WHERE id = 1 AND lock_run_id = ?1;")
      .bind(1, run_id)
      .run();
  tx.commit();
  log::warn("Catalog check run #" + std::to_string(run_id) + " failed (" + code + "): " + message);
  RunOutcome out;
  out.run = run_to_json(db, run_id);
  return out;
}

namespace {
bool row_exists(Database& db, const char* sql, const std::string& id) {
  auto q = db.prepare(sql);
  q.bind(1, id);
  return q.step();
}

// Returns the new status when a known candidate's status changed against the catalog.
std::optional<std::string> reconcile(Database& db, const Matcher& matcher, const KnownItem& k, const DiscoveryEntry& e,
                                     std::int64_t now) {
  const auto& st = k.status;
  if (st != "baseline" && st != "new" && st != "needs_review" && st != "in_catalog") return std::nullopt;
  if (st == "in_catalog") {
    auto q = db.prepare("SELECT matched_title_id, matched_episode_id FROM discovery_items WHERE id = ?1;");
    q.bind(1, k.id);
    q.step();
    const bool title_ok = !q.is_null(0) && row_exists(db, "SELECT 1 FROM titles WHERE id = ?1;", q.text(0));
    const bool episode_ok =
        k.kind != "episode" || (!q.is_null(1) && row_exists(db, "SELECT 1 FROM episodes WHERE id = ?1;", q.text(1)));
    if (title_ok && episode_ok) return std::nullopt;
  }
  auto c = matcher.classify(e);
  if (st == "in_catalog" && c.status == "in_catalog") {
    // Matched again under another catalog ID.
  } else if (st != "baseline" && st != "in_catalog" && c.status != "in_catalog") {
    return std::nullopt;  // Still waiting for review: keep the owner's queue as it is.
  }
  if (st == "in_catalog" && c.status != "in_catalog") {
    c.reason = "No longer in the catalog. " + c.reason;
  } else if (st == "baseline" && c.status != "in_catalog") {
    c.reason = "Listed at the first check but not in the catalog. " + c.reason;
  }
  db.prepare(
        "UPDATE discovery_items SET status = ?2, review_reason = ?3, duplicate_of = ?4, matched_title_id = ?5,"
        " matched_episode_id = ?6, updated_at = ?7 WHERE id = ?1;")
      .bind(1, k.id)
      .bind(2, c.status)
      .bind(3, trim(c.reason))
      .bind(4, c.duplicate_of)
      .bind(5, c.matched_title_id)
      .bind(6, c.matched_episode_id)
      .bind(7, now)
      .run();
  return c.status;
}
}  // namespace

RunOutcome DiscoveryService::apply(Database& db, std::int64_t run_id, const std::string& channel,
                                   const std::string& feed_url, const std::vector<DiscoveryEntry>& entries,
                                   int attempts, const std::string& coverage) {
  const auto now = now_ms();
  Transaction tx(db);
  {
    auto lock = db.prepare("SELECT lock_run_id FROM discovery_state WHERE id = 1;");
    lock.step();
    if (lock.is_null(0) || lock.int64(0) != run_id) {
      tx.commit();  // Nothing written.
      return finish_failed(db, run_id, "lock_lost", "Another run took over the lock. Nothing was applied.", attempts);
    }
  }
  bool baseline = false;
  if (channel == "feed") {
    auto st = db.prepare("SELECT baseline_at, baseline_feed_url FROM discovery_state WHERE id = 1;");
    st.step();
    baseline = st.is_null(0) || st.text(1) != feed_url;
  }
  Matcher matcher(db);
  int new_movies = 0, new_series = 0, new_episodes = 0, duplicates = 0, review = 0, unchanged = 0, reconciled = 0;
  std::set<std::string> seen_keys;
  for (const auto& e : entries) {
    if (!seen_keys.insert(e.source_key).second) {
      ++duplicates;  // Listed twice in the same listing.
      continue;
    }
    if (const auto* k = matcher.known(e.source_key)) {
      // Known: refresh last-seen and listing fields the owner has not edited.
      auto q = db.prepare("SELECT edited_fields FROM discovery_items WHERE id = ?1;");
      q.bind(1, k->id);
      q.step();
      const auto edited = q.text(0);
      db.prepare("UPDATE discovery_items SET last_seen_at = ?2, last_run_id = ?3 WHERE id = ?1;")
          .bind(1, k->id)
          .bind(2, now)
          .bind(3, run_id)
          .run();
      auto refresh = [&](const char* field, const char* sql, auto value) {
        if (field_edited(edited, field)) return;
        db.prepare(sql).bind(1, k->id).bind(2, value).run();
      };
      refresh("title", "UPDATE discovery_items SET title = ?2 WHERE id = ?1;", e.title);
      if (e.year) refresh("year", "UPDATE discovery_items SET year = ?2 WHERE id = ?1;", std::int64_t{*e.year});
      refresh("series_title", "UPDATE discovery_items SET series_title = ?2 WHERE id = ?1;", e.series_title);
      refresh("episode_title", "UPDATE discovery_items SET episode_title = ?2 WHERE id = ?1;", e.episode_title);
      if (!e.release_date.empty()) {
        refresh("release_date", "UPDATE discovery_items SET release_date = ?2 WHERE id = ?1;", e.release_date);
      }
      if (!e.source_url.empty()) {
        refresh("source_url", "UPDATE discovery_items SET source_url = ?2 WHERE id = ?1;", e.source_url);
      }
      // Reconcile with the catalog as it is now. Owner decisions (matched, drafted,
      // published, dismissed, duplicate) are never changed here.
      if (const auto r = reconcile(db, matcher, *k, e, now)) {
        ++reconciled;
        if (*r == "new") {
          if (e.kind == "movie") ++new_movies;
          if (e.kind == "series") ++new_series;
          if (e.kind == "episode") ++new_episodes;
        } else if (*r == "needs_review") {
          ++review;
        }
      } else {
        ++unchanged;
      }
      continue;
    }
    // Every listed title is checked against the catalog, also on the first run: a title
    // seen at the source but missing from the catalog goes to review, never into a
    // silent baseline.
    Classification c = matcher.classify(e);
    db.prepare(
          "INSERT INTO discovery_items (channel, source_key, kind, title, year, series_key, series_title, season,"
          " episode, episode_title, source_url, release_date, first_seen_at, last_seen_at, first_run_id,"
          " last_run_id, status, review_reason, duplicate_of, matched_title_id, matched_episode_id, updated_at)"
          " VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14, ?14, ?15, ?16, ?17, ?18,"
          " ?19, ?13);")
        .bind(1, channel)
        .bind(2, e.source_key)
        .bind(3, e.kind)
        .bind(4, e.title)
        .bind(5, e.year ? std::optional<std::int64_t>(*e.year) : std::nullopt)
        .bind(6, e.series_key)
        .bind(7, e.series_title)
        .bind(8, e.season ? std::optional<std::int64_t>(*e.season) : std::nullopt)
        .bind(9, e.episode ? std::optional<std::int64_t>(*e.episode) : std::nullopt)
        .bind(10, e.episode_title)
        .bind(11, e.source_url)
        .bind(12, e.release_date)
        .bind(13, now)
        .bind(14, run_id)
        .bind(15, c.status)
        .bind(16, c.reason)
        .bind(17, c.duplicate_of)
        .bind(18, c.matched_title_id)
        .bind(19, c.matched_episode_id)
        .run();
    matcher.remember(e, db.last_insert_rowid(), c.status, c.matched_title_id.value_or(""));
    if (c.status == "new") {
      if (e.kind == "movie") ++new_movies;
      if (e.kind == "series") ++new_series;
      if (e.kind == "episode") ++new_episodes;
    } else if (c.status == "needs_review") {
      ++review;
    } else if (c.status == "duplicate" || c.status == "in_catalog") {
      ++duplicates;
    }
  }
  db.prepare(
        "UPDATE discovery_runs SET status = ?2, finished_at = ?3, attempts = ?4, items_seen = ?5, new_movies = ?6,"
        " new_series = ?7, new_episodes = ?8, duplicates_skipped = ?9, needs_review = ?10, unchanged = ?11,"
        " coverage = ?12 WHERE id = ?1;")
      .bind(1, run_id)
      .bind(2, baseline ? "baseline" : "succeeded")
      .bind(3, now)
      .bind(4, attempts)
      .bind(5, static_cast<std::int64_t>(entries.size()))
      .bind(6, new_movies)
      .bind(7, new_series)
      .bind(8, new_episodes)
      .bind(9, duplicates)
      .bind(10, review)
      .bind(11, unchanged)
      .bind(12, coverage)
      .run();
  link_titles(db);
  // The checkpoint moves only here, in the same transaction that saved every record.
  db.prepare("UPDATE discovery_state SET last_success_at = ?1, updated_at = ?1 WHERE id = 1;").bind(1, now).run();
  if (channel == "feed") {
    db.prepare(
          "UPDATE discovery_state SET last_success_at = ?1, last_success_items = ?2, updated_at = ?1,"
          " baseline_at = CASE WHEN ?3 THEN ?1 ELSE baseline_at END,"
          " baseline_feed_url = CASE WHEN ?3 THEN ?4 ELSE baseline_feed_url END WHERE id = 1;")
        .bind(1, now)
        .bind(2, static_cast<std::int64_t>(entries.size()))
        .bind(3, baseline ? 1 : 0)
        .bind(4, feed_url)
        .run();
  }
  db.prepare("UPDATE discovery_state SET lock_run_id = NULL, lock_expires_at = NULL WHERE id = 1 AND lock_run_id = ?1;")
      .bind(1, run_id)
      .run();
  tx.commit();
  log::info("Catalog check run #" + std::to_string(run_id) + (baseline ? " set the baseline" : " finished") + ": " +
            std::to_string(entries.size()) + " items, " + std::to_string(new_movies) + " new movies, " +
            std::to_string(new_series) + " new series, " + std::to_string(new_episodes) + " new episodes, " +
            std::to_string(review) + " need review, " + std::to_string(reconciled) + " reconciled with the catalog.");
  RunOutcome out;
  out.run = run_to_json(db, run_id);
  return out;
}

RunOutcome DiscoveryService::run_feed(Database& db, const std::string& trigger, const std::string& actor_role,
                                      const std::string& actor_id) {
  std::string feed_url;
  std::int64_t previous_items = 0;
  std::string baseline_url;
  {
    auto q = db.prepare("SELECT feed_url, last_success_items, baseline_feed_url FROM discovery_state WHERE id = 1;");
    q.step();
    feed_url = q.text(0);
    previous_items = q.int64(1);
    baseline_url = q.text(2);
  }
  const auto by = actor_role + ":" + actor_id;
  // A configured collector command takes precedence over the feed URL. The source ID
  // decides when a run sets a new baseline and which listing size it is compared with.
  const bool collector = !config_.discovery_collector_command.empty();
  const std::string source_id =
      collector ? std::string("collector:") + (cinejoy_collector(config_) ? "cinejoy" : "command") : feed_url;
  if (source_id.empty()) {
    // No permitted source: record the check so the panel shows the schedule is alive.
    const auto now = now_ms();
    Transaction tx(db);
    db.prepare(
          "INSERT INTO discovery_runs (trigger, channel, started_at, finished_at, status, error_code, error_message,"
          " triggered_by) VALUES (?1, 'none', ?2, ?2, 'skipped', 'no_permitted_source', ?3, ?4);")
        .bind(1, trigger)
        .bind(2, now)
        .bind(3,
              "No listing source is configured. Set DISCOVERY_COLLECTOR_COMMAND (the CineJoy collector needs Node.js and "
              "a Chromium browser on the server), add a partner feed URL, or import a CSV file.")
        .bind(4, by)
        .run();
    const auto id = db.last_insert_rowid();
    tx.commit();
    RunOutcome out;
    out.run = run_to_json(db, id);
    return out;
  }
  auto started = start_run(db, trigger, "feed", by);
  if (!started.run_id) return started.busy;
  const auto run_id = *started.run_id;
  int attempts = 0;
  try {
    // A collector renders pages in a browser, so it gets most of the lock lease.
    const auto deadline = now_ms() + (collector ? kLockLeaseMs - 60 * 1000 : kMaxRunMs);
    const auto feed_origin = collector ? std::string() : origin_of(feed_url);
    std::vector<DiscoveryEntry> entries;
    std::string coverage;
    std::string url = collector ? source_id : feed_url;
    int pages = 0;
    std::set<std::string> visited;
    while (!url.empty()) {
      if (++pages > kMaxPages || !visited.insert(url).second) {
        return finish_failed(db, run_id, "structure_changed",
                             "The listing has more than " + std::to_string(kMaxPages) +
                                 " pages or repeats a page. Nothing was changed.",
                             attempts);
      }
      FetchResponse r;
      for (int attempt = 1; attempt <= kMaxAttempts; ++attempt) {
        ++attempts;
        if (collector) {
          // Renew the lease before each attempt, then bound the attempt by what is left.
          db.prepare("UPDATE discovery_state SET lock_expires_at = ?2 WHERE id = 1 AND lock_run_id = ?1;")
              .bind(1, run_id)
              .bind(2, now_ms() + kLockLeaseMs)
              .run();
          const auto left_s = static_cast<int>(std::max<std::int64_t>(1, (deadline - now_ms()) / 1000));
          r = run_collector(config_.discovery_collector_command,
                            std::min(config_.discovery_collector_timeout_seconds, left_s));
        } else {
          r = fetcher_(url, config_.discovery_feed_token);
        }
        if (r.status == 200 && !r.too_large) break;
        const bool retryable = !r.too_large && r.retry_after_seconds >= 0 &&
                               (r.status == 0 || r.status == 408 || r.status == 429 || r.status >= 500);
        if (!retryable || attempt == kMaxAttempts || now_ms() >= deadline) break;
        std::int64_t delay = static_cast<std::int64_t>(config_.discovery_retry_base_ms) << (attempt - 1);
        if (r.retry_after_seconds > 0 && config_.discovery_retry_base_ms > 0) {
          delay = std::min<std::int64_t>(r.retry_after_seconds * 1000LL, 30000);
        }
        delay = std::min<std::int64_t>(delay, std::max<std::int64_t>(0, deadline - now_ms()));
        log::warn("Catalog check: page " + std::to_string(pages) + " attempt " + std::to_string(attempt) +
                  " failed (" + (r.status ? "HTTP " + std::to_string(r.status) : r.error) + "); retrying.");
        std::this_thread::sleep_for(std::chrono::milliseconds(delay));
      }
      if (r.too_large) {
        return finish_failed(db, run_id, "structure_changed",
                             "A listing page is larger than 8 MiB. Nothing was changed.", attempts);
      }
      if (r.status != 200) {
        std::string code = "source_unavailable";
        std::string message;
        if (collector) {
          if (r.retry_after_seconds < 0) code = "structure_changed";
          message = "The listing collector failed (" + r.error + ").";
        } else if (r.status == 0) {
          message = "The listing could not be reached (" + r.error + ").";
        } else if (r.status == 401 || r.status == 403) {
          code = "source_denied";
          message = "The listing refused access (HTTP " + std::to_string(r.status) +
                    "). Check DISCOVERY_FEED_TOKEN and your permission to read it.";
        } else if (r.status == 404 || r.status == 410) {
          code = "source_not_found";
          message = "The listing URL returned HTTP " + std::to_string(r.status) + ". Check the feed URL.";
        } else if (r.status >= 300 && r.status < 400) {
          code = "source_redirect";
          message = "The listing redirected (HTTP " + std::to_string(r.status) +
                    "). Redirects are not followed; update the feed URL.";
        } else {
          message = "The listing returned HTTP " + std::to_string(r.status) + ".";
        }
        return finish_failed(db, run_id, code,
                             message + " Tried " + std::to_string(attempts) +
                                 " time(s). The last successful results are kept.",
                             attempts);
      }
      auto parsed = parse_feed_json(r.body);
      if (!parsed.ok) return finish_failed(db, run_id, parsed.error_code, parsed.error_message, attempts);
      for (auto& e : parsed.entries) entries.push_back(std::move(e));
      if (!parsed.coverage.empty()) coverage = parsed.coverage;
      url.clear();
      if (!collector && !parsed.next_url.empty()) {
        if (origin_of(parsed.next_url) != feed_origin ||
            !check_feed_url(parsed.next_url, config_.is_production()).empty()) {
          return finish_failed(db, run_id, "structure_changed",
                               "The listing points to a next page on another site. Nothing was changed.", attempts);
        }
        url = parsed.next_url;
      }
    }
    if (entries.empty()) {
      return finish_failed(db, run_id, "empty_listing",
                           "The listing returned no items. The catalog and earlier results were left unchanged.",
                           attempts);
    }
    if (baseline_url == source_id && previous_items >= kSuspiciousMinimum &&
        static_cast<std::int64_t>(entries.size()) * 2 < previous_items) {
      return finish_failed(db, run_id, "suspicious_drop",
                           "The listing shrank from " + std::to_string(previous_items) + " to " +
                               std::to_string(entries.size()) +
                               " items, which looks like an outage or a format change. Nothing was changed.",
                           attempts);
    }
    auto out = apply(db, run_id, "feed", source_id, entries, attempts, coverage);
    // Same daily job: refresh artwork for catalog titles (new drafts, new episodes, failed
    // or placeholder placements). Owner and locked artwork are left alone.
    if (out.http_status < 400 && out.run.value("status", std::string()) == "succeeded" &&
        !config_.tmdb_read_access_token.empty()) {
      ArtworkOptions options;
      options.limit = 500;
      auto report = ArtworkService(config_).refresh(db, options).to_json();
      report.erase("notes");
      out.run["artwork"] = report;
    }
    return out;
  } catch (const std::exception& error) {
    return finish_failed(db, run_id, "internal_error", std::string("The run stopped: ") + error.what(), attempts);
  }
}

RunOutcome DiscoveryService::import_csv(Database& db, const std::string& body, const std::string& actor_role,
                                        const std::string& actor_id) {
  auto started = start_run(db, "csv", "csv", actor_role + ":" + actor_id);
  if (!started.run_id) return started.busy;
  const auto run_id = *started.run_id;
  try {
    auto parsed = parse_discovery_csv(body);
    if (!parsed.ok) {
      std::string message = parsed.error_message;
      for (const auto& e : parsed.row_errors) message += " " + e;
      auto out = finish_failed(db, run_id, parsed.error_code, message, 1);
      out.http_status = 400;
      out.code = parsed.error_code;
      out.message = message;
      return out;
    }
    auto out = apply(db, run_id, "csv", "", parsed.entries, 1, "");
    out.run["skippedRows"] = parsed.row_errors;
    out.run["invalidRows"] = parsed.invalid_rows;
    return out;
  } catch (const std::exception& error) {
    return finish_failed(db, run_id, "internal_error", std::string("The import stopped: ") + error.what(), 1);
  }
}

// ---- Panel data -------------------------------------------------------------------

json DiscoveryService::health(Database& db, bool owner, std::int64_t now) {
  auto out = health_core(db, owner, now);
  if (owner) out["artwork"] = ArtworkService(config_).summary(db);
  return out;
}

json DiscoveryService::health_core(Database& db, bool owner, std::int64_t now) {
  auto st = db.prepare(
      "SELECT feed_url, feed_label, schedule_paused, baseline_at, last_success_at, lock_run_id, lock_expires_at"
      " FROM discovery_state WHERE id = 1;");
  st.step();
  const auto feed_url = st.text(0);
  const bool paused = st.int64(2) != 0;
  const bool enabled = config_.discovery_schedule_enabled;
  char time_text[6];
  std::snprintf(time_text, sizeof(time_text), "%02d:%02d", config_.discovery_hour, config_.discovery_minute);
  json schedule{{"enabled", enabled},
                {"paused", paused},
                {"time", time_text},
                {"timeZone", config_.discovery_timezone},
                {"runnerActive", scheduler_active.load()},
                {"nextRunAt", nullptr}};
  if (enabled && !paused) {
    schedule["nextRunAt"] = next_daily_run(now, config_.discovery_hour, config_.discovery_minute, config_.discovery_timezone);
  }
  schedule["state"] = !enabled ? "disabled" : paused ? "paused" : scheduler_active.load() ? "active" : "configured";
  const bool collector = !config_.discovery_collector_command.empty();
  json source{{"configured", collector || !feed_url.empty()},
              {"kind", collector ? (cinejoy_collector(config_) ? "cinejoy_collector" : "collector")
                                 : feed_url.empty() ? "none" : "partner_feed"},
              {"label", collector ? (cinejoy_collector(config_) ? "CineJoy public listing (collector)" : "Listing collector")
                                  : st.text(1)}};
  if (owner) {
    source["feedUrl"] = redact_url(feed_url);
    source["tokenConfigured"] = !config_.discovery_feed_token.empty();
  }
  json out{{"cinejoy", cinejoy_status(config_)},
           {"source", source},
           {"schedule", schedule},
           {"baselineAt", opt_i64(st, 3)},
           {"lastSuccessAt", opt_i64(st, 4)},
           {"running", !st.is_null(5) && !st.is_null(6) && st.int64(6) > now}};
  auto last = db.prepare("SELECT id FROM discovery_runs ORDER BY id DESC LIMIT 1;");
  out["lastRun"] = last.step() ? run_to_json(db, last.int64(0)) : json(nullptr);
  auto ok = db.prepare(
      "SELECT id FROM discovery_runs WHERE status IN ('succeeded', 'baseline') ORDER BY id DESC LIMIT 1;");
  out["lastSuccessfulRun"] = ok.step() ? run_to_json(db, ok.int64(0)) : json(nullptr);
  auto counts = db.prepare(
      "SELECT"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'new' AND kind = 'movie'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'new' AND kind = 'series'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'new' AND kind = 'episode'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'needs_review'),"
      " (SELECT COUNT(*) FROM discovery_flags WHERE resolved_at IS NULL),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'drafted'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'duplicate'),"
      " (SELECT COUNT(*) FROM discovery_items),"
      " (SELECT COUNT(*) FROM discovery_items WHERE status = 'published'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE kind = 'movie'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE kind = 'series'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE kind = 'episode'),"
      " (SELECT COUNT(*) FROM discovery_items WHERE kind = 'episode' AND status IN ('matched', 'drafted', 'published')"
      "   AND COALESCE(draft_episode_id, matched_episode_id) IS NOT NULL),"
      " (SELECT COUNT(*) FROM discovery_runs WHERE status IN ('failed', 'interrupted')"
      "   AND id > COALESCE((SELECT MAX(id) FROM discovery_runs WHERE status IN ('succeeded', 'baseline')), 0));");
  counts.step();
  out["pending"] = {{"newMovies", counts.int64(0)},
                    {"newSeries", counts.int64(1)},
                    {"newEpisodes", counts.int64(2)},
                    {"needsReview", counts.int64(3)},
                    {"openFlags", counts.int64(4)},
                    {"drafts", counts.int64(5)},
                    {"duplicates", counts.int64(6)},
                    {"total", counts.int64(7)},
                    {"published", counts.int64(8)},
                    {"awaitingReview", counts.int64(0) + counts.int64(1) + counts.int64(2) + counts.int64(3)},
                    {"needsAttention", counts.int64(0) + counts.int64(1) + counts.int64(2) + counts.int64(3) +
                                           counts.int64(4)}};
  // Totals since the first check: what was discovered, added to the catalog and published.
  out["totals"] = {{"moviesDiscovered", counts.int64(9)},
                   {"seriesDiscovered", counts.int64(10)},
                   {"episodesDiscovered", counts.int64(11)},
                   {"episodesAdded", counts.int64(12)},
                   {"titlesPublished", counts.int64(8)},
                   {"failedSinceLastSuccess", counts.int64(13)}};
  json runs = json::array();
  auto recent = db.prepare("SELECT id FROM discovery_runs ORDER BY id DESC LIMIT 10;");
  while (recent.step()) runs.push_back(run_to_json(db, recent.int64(0)));
  out["recentRuns"] = runs;
  return out;
}

OwnerResult DiscoveryService::update_settings(Database& db, const json& body, const AccessIdentity& actor) {
  std::optional<std::string> feed_url, label;
  std::optional<bool> paused;
  if (body.contains("feedUrl")) {
    if (!body["feedUrl"].is_string()) return OwnerResult::fail(400, "invalid_url", "feedUrl must be text.");
    feed_url = trim(body["feedUrl"].get<std::string>());
    if (auto e = check_feed_url(*feed_url, config_.is_production()); !e.empty()) {
      return OwnerResult::fail(400, "invalid_url", e);
    }
  }
  if (body.contains("feedLabel")) {
    if (!body["feedLabel"].is_string()) return OwnerResult::fail(400, "invalid_label", "feedLabel must be text.");
    label = trim(body["feedLabel"].get<std::string>());
    if (label->size() > 80 || has_control_chars(*label)) {
      return OwnerResult::fail(400, "invalid_label", "The source name must be at most 80 characters.");
    }
  }
  if (body.contains("schedulePaused")) {
    if (!body["schedulePaused"].is_boolean()) {
      return OwnerResult::fail(400, "invalid_paused", "schedulePaused must be true or false.");
    }
    paused = body["schedulePaused"].get<bool>();
  }
  const auto now = now_ms();
  Transaction tx(db);
  if (feed_url) {
    db.prepare("UPDATE discovery_state SET feed_url = ?1, updated_at = ?2 WHERE id = 1;").bind(1, *feed_url).bind(2, now).run();
    audit_actor(db, actor, now, "discovery.source_changed", "catalog-sync",
                feed_url->empty() ? "Feed removed" : "Feed set to " + redact_url(*feed_url));
  }
  if (label) db.prepare("UPDATE discovery_state SET feed_label = ?1 WHERE id = 1;").bind(1, *label).run();
  if (paused) {
    db.prepare("UPDATE discovery_state SET schedule_paused = ?1, updated_at = ?2 WHERE id = 1;")
        .bind(1, *paused ? 1 : 0)
        .bind(2, now)
        .run();
    audit_actor(db, actor, now, *paused ? "discovery.schedule_paused" : "discovery.schedule_resumed", "catalog-sync");
  }
  tx.commit();
  return OwnerResult::ok(health(db, true, now));
}

json DiscoveryService::list_items(Database& db, const std::string& status, const std::string& search, int limit,
                                  bool owner) {
  std::string where = " WHERE 1 = 1";
  if (status == "attention") {
    where += " AND (status IN ('new', 'needs_review') OR flag_count > 0)";
  } else if (!status.empty()) {
    where += " AND status = ?1";
  }
  const auto needle = normalize_title(search);
  limit = std::clamp(limit, 1, 500);
  auto q = db.prepare(std::string("SELECT ") + kItemColumns + " FROM discovery_items" + where +
                      " ORDER BY first_seen_at DESC, id DESC;");
  if (!status.empty() && status != "attention") q.bind(1, status);
  json items = json::array();
  int total = 0;
  while (q.step()) {
    if (!needle.empty()) {
      const auto hay = normalize_title(q.text(3) + " " + q.text(9));
      if (hay.find(needle) == std::string::npos) continue;
    }
    ++total;
    if (static_cast<int>(items.size()) < limit) items.push_back(item_json(q, owner));
  }
  return {{"items", items}, {"total", total}};
}

OwnerResult DiscoveryService::item_detail(Database& db, std::int64_t id) {
  auto q = db.prepare(std::string("SELECT ") + kItemColumns + " FROM discovery_items WHERE id = ?1;");
  q.bind(1, id);
  if (!q.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  json item = item_json(q, true);
  const auto kind = item["kind"].get<std::string>();
  const auto norm = normalize_title(item["title"].get<std::string>());
  // Catalog titles that could be the same work, for "Match to an existing title".
  json suggestions = json::array();
  auto t = db.prepare("SELECT id, kind, name, year, status FROM titles ORDER BY name;");
  while (t.step()) {
    const auto tn = normalize_title(t.text(2));
    if (tn.empty() || norm.empty()) continue;
    const bool related = tn == norm || tn.find(norm) != std::string::npos || norm.find(tn) != std::string::npos;
    if (!related) continue;
    if (kind == "episode" && t.text(1) != "series") continue;
    suggestions.push_back(
        {{"id", t.text(0)}, {"kind", t.text(1)}, {"name", t.text(2)}, {"year", opt_i64(t, 3)}, {"status", t.text(4)}});
    if (suggestions.size() >= 8) break;
  }
  item["suggestions"] = suggestions;
  json flags = json::array();
  auto f = db.prepare(
      "SELECT id, role, audit_id, note, created_at, resolved_at FROM discovery_flags WHERE item_id = ?1 ORDER BY id DESC;");
  f.bind(1, id);
  while (f.step()) {
    flags.push_back({{"id", f.int64(0)},
                     {"role", f.text(1)},
                     {"auditId", f.text(2)},
                     {"note", f.text(3)},
                     {"createdAt", f.int64(4)},
                     {"resolvedAt", opt_i64(f, 5)}});
  }
  item["flags"] = flags;
  if (!item["draftTitleId"].is_null()) {
    std::optional<std::string> episode;
    if (!item["draftEpisodeId"].is_null()) episode = item["draftEpisodeId"].get<std::string>();
    item["readiness"] = publication_readiness(db, item["draftTitleId"].get<std::string>(), episode).to_json();
    if (episode) {
      item["seriesReadiness"] = publication_readiness(db, item["draftTitleId"].get<std::string>(), std::nullopt).to_json();
      auto s = db.prepare("SELECT status FROM titles WHERE id = ?1;");
      s.bind(1, item["draftTitleId"].get<std::string>());
      item["seriesStatus"] = s.step() ? json(s.text(0)) : json(nullptr);
    }
  }
  return OwnerResult::ok(item);
}

OwnerResult DiscoveryService::update_item(Database& db, std::int64_t id, const json& body, const AccessIdentity& actor) {
  auto cur = db.prepare("SELECT status, edited_fields, kind FROM discovery_items WHERE id = ?1;");
  cur.bind(1, id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  const auto status = cur.text(0);
  auto edited = cur.text(1);
  const auto kind = cur.text(2);
  struct Change {
    std::string column;
    json value;
  };
  std::vector<Change> changes;
  auto text_field = [&](const char* key, const char* column, size_t max, bool required) -> std::string {
    if (!body.contains(key)) return {};
    if (!body[key].is_string()) return std::string(key) + " must be text.";
    const auto v = trim(body[key].get<std::string>());
    if ((required && v.empty()) || v.size() > max || has_control_chars(v)) {
      return std::string(key) + " must be " + (required ? "1-" : "at most ") + std::to_string(max) + " characters.";
    }
    changes.push_back({column, v});
    return {};
  };
  auto int_field = [&](const char* key, const char* column, int lo, int hi) -> std::string {
    if (!body.contains(key)) return {};
    if (body[key].is_null()) {
      changes.push_back({column, nullptr});
      return {};
    }
    if (!body[key].is_number_integer() || body[key].get<int>() < lo || body[key].get<int>() > hi) {
      return std::string(key) + " must be " + std::to_string(lo) + "-" + std::to_string(hi) + ".";
    }
    changes.push_back({column, body[key].get<int>()});
    return {};
  };
  for (const auto& err : {text_field("title", "title", 200, true), int_field("year", "year", 1888, 2100),
                          text_field("seriesTitle", "series_title", 200, kind == "episode"),
                          text_field("episodeTitle", "episode_title", 200, false),
                          int_field("season", "season", 1, 999), int_field("episode", "episode", 1, 9999),
                          text_field("ownerNote", "owner_note", 500, false)}) {
    if (!err.empty()) return OwnerResult::fail(400, "invalid_field", err);
  }
  if (body.contains("releaseDate")) {
    if (!body["releaseDate"].is_string() ||
        (!body["releaseDate"].get<std::string>().empty() && !valid_date(body["releaseDate"].get<std::string>()))) {
      return OwnerResult::fail(400, "invalid_field", "releaseDate must be YYYY-MM-DD.");
    }
    changes.push_back({"release_date", body["releaseDate"].get<std::string>()});
  }
  std::optional<std::string> new_status;
  if (body.contains("status")) {
    if (!body["status"].is_string()) return OwnerResult::fail(400, "invalid_status", "status must be text.");
    const auto s = body["status"].get<std::string>();
    if (s == "dismissed") {
      if (status == "drafted" || status == "published") {
        return OwnerResult::fail(409, "invalid_status", "A drafted or published candidate cannot be dismissed.");
      }
    } else if (s == "new") {
      if (status != "dismissed" && status != "needs_review" && status != "duplicate" && status != "baseline") {
        return OwnerResult::fail(409, "invalid_status", "Only dismissed, duplicate, baseline or review items can return to New.");
      }
    } else {
      return OwnerResult::fail(400, "invalid_status", "status can be dismissed or new.");
    }
    new_status = s;
  }
  const auto now = now_ms();
  Transaction tx(db);
  for (const auto& c : changes) {
    // Column names come from the fixed list above, never from the request.
    auto stmt = db.prepare("UPDATE discovery_items SET " + c.column + " = ?2 WHERE id = ?1;");
    stmt.bind(1, id);
    if (c.value.is_null()) {
      stmt.bind_null(2);
    } else if (c.value.is_number_integer()) {
      stmt.bind(2, c.value.get<std::int64_t>());
    } else {
      stmt.bind(2, c.value.get<std::string>());
    }
    stmt.run();
    if (c.column != "owner_note" && !field_edited(edited, c.column)) edited += (edited.empty() ? "" : ",") + c.column;
  }
  if (new_status) {
    db.prepare("UPDATE discovery_items SET status = ?2, review_reason = CASE WHEN ?2 = 'new' THEN '' ELSE review_reason"
               " END WHERE id = ?1;")
        .bind(1, id)
        .bind(2, *new_status)
        .run();
    audit_actor(db, actor, now, *new_status == "dismissed" ? "discovery.dismissed" : "discovery.restored",
                "candidate-" + std::to_string(id));
  }
  db.prepare("UPDATE discovery_items SET edited_fields = ?2, updated_at = ?3 WHERE id = ?1;")
      .bind(1, id)
      .bind(2, edited)
      .bind(3, now)
      .run();
  if (!changes.empty()) audit_actor(db, actor, now, "discovery.edited", "candidate-" + std::to_string(id));
  tx.commit();
  return item_detail(db, id);
}

OwnerResult DiscoveryService::match_item(Database& db, std::int64_t id, const json& body, const AccessIdentity& actor) {
  auto cur = db.prepare("SELECT kind, status FROM discovery_items WHERE id = ?1;");
  cur.bind(1, id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  const auto kind = cur.text(0);
  if (cur.text(1) == "drafted" || cur.text(1) == "published") {
    return OwnerResult::fail(409, "invalid_status", "This candidate already has a catalog draft.");
  }
  if (!body.contains("titleId") || !body["titleId"].is_string()) {
    return OwnerResult::fail(400, "invalid_title", "Choose a catalog title.");
  }
  const auto title_id = body["titleId"].get<std::string>();
  auto t = db.prepare("SELECT kind FROM titles WHERE id = ?1;");
  t.bind(1, title_id);
  if (!t.step()) return OwnerResult::fail(404, "not_found", "Catalog title not found.");
  const auto title_kind = t.text(0);
  if ((kind == "episode" && title_kind != "series") || (kind != "episode" && title_kind != kind)) {
    return OwnerResult::fail(400, "kind_mismatch",
                             kind == "episode" ? "Match an episode to a series." : "Match a " + kind + " to a " + kind + ".");
  }
  std::optional<std::string> episode_id;
  if (body.contains("episodeId") && body["episodeId"].is_string() && !body["episodeId"].get<std::string>().empty()) {
    if (kind != "episode") return OwnerResult::fail(400, "kind_mismatch", "Only episode candidates match an episode.");
    episode_id = body["episodeId"].get<std::string>();
    auto e = db.prepare("SELECT 1 FROM episodes WHERE id = ?1 AND title_id = ?2;");
    e.bind(1, *episode_id).bind(2, title_id);
    if (!e.step()) return OwnerResult::fail(404, "not_found", "That episode is not part of the series.");
  }
  // An episode matched only to its series is still a new episode to draft.
  const std::string status = (kind == "episode" && !episode_id) ? "new" : "matched";
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare(
        "UPDATE discovery_items SET status = ?2, matched_title_id = ?3, matched_episode_id = ?4, review_reason = '',"
        " duplicate_of = NULL, updated_at = ?5 WHERE id = ?1;")
      .bind(1, id)
      .bind(2, status)
      .bind(3, title_id)
      .bind(4, episode_id)
      .bind(5, now)
      .run();
  // The owner's match is authoritative: the title takes the candidate's stable ID and page.
  if (kind != "episode") {
    db.prepare(
          "UPDATE titles SET external_key = CASE WHEN d.source_key LIKE 'fb:%' THEN titles.external_key ELSE d.source_key END,"
          " source_page_url = CASE WHEN d.source_url = '' THEN titles.source_page_url ELSE d.source_url END"
          " FROM (SELECT source_key, source_url FROM discovery_items WHERE id = ?1) AS d WHERE titles.id = ?2;")
        .bind(1, id)
        .bind(2, title_id)
        .run();
  }
  audit_actor(db, actor, now, "discovery.matched", "candidate-" + std::to_string(id),
              title_id + (episode_id ? "/" + *episode_id : ""));
  tx.commit();
  return item_detail(db, id);
}

OwnerResult DiscoveryService::create_draft(Database& db, OwnerCatalog& owner, std::int64_t id, const json& body,
                                           const AccessIdentity& actor) {
  auto cur = db.prepare(
      "SELECT kind, title, year, series_key, series_title, season, episode, episode_title, status, matched_title_id,"
      " draft_title_id FROM discovery_items WHERE id = ?1;");
  cur.bind(1, id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  const auto kind = cur.text(0);
  const auto status = cur.text(8);
  if (status == "drafted" || status == "published") {
    return OwnerResult::fail(409, "already_drafted", "This candidate already has a catalog draft.");
  }
  if (status == "matched" || status == "in_catalog") {
    return OwnerResult::fail(409, "already_in_catalog", "This candidate is already in the catalog.");
  }
  std::string draft_title, draft_episode;
  if (kind != "episode") {
    if (cur.is_null(2)) return OwnerResult::fail(400, "missing_year", "Add the release year before creating a draft.");
    const int year = static_cast<int>(cur.int64(2));
    std::string slug = body.contains("id") && body["id"].is_string() ? body["id"].get<std::string>()
                                                                     : slugify(cur.text(1)) + "-" + std::to_string(year);
    if (!body.contains("id")) {
      auto base = slug;
      for (int n = 2; n < 50; ++n) {
        auto e = db.prepare("SELECT 1 FROM titles WHERE id = ?1;");
        e.bind(1, slug);
        if (!e.step()) break;
        slug = base + "-" + std::to_string(n);
      }
    }
    auto r = owner.create_title(db, {{"id", slug}, {"kind", kind}, {"name", cur.text(1)}, {"synopsis", ""}, {"year", year}},
                                actor, "discovery");
    if (r.status >= 400) return r;
    draft_title = slug;
  } else {
    std::string series_id;
    if (body.contains("titleId") && body["titleId"].is_string()) series_id = body["titleId"].get<std::string>();
    if (series_id.empty() && !cur.is_null(9)) series_id = cur.text(9);
    if (series_id.empty()) {
      auto s = db.prepare(
          "SELECT COALESCE(draft_title_id, matched_title_id) FROM discovery_items WHERE source_key = ?1 AND kind = 'series';");
      s.bind(1, cur.text(3));
      if (s.step() && !s.is_null(0)) series_id = s.text(0);
    }
    if (series_id.empty()) {
      return OwnerResult::fail(400, "series_required",
                               "Match this episode to a series, or create a draft for the series first.");
    }
    const int season = static_cast<int>(cur.int64(5));
    const int number = static_cast<int>(cur.int64(6));
    char suffix[24];
    std::snprintf(suffix, sizeof(suffix), "-s%02de%02d", season, number);
    auto episode_id = series_id.substr(0, 80 - std::string(suffix).size()) + suffix;
    const auto name = cur.text(7).empty() ? "Episode " + std::to_string(number) : cur.text(7);
    auto r = owner.create_episode(
        db, series_id, {{"id", episode_id}, {"name", name}, {"synopsis", ""}, {"season", season}, {"episode", number}},
        actor, "discovery");
    if (r.status >= 400) return r;
    draft_title = series_id;
    draft_episode = episode_id;
  }
  const auto now = now_ms();
  Transaction tx(db);
  // The draft keeps the listing's release date and when the title was first discovered,
  // apart from its publication date (set when it is first published).
  {
    auto d = db.prepare("SELECT release_date, first_seen_at FROM discovery_items WHERE id = ?1;");
    d.bind(1, id);
    d.step();
    const auto release = d.text(0);
    const auto first_seen = d.int64(1);
    if (draft_episode.empty()) {
      db.prepare("UPDATE titles SET release_date = ?2, first_discovered_at = COALESCE(first_discovered_at, ?3) WHERE id = ?1;")
          .bind(1, draft_title)
          .bind(2, release)
          .bind(3, first_seen)
          .run();
    } else {
      db.prepare("UPDATE episodes SET release_date = ?2, first_discovered_at = COALESCE(first_discovered_at, ?3) WHERE id = ?1;")
          .bind(1, draft_episode)
          .bind(2, release)
          .bind(3, first_seen)
          .run();
    }
  }
  db.prepare(
        "UPDATE discovery_items SET status = 'drafted', draft_title_id = ?2, draft_episode_id = ?3, review_reason = '',"
        " updated_at = ?4 WHERE id = ?1;")
      .bind(1, id)
      .bind(2, draft_title)
      .bind(3, draft_episode.empty() ? std::optional<std::string>() : std::optional<std::string>(draft_episode))
      .bind(4, now)
      .run();
  // A drafted series lets its episode candidates resolve to it.
  if (kind == "series") {
    db.prepare(
          "UPDATE discovery_items SET matched_title_id = ?1, updated_at = ?3,"
          " status = CASE WHEN status = 'needs_review' THEN 'new' ELSE status END,"
          " review_reason = CASE WHEN status = 'needs_review' THEN '' ELSE review_reason END"
          " WHERE kind = 'episode' AND series_key = (SELECT source_key FROM discovery_items WHERE id = ?2)"
          " AND matched_title_id IS NULL;")
        .bind(1, draft_title)
        .bind(2, id)
        .bind(3, now)
        .run();
  }
  link_titles(db);
  audit_actor(db, actor, now, "discovery.drafted", "candidate-" + std::to_string(id),
              draft_title + (draft_episode.empty() ? "" : "/" + draft_episode));
  tx.commit();
  // A new draft gets its artwork (or its placeholder and review entry) at once.
  try {
    ArtworkOptions options;
    options.title_id = draft_title;
    ArtworkService(config_).refresh(db, options);
  } catch (const std::exception& error) {
    log::warn(std::string("Artwork lookup for a new draft failed: ") + error.what());
  }
  return item_detail(db, id);
}

OwnerResult DiscoveryService::publish_item(Database& db, OwnerCatalog& owner, std::int64_t id, const AccessIdentity& actor) {
  auto cur = db.prepare("SELECT kind, status, draft_title_id, draft_episode_id FROM discovery_items WHERE id = ?1;");
  cur.bind(1, id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  if (cur.text(1) != "drafted" && cur.text(1) != "published") {
    return OwnerResult::fail(409, "not_drafted", "Create a catalog draft first.");
  }
  const auto title_id = cur.text(2);
  const auto episode_id = cur.optional_text(3);
  if (episode_id) {
    const auto ep = publication_readiness(db, title_id, episode_id);
    if (!ep.ready()) {
      std::string missing;
      for (const auto& m : ep.missing) missing += " " + m;
      return OwnerResult::fail(409, "not_ready", "This episode cannot be published yet." + missing);
    }
    auto s = db.prepare("SELECT status FROM titles WHERE id = ?1;");
    s.bind(1, title_id);
    const bool series_draft = s.step() && s.text(0) == "draft";
    if (series_draft) {
      const auto series = publication_readiness(db, title_id, std::nullopt);
      if (!series.ready()) {
        std::string missing;
        for (const auto& m : series.missing) missing += " " + m;
        return OwnerResult::fail(409, "series_not_ready", "The series is still a draft and cannot be published yet." + missing);
      }
    }
    auto r = owner.update_episode(db, *episode_id, {{"status", "published"}}, actor);
    if (r.status >= 400) return r;
    if (series_draft) {
      r = owner.update_title(db, title_id, {{"status", "published"}}, actor);
      if (r.status >= 400) return r;
    }
  } else {
    auto r = owner.update_title(db, title_id, {{"status", "published"}}, actor);
    if (r.status >= 400) return r;
  }
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare("UPDATE discovery_items SET status = 'published', updated_at = ?2 WHERE id = ?1;").bind(1, id).bind(2, now).run();
  audit_actor(db, actor, now, "discovery.published", "candidate-" + std::to_string(id),
              title_id + (episode_id ? "/" + *episode_id : ""));
  tx.commit();
  return item_detail(db, id);
}

OwnerResult DiscoveryService::flag_item(Database& db, std::int64_t id, const json& body, const AccessIdentity& actor) {
  auto cur = db.prepare("SELECT 1 FROM discovery_items WHERE id = ?1;");
  cur.bind(1, id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Candidate not found.");
  if (!body.contains("note") || !body["note"].is_string()) {
    return OwnerResult::fail(400, "invalid_note", "Describe the mismatch in a short note.");
  }
  const auto note = trim(body["note"].get<std::string>());
  if (note.empty() || note.size() > 500 || has_control_chars(note)) {
    return OwnerResult::fail(400, "invalid_note", "The note must be 1-500 characters on one line.");
  }
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare("INSERT INTO discovery_flags (item_id, role, audit_id, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5);")
      .bind(1, id)
      .bind(2, role_label(actor.role))
      .bind(3, actor.audit_id)
      .bind(4, note)
      .bind(5, now)
      .run();
  db.prepare("UPDATE discovery_items SET flag_count = flag_count + 1, updated_at = ?2 WHERE id = ?1;").bind(1, id).bind(2, now).run();
  audit_actor(db, actor, now, "discovery.flagged", "candidate-" + std::to_string(id), note.substr(0, 120));
  tx.commit();
  return OwnerResult::ok({{"flagged", true}, {"itemId", id}}, 201);
}

OwnerResult DiscoveryService::resolve_flag(Database& db, std::int64_t flag_id, const AccessIdentity& actor) {
  auto cur = db.prepare("SELECT item_id, resolved_at FROM discovery_flags WHERE id = ?1;");
  cur.bind(1, flag_id);
  if (!cur.step()) return OwnerResult::fail(404, "not_found", "Flag not found.");
  const auto item_id = cur.int64(0);
  if (!cur.is_null(1)) return item_detail(db, item_id);
  const auto now = now_ms();
  Transaction tx(db);
  db.prepare("UPDATE discovery_flags SET resolved_at = ?2 WHERE id = ?1;").bind(1, flag_id).bind(2, now).run();
  db.prepare("UPDATE discovery_items SET flag_count = MAX(flag_count - 1, 0), updated_at = ?2 WHERE id = ?1;")
      .bind(1, item_id)
      .bind(2, now)
      .run();
  audit_actor(db, actor, now, "discovery.flag_resolved", "candidate-" + std::to_string(item_id));
  tx.commit();
  return item_detail(db, item_id);
}

// ---- Scheduler ----------------------------------------------------------------------

void DiscoveryScheduler::start() {
  if (!config_.discovery_schedule_enabled) {
    log::info("Daily catalog check: disabled (DISCOVERY_SCHEDULE_ENABLED=false).");
    return;
  }
  thread_ = std::thread([this] { loop(); });
}

void DiscoveryScheduler::stop() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    stopping_ = true;
  }
  wake_.notify_all();
  if (thread_.joinable()) thread_.join();
  service_.scheduler_active = false;
}

void DiscoveryScheduler::loop() {
  service_.scheduler_active = true;
  // A transient error (for example "database is locked" while the server is busy) must
  // never end the schedule: log it, wait, reopen the database and carry on. The catch-up
  // check below then re-runs a slot that failed before its run was recorded; a slot whose
  // run was recorded is never run twice.
  for (;;) {
    try {
      run_schedule();
      break;  // Only returns when stopping.
    } catch (const std::exception& error) {
      log::warn(std::string("Daily catalog check scheduler error; retrying in 60 s: ") + error.what());
      std::unique_lock<std::mutex> lock(mutex_);
      if (wake_.wait_for(lock, std::chrono::milliseconds(kRetryDelayMs), [this] { return stopping_; })) break;
    }
  }
  service_.scheduler_active = false;
}

void DiscoveryScheduler::run_schedule() {
  {
    Database db(config_.database_path);
    const auto& tz = config_.discovery_timezone;
    const int hour = config_.discovery_hour, minute = config_.discovery_minute;
    auto paused = [&db] {
      auto q = db.prepare("SELECT schedule_paused FROM discovery_state WHERE id = 1;");
      return q.step() && q.int64(0) != 0;
    };
    auto run_once = [&](const char* why) {
      if (paused()) {
        log::info(std::string("Daily catalog check skipped (paused in the Owner Panel): ") + why + ".");
        return;
      }
      log::info(std::string("Daily catalog check starting: ") + why + ".");
      const auto out = service_.run_feed(db, "schedule", "system", "SCHEDULER");
      if (out.http_status == 409) log::warn("Daily catalog check skipped: " + out.message);
    };
    // Catch up when the server was down at the most recent slot.
    {
      const auto previous = previous_daily_run(now_ms(), hour, minute, tz);
      bool missed = false;
      {
        // Scoped: a stepped statement keeps its read snapshot open. Held across the wait
        // and the run below, it made every write of the run fail with "database is locked"
        // once viewers had written anything, and it blocked WAL checkpoints meanwhile.
        auto q = db.prepare("SELECT MAX(started_at) FROM discovery_runs WHERE trigger IN ('schedule', 'manual', 'console');");
        missed = q.step() && (q.is_null(0) || q.int64(0) < previous);
      }
      const bool recent = now_ms() - previous < 20LL * 3600 * 1000;
      if (missed && recent) {
        std::unique_lock<std::mutex> lock(mutex_);
        // Give the web server a moment to start before the first run.
        if (wake_.wait_for(lock, std::chrono::seconds(20), [this] { return stopping_; })) return;
        lock.unlock();
        run_once("catching up on the missed run");
      }
    }
    for (;;) {
      const auto next = next_daily_run(now_ms(), hour, minute, tz);
      log::info("Next daily catalog check: " + std::to_string(next) + " ms since epoch (" + tz + " " +
                (hour < 10 ? "0" : "") + std::to_string(hour) + ":" + (minute < 10 ? "0" : "") + std::to_string(minute) +
                ").");
      std::unique_lock<std::mutex> lock(mutex_);
      // Wake at least every minute so clock changes cannot make the wait overshoot.
      while (!stopping_ && now_ms() < next) {
        const auto left = std::min<std::int64_t>(next - now_ms(), 60000);
        wake_.wait_for(lock, std::chrono::milliseconds(std::max<std::int64_t>(left, 1)));
      }
      if (stopping_) return;
      lock.unlock();
      run_once("scheduled time");
    }
  }
}

}  // namespace milf
