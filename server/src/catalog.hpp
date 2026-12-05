#pragma once

#include <cstdint>
#include <optional>
#include <string>

#include <json.hpp>

#include "database.hpp"

namespace milf {

// Fixed artwork renditions produced by the importer. Keeping them in one place lets the
// API describe responsive images (srcset) without storing per-file metadata.
inline constexpr int kPosterWidths[] = {240, 360, 480, 720};      // 2:3
inline constexpr int kBackdropWidths[] = {640, 960, 1280, 1920};  // 16:9
inline constexpr int kStillWidths[] = {320, 640};                 // 16:9

struct TitleQuery {
  std::string search;
  std::string kind;   // "", "movie" or "series"
  std::string genre;  // "" for all
  std::string sort = "name";  // name | newest | year
  int limit = 48;
  int offset = 0;
};

const std::string& media_prefix();
// Backdrop focal point. Stored as "x y" (whole percentages, 0-100); the API returns
// {"x": 62, "y": 35} or null. parse_backdrop_focus accepts that object (or null, which
// clears it) and returns the stored form, or nullopt when the value is invalid.
nlohmann::json backdrop_focus_json(const std::string& stored);
std::optional<std::string> parse_backdrop_focus(const nlohmann::json& value);
// Home: hero, Recently Added and New Episodes shelves (by publication date), and rows.
nlohmann::json catalog_home(Database& db, std::int64_t now);
nlohmann::json catalog_list(Database& db, const TitleQuery& query);
nlohmann::json catalog_genres(Database& db);
// Published titles only unless include_drafts (Owner Panel preview).
std::optional<nlohmann::json> catalog_title(Database& db, const std::string& id, bool include_drafts = false);
// Sources, captions and next-episode data for a movie or an episode.
// Published only unless include_drafts (Owner Panel preview).
std::optional<nlohmann::json> playback_info(Database& db, const std::string& title_id,
                                            const std::optional<std::string>& episode_id, bool include_drafts = false);

}  // namespace milf
