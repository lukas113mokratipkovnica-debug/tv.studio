#include "audit.hpp"

namespace milf {

void record_audit(Database& db, std::int64_t at, const std::string& role, const std::string& audit_id,
                  const std::string& action, const std::string& target, const std::string& detail) {
  db.prepare("INSERT INTO audit_log (at, role, audit_id, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6);")
      .bind(1, at)
      .bind(2, role)
      .bind(3, audit_id.substr(0, 64))
      .bind(4, action)
      .bind(5, target.substr(0, 200))
      .bind(6, detail.substr(0, 500))
      .run();
}

nlohmann::json list_audit(Database& db, const std::string& role_filter, int limit) {
  nlohmann::json out = nlohmann::json::array();
  auto q = db.prepare(
      "SELECT id, at, role, audit_id, action, target, detail FROM audit_log"
      " WHERE (?1 = '' OR role = ?1) ORDER BY at DESC, id DESC LIMIT ?2;");
  q.bind(1, role_filter).bind(2, static_cast<std::int64_t>(limit));
  while (q.step()) {
    out.push_back({{"id", q.int64(0)},
                   {"at", q.int64(1)},
                   {"role", q.text(2)},
                   {"auditId", q.text(3)},
                   {"action", q.text(4)},
                   {"target", q.text(5)},
                   {"detail", q.text(6)}});
  }
  return out;
}

}  // namespace milf
