#include "security.hpp"

#include <argon2.h>

#include <algorithm>
#include <chrono>
#include <stdexcept>
#include <vector>

#include <unistd.h>
#if defined(__APPLE__)
#include <sys/random.h>
#endif

#include "blake2.h"

namespace milf {
namespace {
constexpr uint32_t kTimeCost = 2;
constexpr uint32_t kMemoryCostKiB = 19456;
constexpr uint32_t kParallelism = 1;
constexpr size_t kSaltLength = 16;
constexpr size_t kHashLength = 32;
}  // namespace

std::int64_t now_ms() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
      .count();
}

std::string random_bytes(size_t count) {
  std::string out(count, '\0');
  size_t offset = 0;
  while (offset < count) {
    const size_t chunk = std::min<size_t>(256, count - offset);
    if (::getentropy(out.data() + offset, chunk) != 0) throw std::runtime_error("Secure random source unavailable.");
    offset += chunk;
  }
  return out;
}

std::string base64url(std::string_view bytes) {
  static constexpr char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  std::string out;
  out.reserve((bytes.size() + 2) / 3 * 4);
  size_t i = 0;
  for (; i + 2 < bytes.size(); i += 3) {
    const uint32_t n = (uint8_t(bytes[i]) << 16) | (uint8_t(bytes[i + 1]) << 8) | uint8_t(bytes[i + 2]);
    out += table[(n >> 18) & 63];
    out += table[(n >> 12) & 63];
    out += table[(n >> 6) & 63];
    out += table[n & 63];
  }
  if (i + 1 == bytes.size()) {
    const uint32_t n = uint8_t(bytes[i]) << 16;
    out += table[(n >> 18) & 63];
    out += table[(n >> 12) & 63];
  } else if (i + 2 == bytes.size()) {
    const uint32_t n = (uint8_t(bytes[i]) << 16) | (uint8_t(bytes[i + 1]) << 8);
    out += table[(n >> 18) & 63];
    out += table[(n >> 12) & 63];
    out += table[(n >> 6) & 63];
  }
  return out;
}

std::string hex(std::string_view bytes) {
  static constexpr char digits[] = "0123456789abcdef";
  std::string out;
  out.reserve(bytes.size() * 2);
  for (const unsigned char c : bytes) {
    out += digits[c >> 4];
    out += digits[c & 15];
  }
  return out;
}

std::string random_token(size_t bytes) { return base64url(random_bytes(bytes)); }

std::string hash_token(std::string_view token) {
  std::string digest(32, '\0');
  if (blake2b(digest.data(), digest.size(), token.data(), token.size(), nullptr, 0) != 0) {
    throw std::runtime_error("Token hashing failed.");
  }
  return hex(digest);
}

bool constant_time_equals(std::string_view a, std::string_view b) {
  if (a.size() != b.size()) return false;
  unsigned char diff = 0;
  for (size_t i = 0; i < a.size(); ++i) diff |= static_cast<unsigned char>(a[i] ^ b[i]);
  return diff == 0;
}

std::string hash_password(std::string_view password) {
  const std::string salt = random_bytes(kSaltLength);
  const size_t encoded_len =
      argon2_encodedlen(kTimeCost, kMemoryCostKiB, kParallelism, kSaltLength, kHashLength, Argon2_id);
  std::vector<char> encoded(encoded_len);
  const int rc = argon2id_hash_encoded(kTimeCost, kMemoryCostKiB, kParallelism, password.data(), password.size(),
                                       salt.data(), salt.size(), kHashLength, encoded.data(), encoded.size());
  if (rc != ARGON2_OK) throw std::runtime_error(std::string("Password hashing failed: ") + argon2_error_message(rc));
  return std::string(encoded.data());
}

bool verify_password(std::string_view encoded_hash, std::string_view password) {
  const std::string hash(encoded_hash);
  return argon2id_verify(hash.c_str(), password.data(), password.size()) == ARGON2_OK;
}

bool is_valid_slug(std::string_view s) {
  if (s.empty() || s.size() > 80 || s.front() == '-' || s.back() == '-') return false;
  char prev = 0;
  for (const char c : s) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    if (!ok || (c == '-' && prev == '-')) return false;
    prev = c;
  }
  return true;
}

bool is_valid_client_id(std::string_view s) {
  if (s.size() < 8 || s.size() > 64) return false;
  for (const char c : s) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
    if (!ok) return false;
  }
  return true;
}

}  // namespace milf
