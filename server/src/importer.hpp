#pragma once

#include <filesystem>
#include <string>

#include "config.hpp"
#include "database.hpp"

namespace milf {

struct ImportOptions {
  bool skip_existing = false;  // Leave titles that are already in the catalog untouched.
  bool force_media = false;    // Rebuild media files even when they are up to date.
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
ImportResult import_title(const Config& config, Database& db, const std::filesystem::path& folder,
                          const ImportOptions& options);

}  // namespace milf
