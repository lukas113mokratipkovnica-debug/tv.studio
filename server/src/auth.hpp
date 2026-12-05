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

struct AdminIdentity {
  std::int64_t admin_id = 0;
  std::string username;
  std::string csrf_token;
  std::string token_hash;
};

enum class SignInStatus { ok, invalid_credentials, rate_limited };

struct SignInResult {
  SignInStatus status = SignInStatus::invalid_credentials;
  std::string session_token;  // Raw token for the cookie; only its hash is stored.
  AdminIdentity identity;
  int retry_after_seconds = 0;
};

class AuthService {
 public:
  explicit AuthService(const Config& config);

  SignInResult sign_in(Database& db, const std::string& username, const std::string& password,
                       const std::string& client_address, std::int64_t now);
  std::optional<AdminIdentity> authenticate(Database& db, const std::string& session_token, std::int64_t now);
  void sign_out(Database& db, const std::string& token_hash);
  std::int64_t session_ttl_ms() const;

  static constexpr const char* kCookieName = "milf_admin_session";

 private:
  const Config& config_;
  LoginRateLimiter by_address_;
  LoginRateLimiter by_username_;
};

// Returns an English error message, or an empty string when valid.
std::string validate_admin_username(const std::string& username);
std::string validate_admin_password(const std::string& password);
// Throws std::runtime_error with an English message on failure.
void create_admin(Database& db, const std::string& username, const std::string& password);
bool delete_admin(Database& db, const std::string& username);

}  // namespace milf
