#include "auth.hpp"

#include <algorithm>
#include <stdexcept>

#include "audit.hpp"
#include "security.hpp"

namespace milf {
namespace {
constexpr int kMaxFailuresPerAddress = 5;
constexpr int kMaxFailuresGlobal = 200;  // Bounds distributed guessing of a shared password.
constexpr std::int64_t kWindowMs = 15 * 60 * 1000;

// Verifying against a fixed hash when a role has no credential keeps response times the
// same whether or not a role is configured.
const std::string& dummy_hash() {
  static const std::string hash = hash_password("milf-studios-timing-equalizer");
  return hash;
}

std::optional<std::string> stored_hash(Database& db, Role role) {
  auto q = db.prepare("SELECT password_hash FROM access_credentials WHERE role = ?1;");
  q.bind(1, std::string(role_name(role)));
  if (!q.step()) return std::nullopt;
  return q.text(0);
}

std::string new_audit_id(Role role) {
  // 6 characters from an unambiguous alphabet; not a secret, only a correlation label.
  static constexpr char kAlphabet[] = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const auto bytes = random_bytes(6);
  std::string id = role == Role::owner ? "OWN-" : "MOD-";
  for (const auto b : bytes) id += kAlphabet[static_cast<unsigned char>(b) % 32];
  return id;
}
}  // namespace

const char* role_name(Role role) { return role == Role::owner ? "owner" : "moderator"; }

std::optional<Role> parse_role(const std::string& name) {
  if (name == "owner") return Role::owner;
  if (name == "moderator") return Role::moderator;
  return std::nullopt;
}

LoginRateLimiter::LoginRateLimiter(int max_failures, std::int64_t window_ms)
    : max_failures_(max_failures), window_ms_(window_ms) {}

void LoginRateLimiter::prune(std::deque<std::int64_t>& entries, std::int64_t now) const {
  while (!entries.empty() && entries.front() <= now - window_ms_) entries.pop_front();
}

int LoginRateLimiter::retry_after_seconds(const std::string& key, std::int64_t now) {
  std::lock_guard lock(mutex_);
  auto it = failures_.find(key);
  if (it == failures_.end()) return 0;
  prune(it->second, now);
  if (it->second.empty()) {
    failures_.erase(it);
    return 0;
  }
  if (static_cast<int>(it->second.size()) < max_failures_) return 0;
  const std::int64_t wait_ms = it->second.front() + window_ms_ - now;
  return static_cast<int>(std::max<std::int64_t>(1, (wait_ms + 999) / 1000));
}

void LoginRateLimiter::record_failure(const std::string& key, std::int64_t now) {
  std::lock_guard lock(mutex_);
  auto& entries = failures_[key];
  prune(entries, now);
  entries.push_back(now);
  if (entries.size() > static_cast<size_t>(max_failures_) * 2) entries.pop_front();  // Bounded memory per key.
  if (failures_.size() > 100000) failures_.clear();  // Memory guard against address floods.
}

void LoginRateLimiter::clear(const std::string& key) {
  std::lock_guard lock(mutex_);
  failures_.erase(key);
}

AccessService::AccessService(const Config& config)
    : config_(config), by_address_(kMaxFailuresPerAddress, kWindowMs), global_(kMaxFailuresGlobal, kWindowMs) {}

std::int64_t AccessService::session_ttl_ms() const {
  return static_cast<std::int64_t>(config_.session_ttl_hours) * 3600 * 1000;
}

SignInResult AccessService::sign_in(Database& db, const std::string& password, const std::string& client_address,
                                    const std::string& previous_token, std::int64_t now) {
  SignInResult result;
  const std::string address_key = "ip:" + client_address;
  const int wait =
      std::max(by_address_.retry_after_seconds(address_key, now), global_.retry_after_seconds("all", now));
  if (wait > 0) {
    result.status = SignInStatus::rate_limited;
    result.retry_after_seconds = wait;
    return result;
  }

  const auto owner_hash = stored_hash(db, Role::owner);
  const auto moderator_hash = stored_hash(db, Role::moderator);
  // Always two verifications of equal cost.
  const bool is_owner = verify_password(owner_hash ? *owner_hash : dummy_hash(), password) && owner_hash;
  const bool is_moderator =
      verify_password(moderator_hash ? *moderator_hash : dummy_hash(), password) && moderator_hash;
  if (password.empty() || (!is_owner && !is_moderator)) {
    by_address_.record_failure(address_key, now);
    global_.record_failure("all", now);
    result.status = SignInStatus::invalid_credentials;
    return result;
  }
  by_address_.clear(address_key);

  const Role role = is_owner ? Role::owner : Role::moderator;
  const std::string token = random_token(32);
  const std::string csrf = random_token(32);
  const std::string token_hash = hash_token(token);
  const std::string audit_id = new_audit_id(role);
  const std::int64_t expires_at = now + session_ttl_ms();
  {
    Transaction tx(db);
    db.prepare("DELETE FROM access_sessions WHERE expires_at <= ?1;").bind(1, now).run();
    // Session renewal: a new sign-in never reuses the browser's previous session.
    if (!previous_token.empty() && previous_token.size() <= 128) {
      db.prepare("DELETE FROM access_sessions WHERE token_hash = ?1;").bind(1, hash_token(previous_token)).run();
    }
    db.prepare(
          "INSERT INTO access_sessions (token_hash, role, audit_id, csrf_token, created_at, last_seen_at, expires_at)"
          " VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6);")
        .bind(1, token_hash)
        .bind(2, std::string(role_name(role)))
        .bind(3, audit_id)
        .bind(4, csrf)
        .bind(5, now)
        .bind(6, expires_at)
        .run();
    record_audit(db, now, role_name(role), audit_id, "session.signed_in", "", "");
    tx.commit();
  }

  result.status = SignInStatus::ok;
  result.session_token = token;
  result.identity = AccessIdentity{role, audit_id, csrf, token_hash, expires_at};
  return result;
}

std::optional<AccessIdentity> AccessService::authenticate(Database& db, const std::string& session_token,
                                                          std::int64_t now) {
  if (session_token.empty() || session_token.size() > 128) return std::nullopt;
  const std::string token_hash = hash_token(session_token);
  AccessIdentity identity;
  std::int64_t last_seen = 0;
  {
    // Finish the read before any write below: a write issued while this statement is
    // still open would upgrade its read transaction and fail with SQLITE_BUSY under load.
    auto q = db.prepare(
        "SELECT role, audit_id, csrf_token, last_seen_at, expires_at FROM access_sessions WHERE token_hash = ?1;");
    q.bind(1, token_hash);
    if (!q.step()) return std::nullopt;
    const auto role = parse_role(q.text(0));
    if (!role) return std::nullopt;
    identity = AccessIdentity{*role, q.text(1), q.text(2), token_hash, q.int64(4)};
    last_seen = q.int64(3);
  }
  const std::int64_t idle_ms = static_cast<std::int64_t>(config_.session_idle_minutes) * 60 * 1000;
  if (identity.expires_at <= now || last_seen + idle_ms <= now) {
    sign_out(db, token_hash);
    return std::nullopt;
  }
  // Refresh the idle timer at most once a minute to limit writes.
  if (now - last_seen > 60 * 1000) {
    db.prepare("UPDATE access_sessions SET last_seen_at = ?1 WHERE token_hash = ?2;")
        .bind(1, now)
        .bind(2, token_hash)
        .run();
  }
  return identity;
}

void AccessService::sign_out(Database& db, const std::string& token_hash) {
  db.prepare("DELETE FROM access_sessions WHERE token_hash = ?1;").bind(1, token_hash).run();
}

std::string validate_access_password(const std::string& password) {
  if (password.size() < 12) return "The password must be at least 12 characters long.";
  if (password.size() > 256) return "The password must be at most 256 characters long.";
  for (const unsigned char c : password) {
    if (c < 0x20 || c == 0x7f) return "The password must not contain control characters.";
  }
  return {};
}

void set_role_password(Database& db, Role role, const std::string& password, const std::string& actor) {
  if (auto e = validate_access_password(password); !e.empty()) throw std::runtime_error(e);
  const Role other = role == Role::owner ? Role::moderator : Role::owner;
  if (const auto other_hash = stored_hash(db, other); other_hash && verify_password(*other_hash, password)) {
    throw std::runtime_error(std::string("The ") + role_name(role) + " password must be different from the " +
                             role_name(other) + " password.");
  }
  const std::string hash = hash_password(password);
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare(
        "INSERT INTO access_credentials (role, password_hash, updated_at, origin) VALUES (?1, ?2, ?3, 'set on server')"
        " ON CONFLICT(role) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at,"
        " origin = excluded.origin;")
      .bind(1, std::string(role_name(role)))
      .bind(2, hash)
      .bind(3, now)
      .run();
  db.prepare("DELETE FROM access_sessions WHERE role = ?1;").bind(1, std::string(role_name(role))).run();
  const auto ended = db.changes();
  record_audit(db, now, "console", actor, "credential.rotated", role_name(role),
               std::to_string(ended) + " session(s) ended");
  tx.commit();
}

bool disable_role(Database& db, Role role, const std::string& actor) {
  const std::int64_t now = now_ms();
  Transaction tx(db);
  db.prepare("DELETE FROM access_credentials WHERE role = ?1;").bind(1, std::string(role_name(role))).run();
  const bool removed = db.changes() > 0;
  db.prepare("DELETE FROM access_sessions WHERE role = ?1;").bind(1, std::string(role_name(role))).run();
  record_audit(db, now, "console", actor, "credential.disabled", role_name(role), "");
  tx.commit();
  return removed;
}

std::int64_t revoke_role_sessions(Database& db, Role role, std::int64_t now) {
  db.prepare("DELETE FROM access_sessions WHERE role = ?1 OR expires_at <= ?2;")
      .bind(1, std::string(role_name(role)))
      .bind(2, now)
      .run();
  return db.changes();
}

AccessStatus access_status(Database& db, std::int64_t now) {
  AccessStatus s;
  {
    auto q = db.prepare("SELECT role, updated_at FROM access_credentials;");
    while (q.step()) {
      if (q.text(0) == "owner") {
        s.owner_configured = true;
        s.owner_updated_at = q.int64(1);
      } else {
        s.moderator_configured = true;
        s.moderator_updated_at = q.int64(1);
      }
    }
  }
  auto q = db.prepare("SELECT role, COUNT(*) FROM access_sessions WHERE expires_at > ?1 GROUP BY role;");
  q.bind(1, now);
  while (q.step()) {
    if (q.text(0) == "owner") s.owner_sessions = q.int64(1);
    else s.moderator_sessions = q.int64(1);
  }
  return s;
}

std::int64_t legacy_admin_count(Database& db) {
  auto q = db.prepare("SELECT COUNT(*) FROM admins;");
  q.step();
  return q.int64(0);
}

}  // namespace milf
