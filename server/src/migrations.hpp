#pragma once

#include <filesystem>
#include <optional>

#include "database.hpp"

namespace milf {

// Applies pending schema migrations in order. Safe to run repeatedly; returns the
// number of migrations applied by this call.
// When `backup_path` is given and the database already holds an applied schema, a
// consistent copy is written there (VACUUM INTO) before the first pending migration.
// `up_to` stops after that version (tests use it to build an older schema).
int run_migrations(Database& db, const std::optional<std::filesystem::path>& backup_path = std::nullopt,
                   int up_to = 1 << 30);

// "<database>.pre-v<version>-<UTC timestamp>.bak" next to the database file.
std::filesystem::path migration_backup_path(const std::filesystem::path& database_path, int next_version);

// Highest migration version defined in the source code.
int latest_migration_version();

}  // namespace milf
