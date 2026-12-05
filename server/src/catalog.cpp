#include "catalog.hpp"

#include <algorithm>
#include <cstdio>
#include <variant>
#include <vector>

namespace milf {
namespace {
using nlohmann::json;

const std::string kMediaPrefix = "/media/";
}  // namespace

const std::string& media_prefix() { return kMediaPrefix; }

json backdrop_focus_json(const std::string& stored) {
  int x = -1;
  int y = -1;
  char extra = 0;
  if (std::sscanf(stored.c_str(), "%d %d %c", &x, &y, &extra) != 2) return nullptr;
  if (x < 0 || x > 100 || y < 0 || y > 100) return nullptr;
  return {{"x", x}, {"y", y}};
}

std::optional<std::string> parse_backdrop_focus(const json& value) {
  if (value.is_null()) return std::string();
  if (!value.is_object() || !value.contains("x") || !value.contains("y")) return std::nullopt;
  const auto& x = value["x"];
  const auto& y = value["y"];
  if (!x.is_number() || !y.is_number()) return std::nullopt;
  const double fx = x.get<double>();
  const double fy = y.get<double>();
  if (!(fx >= 0 && fx <= 100 && fy >= 0 && fy <= 100)) return std::nullopt;
  return std::to_string(static_cast<int>(fx + 0.5)) + " " + std::to_string(static_cast<int>(fy + 0.5));
}

namespace {

std::string versioned(const std::string& url, std::int64_t version) {
  return version > 0 ? url + "?v=" + std::to_string(version) : url;
}

json image(const std::string& base, const int* widths, size_t count, int default_width, double aspect,
           std::int64_t version) {
  std::string srcset;
  for (size_t i = 0; i < count; ++i) {
    if (!srcset.empty()) srcset += ", ";
    srcset += versioned(kMediaPrefix + base + "-" + std::to_string(widths[i]) + ".jpg", version) + " " +
              std::to_string(widths[i]) + "w";
  }
  return {{"src", versioned(kMediaPrefix + base + "-" + std::to_string(default_width) + ".jpg", version)},
          {"srcSet", srcset},
          {"width", default_width},
          {"height", static_cast<int>(default_width * aspect + 0.5)}};
}

// Artwork per its mode: library renditions, an approved remote URL, or none (null; the
// web app shows a designed placeholder).
json artwork(const std::string& title_id, const char* name, const std::string& mode, const std::string& url,
             std::int64_t version) {
  const bool is_poster = std::string(name) == "poster";
  const int width = is_poster ? 480 : 1280;
  const double aspect = is_poster ? 1.5 : 9.0 / 16.0;
  if (mode == "none") return nullptr;
  if (mode == "remote") {
    return {{"src", url}, {"srcSet", ""}, {"width", width}, {"height", static_cast<int>(width * aspect + 0.5)}};
  }
  return is_poster ? image("library/" + title_id + "/poster", kPosterWidths, std::size(kPosterWidths), 480, 1.5, version)
                   : image("library/" + title_id + "/backdrop", kBackdropWidths, std::size(kBackdropWidths), 1280,
                           9.0 / 16.0, version);
}

struct ArtworkRow {
  std::string poster_mode = "library";
  std::string poster_url;
  std::string backdrop_mode = "library";
  std::string backdrop_url;
  std::int64_t version = 0;
};

ArtworkRow load_artwork(Database& db, const std::string& title_id) {
  ArtworkRow a;
  auto q = db.prepare(
      "SELECT poster_mode, poster_url, backdrop_mode, backdrop_url, artwork_version FROM titles WHERE id = ?1;");
  q.bind(1, title_id);
  if (q.step()) a = ArtworkRow{q.text(0), q.text(1), q.text(2), q.text(3), q.int64(4)};
  return a;
}

json still(const std::string& title_id, const std::string& episode_id, std::int64_t version) {
  return image("library/" + title_id + "/" + episode_id + "/still", kStillWidths, std::size(kStillWidths), 640,
               9.0 / 16.0, version);
}

constexpr const char* kSummaryColumns =
    "t.id, t.kind, t.name, t.synopsis, t.year, t.maturity_rating, t.runtime_seconds, t.featured,"
    " (SELECT COUNT(DISTINCT season_number) FROM episodes e WHERE e.title_id = t.id AND e.status = 'published'),"
    " (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id AND e.status = 'published'),"
    " t.status, t.poster_mode, t.poster_url, t.backdrop_mode, t.backdrop_url, t.artwork_version, t.published_at, t.backdrop_focus,"
    // Published episodes that have something to play (18).
    " (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id AND e.status = 'published'"
    "   AND EXISTS (SELECT 1 FROM media_sources m WHERE m.episode_id = e.id)),"
    // A film has a source (19); genres in one go instead of one query per row (20).
    " EXISTS (SELECT 1 FROM media_sources m WHERE m.title_id = t.id AND m.episode_id IS NULL),"
    " (SELECT group_concat(genre, char(31)) FROM title_genres g WHERE g.title_id = t.id)";

// A title can be played: a movie has a source; a series has a published episode with one.
constexpr const char* kPlayable =
    "(CASE t.kind WHEN 'movie' THEN EXISTS (SELECT 1 FROM media_sources m WHERE m.title_id = t.id AND"
    " m.episode_id IS NULL) ELSE EXISTS (SELECT 1 FROM episodes e JOIN media_sources m ON m.episode_id = e.id"
    " WHERE e.title_id = t.id AND e.status = 'published') END)";

// Public queries only ever see published titles.
constexpr const char* kPublished = "t.status = 'published'";

std::vector<std::string> split_genres(const std::string& joined) {
  std::vector<std::string> out;
  std::size_t start = 0;
  while (!joined.empty() && start <= joined.size()) {
    const auto end = joined.find('\x1f', start);
    out.push_back(joined.substr(start, end == std::string::npos ? std::string::npos : end - start));
    if (end == std::string::npos) break;
    start = end + 1;
  }
  std::sort(out.begin(), out.end());
  return out;
}

json summary_from_row(const Statement& q) {
  const std::string id = q.text(0);
  const std::string kind = q.text(1);
  json j = {{"id", id},
            {"kind", kind},
            {"name", q.text(2)},
            {"synopsis", q.text(3)},
            {"year", q.int64(4)},
            {"maturityRating", q.text(5)},
            {"featured", q.int64(7) != 0},
            {"genres", q.is_null(20) ? std::vector<std::string>{} : split_genres(q.text(20))},
            {"poster", artwork(id, "poster", q.text(11), q.text(12), q.int64(15))},
            {"backdrop", artwork(id, "backdrop", q.text(13), q.text(14), q.int64(15))},
            {"backdropFocus", backdrop_focus_json(q.text(17))},
            {"publishedAt", q.is_null(16) ? json(nullptr) : json(q.int64(16))}};
  if (kind == "movie") {
    j["runtimeMinutes"] = q.is_null(6) ? 0 : (q.int64(6) + 59) / 60;
    j["runtimeSeconds"] = q.is_null(6) ? 0 : q.int64(6);
  } else {
    // Counts describe the episode list we hold (metadata); playableEpisodeCount says how
    // many of those can be watched. episodeCount 0 means the list is not known yet, which
    // the site shows differently from "known episodes, none playable".
    j["seasonCount"] = q.int64(8);
    j["episodeCount"] = q.int64(9);
    j["playableEpisodeCount"] = q.int64(18);
  }
  // Something can be played now (a film with a source, a series with a playable episode);
  // cards mark the rest as not available yet before anyone clicks.
  j["available"] = kind == "movie" ? q.int64(19) != 0 : q.int64(18) > 0;
  return j;
}

std::string like_pattern(const std::string& text) {
  std::string out = "%";
  for (const char c : text) {
    if (c == '%' || c == '_' || c == '\\') out += '\\';
    out += c;
  }
  return out + "%";
}

constexpr std::int64_t kRecentWindowMs = 90LL * 24 * 3600 * 1000;
// An episode counts as new when it was published at least an hour after its series.
constexpr std::int64_t kNewEpisodeGapMs = 3600LL * 1000;

// New Episodes: playable episodes of published series that arrived after the series
// itself, newest first, last 90 days.
json new_episodes(Database& db, std::int64_t now) {
  json out = json::array();
  auto q = db.prepare(
      "SELECT e.id, e.title_id, t.name, e.season_number, e.episode_number, e.name, e.runtime_seconds, e.has_still,"
      " e.published_at, t.backdrop_mode, t.backdrop_url, t.artwork_version"
      " FROM episodes e JOIN titles t ON t.id = e.title_id"
      " WHERE t.status = 'published' AND e.status = 'published' AND e.published_at IS NOT NULL"
      " AND e.published_at >= ?1 AND e.published_at >= COALESCE(t.published_at, 0) + ?2"
      " AND EXISTS (SELECT 1 FROM media_sources m WHERE m.episode_id = e.id)"
      " ORDER BY e.published_at DESC, e.season_number DESC, e.episode_number DESC LIMIT 20;");
  q.bind(1, now - kRecentWindowMs).bind(2, kNewEpisodeGapMs);
  while (q.step()) {
    const std::string title_id = q.text(1);
    const std::string episode_id = q.text(0);
    json still_image = q.int64(7) != 0 ? still(title_id, episode_id, q.int64(11))
                                       : artwork(title_id, "backdrop", q.text(9), q.text(10), q.int64(11));
    out.push_back({{"titleId", title_id},
                   {"titleName", q.text(2)},
                   {"id", episode_id},
                   {"season", q.int64(3)},
                   {"episode", q.int64(4)},
                   {"name", q.text(5)},
                   {"runtimeMinutes", (q.int64(6) + 59) / 60},
                   {"runtimeSeconds", q.int64(6)},
                   {"still", still_image},
                   {"publishedAt", q.int64(8)}});
  }
  return out;
}

json list_kind(Database& db, const std::string& kind, int limit) {
  json items = json::array();
  auto q = db.prepare(std::string("SELECT ") + kSummaryColumns +
                      " FROM titles t WHERE t.kind = ?1 AND " + kPublished +
                      " ORDER BY t.featured DESC, t.year DESC, t.name LIMIT ?2;");
  q.bind(1, kind).bind(2, limit);
  while (q.step()) items.push_back(summary_from_row(q));
  return items;
}
}  // namespace

json catalog_home(Database& db, std::int64_t now) {
  json featured = nullptr;
  {
    // The hero always offers something that plays.
    auto q = db.prepare(std::string("SELECT ") + kSummaryColumns + " FROM titles t WHERE " + kPublished + " AND " +
                        kPlayable + " ORDER BY t.featured DESC, t.published_at DESC, t.name LIMIT 1;");
    if (q.step()) featured = summary_from_row(q);
  }
  // Recently Added: playable titles by publication date, newest first, last 90 days.
  json recent = json::array();
  {
    auto q = db.prepare(std::string("SELECT ") + kSummaryColumns + " FROM titles t WHERE " + kPublished + " AND " +
                        kPlayable +
                        " AND t.published_at IS NOT NULL AND t.published_at >= ?1"
                        " ORDER BY t.published_at DESC, t.name LIMIT 20;");
    q.bind(1, now - kRecentWindowMs);
    while (q.step()) recent.push_back(summary_from_row(q));
  }
  return {{"featured", featured},
          {"recentlyAdded", recent},
          {"newEpisodes", new_episodes(db, now)},
          {"rows",
           json::array({{{"id", "films"}, {"name", "Films"}, {"titles", list_kind(db, "movie", 24)}},
                        {{"id", "series"}, {"name", "Series"}, {"titles", list_kind(db, "series", 24)}}})}};
}

json catalog_list(Database& db, const TitleQuery& query) {
  std::string where = std::string(" WHERE ") + kPublished;
  std::vector<std::variant<std::string, std::int64_t>> binds;
  auto param = [&](std::variant<std::string, std::int64_t> v) {
    binds.push_back(std::move(v));
    return "?" + std::to_string(binds.size());
  };

  std::string name_rank;
  if (!query.search.empty()) {
    const std::string pattern = like_pattern(query.search);
    const auto p = param(pattern);
    where += " AND (t.name LIKE " + p + " ESCAPE '\\' OR t.synopsis LIKE " + p +
             " ESCAPE '\\' OR EXISTS (SELECT 1 FROM title_genres g WHERE g.title_id = t.id AND g.genre LIKE " + p +
             " ESCAPE '\\') OR EXISTS (SELECT 1 FROM episodes e WHERE e.title_id = t.id AND e.status = 'published' AND e.name LIKE " + p +
             " ESCAPE '\\'))";
    name_rank = "(t.name LIKE " + p + " ESCAPE '\\')";
  }
  if (!query.kind.empty()) where += " AND t.kind = " + param(query.kind);
  if (!query.genre.empty()) {
    where += " AND EXISTS (SELECT 1 FROM title_genres g WHERE g.title_id = t.id AND g.genre = " + param(query.genre) +
             " COLLATE NOCASE)";
  }

  std::string order = " ORDER BY ";
  if (!name_rank.empty()) order += name_rank + " DESC, ";
  if (query.sort == "newest") order += "COALESCE(t.published_at, t.created_at) DESC, t.name";
  else if (query.sort == "year") order += "t.year DESC, t.name";
  else order += "t.name COLLATE NOCASE";

  auto bind_all = [&](Statement& st) {
    for (size_t i = 0; i < binds.size(); ++i) {
      std::visit([&](const auto& v) { st.bind(static_cast<int>(i + 1), v); }, binds[i]);
    }
  };

  std::int64_t total = 0;
  {
    auto q = db.prepare("SELECT COUNT(*) FROM titles t" + where + ";");
    bind_all(q);
    q.step();
    total = q.int64(0);
  }
  const auto limit_p = param(static_cast<std::int64_t>(query.limit));
  const auto offset_p = param(static_cast<std::int64_t>(query.offset));
  auto q = db.prepare(std::string("SELECT ") + kSummaryColumns + " FROM titles t" + where + order + " LIMIT " +
                      limit_p + " OFFSET " + offset_p + ";");
  bind_all(q);
  json items = json::array();
  while (q.step()) items.push_back(summary_from_row(q));
  return {{"items", items}, {"total", total}, {"limit", query.limit}, {"offset", query.offset}};
}

json catalog_genres(Database& db) {
  json out = json::array();
  auto q = db.prepare(
      "SELECT g.genre, COUNT(*) FROM title_genres g JOIN titles t ON t.id = g.title_id WHERE t.status = 'published'"
      " GROUP BY g.genre ORDER BY g.genre;");
  while (q.step()) out.push_back({{"name", q.text(0)}, {"count", q.int64(1)}});
  return out;
}

std::optional<json> catalog_title(Database& db, const std::string& id, bool include_drafts) {
  auto q = db.prepare(std::string("SELECT ") + kSummaryColumns + " FROM titles t WHERE t.id = ?1" +
                      (include_drafts ? "" : std::string(" AND ") + kPublished) + ";");
  q.bind(1, id);
  if (!q.step()) return std::nullopt;
  json j = summary_from_row(q);
  j["status"] = q.text(10);
  {
    // Film credits and licence (from the title folder), shown apart from the site footer.
    auto c = db.prepare("SELECT credits FROM titles WHERE id = ?1;");
    c.bind(1, id);
    j["credits"] = nullptr;
    if (c.step() && !c.text(0).empty()) {
      try {
        j["credits"] = json::parse(c.text(0));
      } catch (const std::exception&) {
      }
    }
  }
  const std::int64_t version = q.int64(15);
  const json fallback_still = j["backdrop"];
  if (j["kind"] == "series") {
    json seasons = json::array();
    auto e = db.prepare(
        "SELECT e.id, e.season_number, e.episode_number, e.name, e.synopsis, e.runtime_seconds, e.has_still,"
        " EXISTS (SELECT 1 FROM media_sources m WHERE m.episode_id = e.id), e.status"
        " FROM episodes e WHERE e.title_id = ?1" +
        std::string(include_drafts ? "" : " AND e.status = 'published'") +
        " ORDER BY e.season_number, e.episode_number;");
    e.bind(1, id);
    while (e.step()) {
      const auto season = e.int64(1);
      if (seasons.empty() || seasons.back()["season"] != season) {
        seasons.push_back({{"season", season}, {"episodes", json::array()}});
      }
      json episode = {{"id", e.text(0)},
                      {"season", season},
                      {"episode", e.int64(2)},
                      {"name", e.text(3)},
                      {"synopsis", e.text(4)},
                      {"runtimeMinutes", (e.int64(5) + 59) / 60},
                      {"runtimeSeconds", e.int64(5)},
                      {"available", e.int64(7) != 0}};
      if (include_drafts) episode["status"] = e.text(8);
      episode["still"] = e.int64(6) != 0 ? still(id, e.text(0), version) : fallback_still;
      seasons.back()["episodes"].push_back(episode);
    }
    j["seasons"] = seasons;
  } else {
    auto m = db.prepare("SELECT 1 FROM media_sources WHERE title_id = ?1 AND episode_id IS NULL LIMIT 1;");
    m.bind(1, id);
    j["available"] = m.step();
  }
  return j;
}

std::optional<json> playback_info(Database& db, const std::string& title_id,
                                  const std::optional<std::string>& requested_episode, bool include_drafts) {
  // Public playback sees published titles and episodes only; the Owner Panel preview
  // (include_drafts) can play drafts before they are published.
  const std::string episode_filter = include_drafts ? "" : " AND status = 'published'";
  std::string kind;
  std::string name;
  std::int64_t runtime = 0;
  {
    auto q = db.prepare(
        std::string("SELECT kind, name, COALESCE(runtime_seconds, 0) FROM titles WHERE id = ?1") +
        (include_drafts ? "" : " AND status = 'published'") + ";");
    q.bind(1, title_id);
    if (!q.step()) return std::nullopt;
    kind = q.text(0);
    name = q.text(1);
    runtime = q.int64(2);
  }

  const ArtworkRow art = load_artwork(db, title_id);
  json result = {{"titleId", title_id},
                 {"titleName", name},
                 {"kind", kind},
                 {"backdrop", artwork(title_id, "backdrop", art.backdrop_mode, art.backdrop_url, art.version)}};
  std::optional<std::string> episode_id;
  if (kind == "series") {
    auto q = requested_episode
                 ? db.prepare(
                       "SELECT id, season_number, episode_number, name, runtime_seconds FROM episodes"
                       " WHERE title_id = ?1 AND id = ?2" + episode_filter + ";")
                 : db.prepare(
                       "SELECT id, season_number, episode_number, name, runtime_seconds FROM episodes"
                       " WHERE title_id = ?1" + episode_filter + " ORDER BY season_number, episode_number LIMIT 1;");
    q.bind(1, title_id);
    if (requested_episode) q.bind(2, *requested_episode);
    if (!q.step()) return std::nullopt;
    episode_id = q.text(0);
    const auto season = q.int64(1);
    const auto number = q.int64(2);
    runtime = q.int64(4);
    result["episode"] = {{"id", *episode_id}, {"season", season}, {"episode", number}, {"name", q.text(3)}};

    auto next = db.prepare(
        "SELECT id, season_number, episode_number, name,"
        " EXISTS (SELECT 1 FROM media_sources m WHERE m.episode_id = episodes.id) FROM episodes WHERE title_id = ?1" +
        episode_filter +
        " AND (season_number > ?2 OR (season_number = ?2 AND episode_number > ?3))"
        " ORDER BY season_number, episode_number LIMIT 1;");
    next.bind(1, title_id).bind(2, season).bind(3, number);
    result["nextEpisode"] = nullptr;
    if (next.step()) {
      // available: false when the next episode is listed but has nothing to play yet; the
      // player then neither counts down to it nor queues it in Continue Watching.
      result["nextEpisode"] = {{"id", next.text(0)},
                               {"season", next.int64(1)},
                               {"episode", next.int64(2)},
                               {"name", next.text(3)},
                               {"available", next.int64(4) != 0}};
    }
    auto previous = db.prepare(
        "SELECT id, season_number, episode_number, name FROM episodes WHERE title_id = ?1" + episode_filter +
        " AND (season_number < ?2 OR (season_number = ?2 AND episode_number < ?3))"
        " ORDER BY season_number DESC, episode_number DESC LIMIT 1;");
    previous.bind(1, title_id).bind(2, season).bind(3, number);
    result["previousEpisode"] = nullptr;
    if (previous.step()) {
      result["previousEpisode"] = {{"id", previous.text(0)},
                                   {"season", previous.int64(1)},
                                   {"episode", previous.int64(2)},
                                   {"name", previous.text(3)}};
    }
  } else if (requested_episode) {
    return std::nullopt;
  } else {
    result["episode"] = nullptr;
    result["nextEpisode"] = nullptr;
    result["previousEpisode"] = nullptr;
  }
  result["durationSeconds"] = runtime;

  auto owner_clause = std::string(episode_id ? "episode_id = ?2" : "episode_id IS NULL");
  json sources = json::array();
  {
    // Lower position plays first; the Owner Panel orders sources. HLS before MP4 on ties.
    auto q = db.prepare("SELECT id, kind, path, origin, label FROM media_sources WHERE title_id = ?1 AND " +
                        owner_clause + " ORDER BY position, CASE kind WHEN 'hls' THEN 0 ELSE 1 END, id;");
    q.bind(1, title_id);
    if (episode_id) q.bind(2, *episode_id);
    while (q.step()) {
      const std::string source_kind = q.text(1);
      const bool remote = q.text(3) == "remote";
      sources.push_back({{"id", q.int64(0)},
                         {"type", source_kind},
                         {"url", remote ? q.text(2) : kMediaPrefix + q.text(2)},
                         {"label", q.text(4)},
                         {"origin", remote ? "remote" : "library"},
                         {"mimeType", source_kind == "hls" ? "application/vnd.apple.mpegurl" : "video/mp4"}});
    }
  }
  json captions = json::array();
  {
    auto q = db.prepare("SELECT language, label, path, is_default FROM caption_tracks WHERE title_id = ?1 AND " +
                        owner_clause + " ORDER BY is_default DESC, label;");
    q.bind(1, title_id);
    if (episode_id) q.bind(2, *episode_id);
    while (q.step()) {
      captions.push_back({{"language", q.text(0)},
                          {"label", q.text(1)},
                          {"url", kMediaPrefix + q.text(2)},
                          {"default", q.int64(3) != 0}});
    }
  }
  result["sources"] = sources;
  result["captions"] = captions;
  return result;
}

}  // namespace milf
