#pragma once

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>

#include <json.hpp>

#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"

namespace milf {

// Adds a playback error to its operational report (one open report per title, episode
// and error code). A new error after a report was resolved opens a new report. Must be
// called inside the caller's write transaction.
void record_incident(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                     const std::string& code, const std::string& message, std::int64_t now);

// Reports for the monitoring queue, newest activity first. `status` is "active" (open and
// acknowledged), "open", "acknowledged", "resolved" or "all". Owners also get the sample
// error message and raw IDs; moderators get only what they need to triage.
nlohmann::json list_incidents(Database& db, Role role, const std::string& status, int limit);

enum class IncidentAction { acknowledge, resolve, reopen, note };
std::optional<IncidentAction> parse_incident_action(const std::string& name);

struct IncidentUpdateResult {
  bool found = false;
  std::string error;  // English message for an invalid transition.
  nlohmann::json incident;
};

IncidentUpdateResult update_incident(Database& db, std::int64_t id, IncidentAction action, const std::string& note,
                                     const AccessIdentity& actor, std::int64_t now);

// Live viewers: total and per title (sessions with a heartbeat in the last 90 seconds).
nlohmann::json live_overview(Database& db, std::int64_t now);

// Owner-only: catalog health (titles without playable sources, missing artwork, drafts),
// system health (schema, database and WAL size, media disk space, uptime) and access status.
nlohmann::json owner_overview(Database& db, const Config& config, std::int64_t started_at, std::int64_t now);

}  // namespace milf
