#pragma once

#include <filesystem>
#include <string>

#include "config.hpp"
#include "database.hpp"

namespace milf {

struct ImportOptions {
  bool skip_existing = false;  // Leave titles that are already in the catalog untouched.
  bool force_media = false;    // Rebuild media files even when they are up to date.
  // When the title already exists, keep its name, synopsis, year, rating, genres, focal
  // point and status (owner edits) and refresh only media, runtime, credits and artwork.
  bool preserve_owner_edits = false;
};

struct ImportResult {
  std::string title_id;
  std::string name;
  bool skipped = false;
  int episodes = 0;
};

// Imports a title folder containing title.json (see README, "Add your first movie or
// episode"). Media is written below <MEDIA_ROOT>/library/<id>/ and the catalog rows
// are replaced in one transaction. Throws std::runtime_error with an English message.
// Writes <dest_base>-<width>.jpg for each width, cropped to the aspect ratio (height /
// width). Skips up-to-date files unless force. Throws std::runtime_error on failure.
void make_renditions(const std::filesystem::path& source, const std::filesystem::path& dest_base, const int* widths,
                     size_t count, double aspect, bool force);

ImportResult import_title(const Config& config, Database& db, const std::filesystem::path& folder,
                          const ImportOptions& options);

}  // namespace milf
