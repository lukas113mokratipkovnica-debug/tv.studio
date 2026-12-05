#pragma once

#include <cstdint>
#include <string>
#include <string_view>

namespace milf {

std::int64_t now_ms();

// Cryptographically secure random bytes (getentropy).
std::string random_bytes(size_t count);
std::string base64url(std::string_view bytes);
std::string hex(std::string_view bytes);
// Random URL-safe token with `bytes` bytes of entropy.
std::string random_token(size_t bytes = 32);
// BLAKE2b-256 digest, hex encoded. Used to store session tokens at rest.
std::string hash_token(std::string_view token);
bool constant_time_equals(std::string_view a, std::string_view b);

// Argon2id (OWASP baseline: m = 19 MiB, t = 2, p = 1), PHC string format.
std::string hash_password(std::string_view password);
bool verify_password(std::string_view encoded_hash, std::string_view password);

// Lowercase slug: a-z, 0-9 and single hyphens, 1-80 characters.
bool is_valid_slug(std::string_view s);
// Client-generated identifier: 8-64 characters of [A-Za-z0-9_-].
bool is_valid_client_id(std::string_view s);

}  // namespace milf
