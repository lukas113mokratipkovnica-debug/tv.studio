#include "operations.hpp"

#include <system_error>

#include "audit.hpp"
#include "migrations.hpp"

namespace milf {
namespace {
using nlohmann::json;
namespace fs = std::filesystem;

constexpr std::int64_t kActiveWindowMs = 90 * 1000;

const char* kIncidentColumns =
    "i.id, i.title_id, i.episode_id, COALESCE(t.name, i.title_id), e.season_number, e.episode_number, e.name,"
    " i.code, i.status, i.first_seen_at, i.last_seen_at, i.occurrences, i.sample_message, i.acknowledged_at,"
    " i.acknowledged_by, i.resolved_at, i.resolved_by, i.note, i.note_updated_at, i.note_by";

std::optional<std::int64_t> opt_int(const Statement& q, int col) {
  if (q.is_null(col)) return std::nullopt;
  return q.int64(col);
}

json nullable(const std::optional<std::int64_t>& v) { return v ? json(*v) : json(nullptr); }
json nullable(const std::optional<std::string>& v) { return v ? json(*v) : json(nullptr); }

json incident_from_row(const Statement& q, Role role) {
  json episode = nullptr;
  if (!q.is_null(4)) {
    episode = {{"season", q.int64(4)}, {"episode", q.int64(5)}, {"name", q.text(6)}};
  }
  json j = {{"id", q.int64(0)},
            {"titleName", q.text(3)},
            {"episode", episode},
            {"code", q.text(7)},
            {"status", q.text(8)},
            {"firstSeenAt", q.int64(9)},
            {"lastSeenAt", q.int64(10)},
            {"occurrences", q.int64(11)},
            {"acknowledgedAt", nullable(opt_int(q, 13))},
            {"acknowledgedBy", nullable(q.optional_text(14))},
            {"resolvedAt", nullable(opt_int(q, 15))},
            {"resolvedBy", nullable(q.optional_text(16))},
            {"note", q.text(17)},
            {"noteUpdatedAt", nullable(opt_int(q, 18))},
            {"noteBy", nullable(q.optional_text(19))}};
  if (role == Role::owner) {
    j["titleId"] = q.text(1);
    j["episodeId"] = nullable(q.optional_text(2));
    j["sampleMessage"] = q.text(12);
  }
  return j;
}

std::optional<json> load_incident(Database& db, std::int64_t id, Role role) {
  auto q = db.prepare(std::string("SELECT ") + kIncidentColumns +
                      " FROM incidents i LEFT JOIN titles t ON t.id = i.title_id"
                      " LEFT JOIN episodes e ON e.id = i.episode_id WHERE i.id = ?1;");
  q.bind(1, id);
  if (!q.step()) return std::nullopt;
  return incident_from_row(q, role);
}

std::int64_t size_of(const fs::path& p) {
  std::error_code ec;
  const auto size = fs::file_size(p, ec);
  return ec ? 0 : static_cast<std::int64_t>(size);
}

bool has_library_image(const Config& config, const std::string& title_id, const char* name) {
  std::error_code ec;
  return fs::exists(config.media_root / "library" / title_id / (std::string(name) + "-480.jpg"), ec) ||
         fs::exists(config.media_root / "library" / title_id / (std::string(name) + "-1280.jpg"), ec);
}
}  // namespace

void record_incident(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                     const std::string& code, const std::string& message, std::int64_t now) {
  db.prepare(
        "INSERT INTO incidents (title_id, episode_id, code, status, first_seen_at, last_seen_at, occurrences,"
        " sample_message) VALUES (?1, ?2, ?3, 'open', ?4, ?4, 1, ?5)"
        " ON CONFLICT(title_id, COALESCE(episode_id, ''), code) WHERE status != 'resolved'"
        " DO UPDATE SET last_seen_at = MAX(last_seen_at, excluded.last_seen_at), occurrences = occurrences + 1,"
        " sample_message = excluded.sample_message;")
      .bind(1, title_id)
      .bind(2, episode_id)
      .bind(3, code)
      .bind(4, now)
      .bind(5, message.substr(0, 300))
      .run();
}

json list_incidents(Database& db, Role role, const std::string& status, int limit) {
  std::string where;
  if (status == "active") where = " WHERE i.status IN ('open', 'acknowledged')";
  else if (status == "open") where = " WHERE i.status = 'open'";
  else if (status == "acknowledged") where = " WHERE i.status = 'acknowledged'";
  else if (status == "resolved") where = " WHERE i.status = 'resolved'";
  // "all": no filter. Only these fixed strings are ever appended to the SQL.
  auto q = db.prepare(std::string("SELECT ") + kIncidentColumns +
                      " FROM incidents i LEFT JOIN titles t ON t.id = i.title_id"
                      " LEFT JOIN episodes e ON e.id = i.episode_id" +
                      where +
                      " ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,"
                      " i.last_seen_at DESC LIMIT ?1;");
  q.bind(1, static_cast<std::int64_t>(limit));
  json items = json::array();
  while (q.step()) items.push_back(incident_from_row(q, role));
  json counts = {{"open", 0}, {"acknowledged", 0}, {"resolved", 0}};
  auto c = db.prepare("SELECT status, COUNT(*) FROM incidents GROUP BY status;");
  while (c.step()) counts[c.text(0)] = c.int64(1);
  return {{"items", items}, {"counts", counts}};
}

std::optional<IncidentAction> parse_incident_action(const std::string& name) {
  if (name == "acknowledge") return IncidentAction::acknowledge;
  if (name == "resolve") return IncidentAction::resolve;
  if (name == "reopen") return IncidentAction::reopen;
  if (name == "note") return IncidentAction::note;
  return std::nullopt;
}

IncidentUpdateResult update_incident(Database& db, std::int64_t id, IncidentAction action, const std::string& note,
                                     const AccessIdentity& actor, std::int64_t now) {
  IncidentUpdateResult r;
  const std::string by = std::string(role_name(actor.role)) + " " + actor.audit_id;
  Transaction tx(db);
  std::string status;
  std::string title_id;
  std::string code;
  std::optional<std::string> episode_id;
  {
    auto q = db.prepare("SELECT status, title_id, code, episode_id FROM incidents WHERE id = ?1;");
    q.bind(1, id);
    if (!q.step()) return r;
    status = q.text(0);
    title_id = q.text(1);
    code = q.text(2);
    episode_id = q.optional_text(3);
  }
  r.found = true;
  std::string audit_action;
  switch (action) {
    case IncidentAction::acknowledge:
      if (status != "open") {
        r.error = "Only open reports can be acknowledged.";
        return r;
      }
      db.prepare("UPDATE incidents SET status = 'acknowledged', acknowledged_at = ?1, acknowledged_by = ?2 WHERE id = ?3;")
          .bind(1, now).bind(2, by).bind(3, id).run();
      audit_action = "incident.acknowledged";
      break;
    case IncidentAction::resolve:
      if (status == "resolved") {
        r.error = "This report is already resolved.";
        return r;
      }
      db.prepare("UPDATE incidents SET status = 'resolved', resolved_at = ?1, resolved_by = ?2 WHERE id = ?3;")
          .bind(1, now).bind(2, by).bind(3, id).run();
      audit_action = "incident.resolved";
      break;
    case IncidentAction::reopen: {
      if (status != "resolved") {
        r.error = "Only resolved reports can be reopened.";
        return r;
      }
      // Another active report for the same problem may have started since; keep one.
      auto dup = db.prepare(
          "SELECT 1 FROM incidents WHERE status != 'resolved' AND title_id = ?1 AND COALESCE(episode_id, '') = ?2"
          " AND code = ?3;");
      dup.bind(1, title_id).bind(2, episode_id.value_or("")).bind(3, code);
      if (dup.step()) {
        r.error = "A newer active report already exists for this problem.";
        return r;
      }
      db.prepare("UPDATE incidents SET status = 'open', resolved_at = NULL, resolved_by = NULL WHERE id = ?1;")
          .bind(1, id).run();
      audit_action = "incident.reopened";
      break;
    }
    case IncidentAction::note:
      break;
  }
  if (action == IncidentAction::note || !note.empty()) {
    db.prepare("UPDATE incidents SET note = ?1, note_updated_at = ?2, note_by = ?3 WHERE id = ?4;")
        .bind(1, note).bind(2, now).bind(3, by).bind(4, id).run();
    if (action == IncidentAction::note) audit_action = "incident.note_updated";
  }
  record_audit(db, now, role_name(actor.role), actor.audit_id, audit_action, "incident #" + std::to_string(id),
               note.empty() ? "" : "note: " + note.substr(0, 120));
  tx.commit();
  r.incident = *load_incident(db, id, actor.role);
  return r;
}

json live_overview(Database& db, std::int64_t now) {
  json titles = json::array();
  std::int64_t total = 0;
  auto q = db.prepare(
      "SELECT s.title_id, COALESCE(t.name, s.title_id), COUNT(*) FROM playback_sessions s"
      " LEFT JOIN titles t ON t.id = s.title_id WHERE s.active = 1 AND s.last_event_at > ?1"
      " GROUP BY s.title_id ORDER BY COUNT(*) DESC, 2 LIMIT 20;");
  q.bind(1, now - kActiveWindowMs);
  while (q.step()) {
    total += q.int64(2);
    titles.push_back({{"titleName", q.text(1)}, {"viewers", q.int64(2)}});
  }
  json errors_hour;
  {
    auto e = db.prepare("SELECT COUNT(*) FROM playback_errors WHERE occurred_at > ?1;");
    e.bind(1, now - 3600 * 1000);
    e.step();
    errors_hour = e.int64(0);
  }
  return {{"watchingNow", total}, {"byTitle", titles}, {"errorsLastHour", errors_hour}, {"at", now}};
}

json owner_overview(Database& db, const Config& config, std::int64_t started_at, std::int64_t now) {
  json problems = json::array();
  std::int64_t published = 0;
  std::int64_t drafts = 0;
  std::int64_t episodes = 0;
  std::int64_t remote_sources = 0;
  {
    auto q = db.prepare(
        "SELECT t.id, t.name, t.kind, t.status, t.poster_mode, t.backdrop_mode,"
        " (SELECT COUNT(*) FROM media_sources m WHERE m.title_id = t.id AND m.episode_id IS NULL),"
        " (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id),"
        " (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id AND NOT EXISTS"
        "   (SELECT 1 FROM media_sources m WHERE m.episode_id = e.id))"
        " FROM titles t ORDER BY t.name;");
    while (q.step()) {
      const std::string id = q.text(0);
      const std::string name = q.text(1);
      const bool movie = q.text(2) == "movie";
      (q.text(3) == "published" ? published : drafts) += 1;
      episodes += q.int64(7);
      auto add = [&](const std::string& code, const std::string& message) {
        problems.push_back({{"titleId", id}, {"titleName", name}, {"code", code}, {"message", message}});
      };
      if (movie && q.int64(6) == 0) add("no_source", "The movie has no video source.");
      if (!movie && q.int64(7) == 0) add("no_episodes", "The series has no episodes.");
      if (!movie && q.int64(8) > 0) add("episode_without_source", std::to_string(q.int64(8)) + " episode(s) have no video source.");
      const std::string poster = q.text(4);
      const std::string backdrop = q.text(5);
      if (poster == "none" || (poster == "library" && !has_library_image(config, id, "poster"))) {
        add("missing_poster", "The poster is missing.");
      }
      if (backdrop == "none" || (backdrop == "library" && !has_library_image(config, id, "backdrop"))) {
        add("missing_backdrop", "The backdrop is missing.");
      }
    }
  }
  {
    auto q = db.prepare("SELECT COUNT(*) FROM media_sources WHERE origin = 'remote';");
    q.step();
    remote_sources = q.int64(0);
  }
  const auto access = access_status(db, now);
  std::error_code ec;
  const auto space = fs::space(config.media_root, ec);
  const fs::path wal = config.database_path.string() + "-wal";
  return {{"catalog",
           {{"published", published},
            {"drafts", drafts},
            {"episodes", episodes},
            {"remoteSources", remote_sources},
            {"problems", problems}}},
          {"system",
           {{"schemaVersion", latest_migration_version()},
            {"databaseBytes", size_of(config.database_path)},
            {"walBytes", size_of(wal)},
            {"mediaFreeBytes", ec ? json(nullptr) : json(static_cast<std::int64_t>(space.available))},
            {"uptimeSeconds", (now - started_at) / 1000},
            {"environment", config.app_env},
            {"mediaAllowedOrigins", config.media_allowed_origins}}},
          {"access",
           {{"ownerConfigured", access.owner_configured},
            {"moderatorConfigured", access.moderator_configured},
            {"ownerPasswordUpdatedAt", access.owner_updated_at},
            {"moderatorPasswordUpdatedAt", access.moderator_updated_at},
            {"ownerSessions", access.owner_sessions},
            {"moderatorSessions", access.moderator_sessions}}}};
}

}  // namespace milf
