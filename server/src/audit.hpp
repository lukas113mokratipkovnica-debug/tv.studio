#pragma once

#include <cstdint>
#include <string>

#include <json.hpp>

#include "database.hpp"

namespace milf {

// Appends an entry to the audit log. `role` is owner, moderator or console; `audit_id` is
// the session's non-secret correlation ID (or a console label). Never pass secrets.
void record_audit(Database& db, std::int64_t at, const std::string& role, const std::string& audit_id,
                  const std::string& action, const std::string& target, const std::string& detail);

// Newest first. `role_filter` is "" for all roles.
nlohmann::json list_audit(Database& db, const std::string& role_filter, int limit);

}  // namespace milf
