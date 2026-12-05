#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace milf {

// Removes secrets from text before it is logged: cookie values, session tokens, CSRF
// tokens, passwords in JSON or query strings, and Authorization headers. Also escapes
// control characters so a request path cannot forge log lines.
std::string redact_for_log(std::string_view text);

// Parses an allowlist such as "https://cdn.example.com, https://media.example.org".
// Throws std::runtime_error (English) for entries that are not plain https origins.
std::vector<std::string> parse_origin_allowlist(const std::string& value);

struct MediaUrlCheck {
  bool ok = false;
  std::string origin;   // https://host[:port]
  std::string error;    // English reason when !ok
};

// Validates an owner-supplied direct media or artwork URL: https only, no credentials,
// no whitespace or control characters, at most 8192 characters (long signed CDN links
// are fine), and an origin on the allowlist.
MediaUrlCheck check_media_url(const std::string& url, const std::vector<std::string>& allowed_origins);

// Content-Security-Policy for the web app. Media, image and connect sources include the
// approved media origins so direct HTTPS sources and hls.js keep working.
std::string content_security_policy(const std::vector<std::string>& media_origins);

// Same-origin relative path check for post-sign-in redirects ("/owner", "/moderator").
bool is_safe_redirect_path(std::string_view path);

}  // namespace milf
