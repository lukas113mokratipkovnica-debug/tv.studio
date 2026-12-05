#pragma once

#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

#include "config.hpp"
#include "database.hpp"

namespace milf {

// Sliding-window limiter for failed sign-in attempts.
class LoginRateLimiter {
 public:
  LoginRateLimiter(int max_failures, std::int64_t window_ms);
  // Returns 0 when allowed, otherwise the number of seconds to wait.
  int retry_after_seconds(const std::string& key, std::int64_t now);
  void record_failure(const std::string& key, std::int64_t now);
  void clear(const std::string& key);

 private:
  void prune(std::deque<std::int64_t>& entries, std::int64_t now) const;
  int max_failures_;
  std::int64_t window_ms_;
  std::mutex mutex_;
  std::unordered_map<std::string, std::deque<std::int64_t>> failures_;
};

// The two private access levels. The role is decided on the server from the password
// entered; the client never chooses it.
enum class Role { owner, moderator };

const char* role_name(Role role);
std::optional<Role> parse_role(const std::string& name);

struct AccessIdentity {
  Role role = Role::moderator;
  // Non-secret correlation ID for the audit log (for example "MOD-7Q4K2D"). A shared
  // moderator password means this identifies a session, never an individual person.
  std::string audit_id;
  std::string csrf_token;
  std::string token_hash;
  std::int64_t expires_at = 0;
};

enum class SignInStatus { ok, invalid_credentials, rate_limited };

struct SignInResult {
  SignInStatus status = SignInStatus::invalid_credentials;
  std::string session_token;  // Raw token for the cookie; only its hash is stored.
  AccessIdentity identity;
  int retry_after_seconds = 0;
};

struct AccessStatus {
  bool owner_configured = false;
  bool moderator_configured = false;
  std::int64_t owner_updated_at = 0;
  std::int64_t moderator_updated_at = 0;
  std::int64_t owner_sessions = 0;
  std::int64_t moderator_sessions = 0;
};

class AccessService {
 public:
  explicit AccessService(const Config& config);

  // Checks the password against both role credentials (always both, so timing does not
  // reveal which role exists). Ends the caller's previous session, if any.
  SignInResult sign_in(Database& db, const std::string& password, const std::string& client_address,
                       const std::string& previous_token, std::int64_t now);
  std::optional<AccessIdentity> authenticate(Database& db, const std::string& session_token, std::int64_t now);
  void sign_out(Database& db, const std::string& token_hash);
  std::int64_t session_ttl_ms() const;

  static constexpr const char* kCookieName = "milf_private_session";

 private:
  const Config& config_;
  LoginRateLimiter by_address_;
  LoginRateLimiter global_;
};

// Password rules shared by the CLI. Returns an English error message, or "" when valid.
std::string validate_access_password(const std::string& password);

// Sets or rotates a role password: rejects a password identical to the other role's,
// stores a new salted Argon2id hash, and ends every session of that role.
// Throws std::runtime_error with an English message.
void set_role_password(Database& db, Role role, const std::string& password, const std::string& actor);
// Removes a role's credential and sessions (that role can no longer sign in).
bool disable_role(Database& db, Role role, const std::string& actor);
// Ends every session of a role. Returns the number of sessions ended.
std::int64_t revoke_role_sessions(Database& db, Role role, std::int64_t now);
AccessStatus access_status(Database& db, std::int64_t now);

// Number of rows in the legacy admins table (kept for reference after migration 3).
std::int64_t legacy_admin_count(Database& db);

}  // namespace milf
