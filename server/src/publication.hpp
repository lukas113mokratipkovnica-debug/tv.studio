#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include <json.hpp>

#include "database.hpp"

namespace milf {

// Publication checks for titles and episodes that came from catalog discovery. Such an
// item is published only when all three hold:
//   1. it has an approved playback source (added by the owner or imported locally),
//   2. the owner confirmed streaming permission (with a short note, e.g. a licence ref),
//   3. a playback check succeeded after the last source change.
// Library imports and titles the owner created by hand are not gated (unchanged).
struct Readiness {
  bool gated = false;          // True for discovery titles and episodes.
  bool has_source = false;
  bool rights_confirmed = false;
  bool playback_checked = false;
  std::string rights_note;
  std::optional<std::int64_t> rights_confirmed_at;
  std::optional<std::int64_t> playback_checked_at;
  std::vector<std::string> missing;  // English, one line per unmet check.

  bool ready() const { return missing.empty(); }
  nlohmann::json to_json() const;
};

// episode_id is nullopt for a movie (or the series itself).
Readiness publication_readiness(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id);

void record_rights(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                   bool confirmed, const std::string& note, const std::string& by, std::int64_t now);
// Records a successful playback check of a source that belongs to the title or episode.
// Returns false when the source does not belong to it.
bool record_playback_check(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                           std::int64_t source_id, std::int64_t now);
// A source was added, changed, or removed: the previous playback check no longer counts.
void clear_playback_check(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id);

}  // namespace milf
