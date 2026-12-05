#pragma once

#include "database.hpp"

namespace milf {

// Applies pending schema migrations in order. Safe to run repeatedly; returns the
// number of migrations applied by this call.
int run_migrations(Database& db);

// Highest migration version defined in the source code.
int latest_migration_version();

}  // namespace milf
