#include "auth.hpp"

#include <algorithm>
#include <cctype>
#include <stdexcept>

#include "security.hpp"

namespace milf {
namespace {
constexpr int kMaxFailuresPerAddress = 5;
constexpr int kMaxFailuresPerUsername = 10;
constexpr std::int64_t kWindowMs = 15 * 60 * 1000;

std::string lower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

// Verifying against a fixed hash when the username is unknown keeps response times
// similar for existing and missing accounts.
const std::string& dummy_hash() {
  static const std::string hash = hash_password("milf-studios-timing-equalizer");
  return hash;
}
}  // namespace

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
  if (failures_.size() > 100000) failures_.clear();  // Memory guard against address floods.
}

void LoginRateLimiter::clear(const std::string& key) {
  std::lock_guard lock(mutex_);
  failures_.erase(key);
}

AuthService::AuthService(const Config& config)
    : config_(config),
      by_address_(kMaxFailuresPerAddress, kWindowMs),
      by_username_(kMaxFailuresPerUsername, kWindowMs) {}

std::int64_t AuthService::session_ttl_ms() const {
  return static_cast<std::int64_t>(config_.session_ttl_hours) * 3600 * 1000;
}

SignInResult AuthService::sign_in(Database& db, const std::string& username, const std::string& password,
                                  const std::string& client_address, std::int64_t now) {
  SignInResult result;
  const std::string address_key = "ip:" + client_address;
  const std::string user_key = "user:" + lower(username);
  const int wait = std::max(by_address_.retry_after_seconds(address_key, now),
                            by_username_.retry_after_seconds(user_key, now));
  if (wait > 0) {
    result.status = SignInStatus::rate_limited;
    result.retry_after_seconds = wait;
    return result;
  }

  std::int64_t admin_id = 0;
  std::string stored_hash;
  std::string canonical_username;
  {
    auto q = db.prepare("SELECT id, username, password_hash FROM admins WHERE username = ?1;");
    q.bind(1, username);
    if (q.step()) {
      admin_id = q.int64(0);
      canonical_username = q.text(1);
      stored_hash = q.text(2);
    }
  }

  bool valid = false;
  if (admin_id != 0 && !password.empty()) {
    valid = verify_password(stored_hash, password);
  } else {
    verify_password(dummy_hash(), password);  // Same cost as a real check; result ignored.
  }
  if (!valid) {
    by_address_.record_failure(address_key, now);
    by_username_.record_failure(user_key, now);
    result.status = SignInStatus::invalid_credentials;
    return result;
  }

  by_address_.clear(address_key);
  by_username_.clear(user_key);

  const std::string token = random_token(32);
  const std::string csrf = random_token(32);
  const std::string token_hash = hash_token(token);
  {
    Transaction tx(db);
    db.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?1;").bind(1, now).run();
    db.prepare(
          "INSERT INTO admin_sessions (token_hash, admin_id, csrf_token, created_at, last_seen_at, expires_at)"
          " VALUES (?1, ?2, ?3, ?4, ?4, ?5);")
        .bind(1, token_hash)
        .bind(2, admin_id)
        .bind(3, csrf)
        .bind(4, now)
        .bind(5, now + session_ttl_ms())
        .run();
    db.prepare("UPDATE admins SET last_sign_in_at = ?1 WHERE id = ?2;").bind(1, now).bind(2, admin_id).run();
    tx.commit();
  }

  result.status = SignInStatus::ok;
  result.session_token = token;
  result.identity = AdminIdentity{admin_id, canonical_username, csrf, token_hash};
  return result;
}

std::optional<AdminIdentity> AuthService::authenticate(Database& db, const std::string& session_token,
                                                       std::int64_t now) {
  if (session_token.empty() || session_token.size() > 128) return std::nullopt;
  const std::string token_hash = hash_token(session_token);
  AdminIdentity identity;
  std::int64_t last_seen = 0;
  std::int64_t expires_at = 0;
  {
    // Finish the read before any write below: a write issued while this statement is
    // still open would upgrade its read transaction and fail with SQLITE_BUSY under load.
    auto q = db.prepare(
        "SELECT s.admin_id, a.username, s.csrf_token, s.last_seen_at, s.expires_at"
        " FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ?1;");
    q.bind(1, token_hash);
    if (!q.step()) return std::nullopt;
    identity = AdminIdentity{q.int64(0), q.text(1), q.text(2), token_hash};
    last_seen = q.int64(3);
    expires_at = q.int64(4);
  }
  const std::int64_t idle_ms = static_cast<std::int64_t>(config_.session_idle_minutes) * 60 * 1000;
  if (expires_at <= now || last_seen + idle_ms <= now) {
    sign_out(db, token_hash);
    return std::nullopt;
  }
  // Refresh the idle timer at most once a minute to limit writes.
  if (now - last_seen > 60 * 1000) {
    db.prepare("UPDATE admin_sessions SET last_seen_at = ?1 WHERE token_hash = ?2;")
        .bind(1, now)
        .bind(2, token_hash)
        .run();
  }
  return identity;
}

void AuthService::sign_out(Database& db, const std::string& token_hash) {
  db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?1;").bind(1, token_hash).run();
}

std::string validate_admin_username(const std::string& username) {
  if (username.size() < 3 || username.size() > 64) return "Username must be 3 to 64 characters long.";
  for (const char c : username) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' ||
                    c == '_' || c == '-' || c == '@';
    if (!ok) return "Username may contain only letters, numbers, and . _ - @";
  }
  return {};
}

std::string validate_admin_password(const std::string& password) {
  if (password.size() < 12) return "Password must be at least 12 characters long.";
  if (password.size() > 256) return "Password must be at most 256 characters long.";
  return {};
}

void create_admin(Database& db, const std::string& username, const std::string& password) {
  if (auto e = validate_admin_username(username); !e.empty()) throw std::runtime_error(e);
  if (auto e = validate_admin_password(password); !e.empty()) throw std::runtime_error(e);
  {
    auto q = db.prepare("SELECT 1 FROM admins WHERE username = ?1;");
    q.bind(1, username);
    if (q.step()) throw std::runtime_error("An administrator named \"" + username + "\" already exists.");
  }
  const std::string hash = hash_password(password);
  db.prepare("INSERT INTO admins (username, password_hash, created_at) VALUES (?1, ?2, ?3);")
      .bind(1, username)
      .bind(2, hash)
      .bind(3, now_ms())
      .run();
}

bool delete_admin(Database& db, const std::string& username) {
  db.prepare("DELETE FROM admins WHERE username = ?1;").bind(1, username).run();
  return db.changes() > 0;
}

}  // namespace milf
