#include "publication.hpp"

namespace milf {
namespace {
std::string episode_key(const std::optional<std::string>& episode_id) { return episode_id.value_or(""); }

void ensure_row(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  db.prepare("INSERT OR IGNORE INTO publication_checks (title_id, episode_key) VALUES (?1, ?2);")
      .bind(1, title_id)
      .bind(2, episode_key(episode_id))
      .run();
}
}  // namespace

nlohmann::json Readiness::to_json() const {
  return {{"gated", gated},
          {"hasSource", has_source},
          {"rightsConfirmed", rights_confirmed},
          {"rightsNote", rights_note},
          {"rightsConfirmedAt", rights_confirmed_at ? nlohmann::json(*rights_confirmed_at) : nlohmann::json(nullptr)},
          {"playbackChecked", playback_checked},
          {"playbackCheckedAt", playback_checked_at ? nlohmann::json(*playback_checked_at) : nlohmann::json(nullptr)},
          {"ready", ready()},
          {"missing", missing}};
}

Readiness publication_readiness(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  Readiness r;
  {
    auto q = episode_id ? db.prepare(
                              "SELECT CASE WHEN e.origin = 'discovery' OR t.origin = 'discovery' THEN 1 ELSE 0 END"
                              " FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.id = ?2 AND t.id = ?1;")
                        : db.prepare("SELECT CASE WHEN origin = 'discovery' THEN 1 ELSE 0 END FROM titles WHERE id = ?1;");
    q.bind(1, title_id);
    if (episode_id) q.bind(2, *episode_id);
    if (q.step()) r.gated = q.int64(0) != 0;
  }
  {
    auto q = db.prepare(std::string("SELECT 1 FROM media_sources WHERE title_id = ?1 AND ") +
                        (episode_id ? "episode_id = ?2" : "episode_id IS NULL") + " LIMIT 1;");
    q.bind(1, title_id);
    if (episode_id) q.bind(2, *episode_id);
    r.has_source = q.step();
  }
  {
    auto q = db.prepare(
        "SELECT rights_confirmed_at, rights_note, playback_checked_at, playback_source_id FROM publication_checks"
        " WHERE title_id = ?1 AND episode_key = ?2;");
    q.bind(1, title_id).bind(2, episode_key(episode_id));
    if (q.step()) {
      if (!q.is_null(0)) r.rights_confirmed_at = q.int64(0);
      r.rights_note = q.text(1);
      if (!q.is_null(2)) {
        // The check only counts while the checked source still exists.
        auto s = db.prepare("SELECT 1 FROM media_sources WHERE id = ?1;");
        s.bind(1, q.int64(3));
        if (s.step()) r.playback_checked_at = q.int64(2);
      }
    }
  }
  // A series has no source of its own: it is playable through its episodes, so the
  // source and playback checks are met when one of its episodes passed them.
  if (!episode_id && !r.has_source) {
    auto k = db.prepare("SELECT kind FROM titles WHERE id = ?1;");
    k.bind(1, title_id);
    if (k.step() && k.text(0) == "series") {
      auto q = db.prepare(
          "SELECT MAX(pc.playback_checked_at), COUNT(m.id) FROM episodes e"
          " JOIN media_sources m ON m.episode_id = e.id"
          " LEFT JOIN publication_checks pc ON pc.title_id = e.title_id AND pc.episode_key = e.id"
          "  AND pc.playback_source_id = m.id"
          " WHERE e.title_id = ?1;");
      q.bind(1, title_id);
      if (q.step()) {
        r.has_source = q.int64(1) > 0;
        if (!q.is_null(0) && !r.playback_checked_at) r.playback_checked_at = q.int64(0);
      }
    }
  }
  r.rights_confirmed = r.rights_confirmed_at.has_value();
  r.playback_checked = r.playback_checked_at.has_value();
  if (r.gated) {
    if (!r.has_source) r.missing.push_back("Add an approved playback source.");
    // (For a series: to one of its episodes.)
    if (!r.rights_confirmed) r.missing.push_back("Confirm that you have permission to stream it.");
    if (!r.playback_checked) r.missing.push_back("Preview it until playback starts (playback check).");
  }
  return r;
}

void record_rights(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                   bool confirmed, const std::string& note, const std::string& by, std::int64_t now) {
  ensure_row(db, title_id, episode_id);
  db.prepare(
        "UPDATE publication_checks SET rights_confirmed_at = ?3, rights_note = ?4, rights_by = ?5"
        " WHERE title_id = ?1 AND episode_key = ?2;")
      .bind(1, title_id)
      .bind(2, episode_key(episode_id))
      .bind(3, confirmed ? std::optional<std::int64_t>(now) : std::nullopt)
      .bind(4, confirmed ? note : std::string())
      .bind(5, confirmed ? by : std::string())
      .run();
}

bool record_playback_check(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                           std::int64_t source_id, std::int64_t now) {
  auto q = db.prepare(std::string("SELECT 1 FROM media_sources WHERE id = ?1 AND title_id = ?2 AND ") +
                      (episode_id ? "episode_id = ?3" : "episode_id IS NULL") + ";");
  q.bind(1, source_id).bind(2, title_id);
  if (episode_id) q.bind(3, *episode_id);
  if (!q.step()) return false;
  ensure_row(db, title_id, episode_id);
  db.prepare(
        "UPDATE publication_checks SET playback_checked_at = ?3, playback_source_id = ?4"
        " WHERE title_id = ?1 AND episode_key = ?2;")
      .bind(1, title_id)
      .bind(2, episode_key(episode_id))
      .bind(3, now)
      .bind(4, source_id)
      .run();
  return true;
}

void clear_playback_check(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  db.prepare(
        "UPDATE publication_checks SET playback_checked_at = NULL, playback_source_id = NULL"
        " WHERE title_id = ?1 AND episode_key = ?2;")
      .bind(1, title_id)
      .bind(2, episode_key(episode_id))
      .run();
}

}  // namespace milf
