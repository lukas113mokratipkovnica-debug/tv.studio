#include "web_security.hpp"

#include <algorithm>
#include <cctype>
#include <stdexcept>

namespace milf {
namespace {

std::string lower(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return out;
}

// Replaces the value that follows `key` (up to a delimiter) with [REDACTED].
void redact_after(std::string& text, const std::string& key, const std::string& delimiters) {
  const std::string lowered = lower(text);
  size_t search = 0;
  std::string out;
  size_t copied = 0;
  while (true) {
    const size_t at = lowered.find(key, search);
    if (at == std::string::npos) break;
    const size_t value_start = at + key.size();
    size_t value_end = text.find_first_of(delimiters, value_start);
    if (value_end == std::string::npos) value_end = text.size();
    out.append(text, copied, value_start - copied);
    out += "[REDACTED]";
    copied = value_end;
    search = value_end;
  }
  if (copied == 0) return;
  out.append(text, copied, std::string::npos);
  text = std::move(out);
}

bool is_host_char(char c) {
  return std::isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '.';
}

// "https://host[:port]" with a lowercase host and no path.
std::optional<std::string> normalize_origin(std::string_view value) {
  std::string v = lower(value);
  while (!v.empty() && v.back() == '/') v.pop_back();
  if (v.rfind("https://", 0) != 0) return std::nullopt;
  const std::string host_port = v.substr(8);
  if (host_port.empty()) return std::nullopt;
  const auto colon = host_port.find(':');
  const std::string host = host_port.substr(0, colon);
  if (host.empty() || host.front() == '.' || host.back() == '.' || host.find("..") != std::string::npos) return std::nullopt;
  if (!std::all_of(host.begin(), host.end(), is_host_char)) return std::nullopt;
  if (colon != std::string::npos) {
    const std::string port = host_port.substr(colon + 1);
    if (port.empty() || port.size() > 5 || !std::all_of(port.begin(), port.end(), ::isdigit)) return std::nullopt;
  }
  return "https://" + host_port;
}

}  // namespace

std::string redact_for_log(std::string_view input) {
  std::string text;
  text.reserve(input.size());
  for (const unsigned char c : input) {
    if (c == '\n') text += "\\n";
    else if (c == '\r') text += "\\r";
    else if (c < 0x20 || c == 0x7f) text += '?';
    else text += static_cast<char>(c);
  }
  for (const char* key : {"milf_private_session=", "milf_admin_session=", "cookie: ", "authorization: ",
                          "x-csrf-token: ", "token=", "password="}) {
    redact_after(text, key, ";& \"'");
  }
  for (const char* key : {"\"password\":\"", "\"password\": \"", "\"csrftoken\":\"", "\"token\":\""}) {
    redact_after(text, key, "\"");
  }
  return text;
}

std::vector<std::string> parse_origin_allowlist(const std::string& value) {
  std::vector<std::string> out;
  size_t pos = 0;
  while (pos <= value.size()) {
    size_t end = value.find_first_of(", ", pos);
    if (end == std::string::npos) end = value.size();
    const std::string item = value.substr(pos, end - pos);
    if (!item.empty()) {
      const auto origin = normalize_origin(item);
      if (!origin) {
        throw std::runtime_error("MEDIA_ALLOWED_ORIGINS entries must look like https://cdn.example.com (got \"" +
                                 item + "\").");
      }
      if (std::find(out.begin(), out.end(), *origin) == out.end()) out.push_back(*origin);
    }
    pos = end + 1;
  }
  return out;
}

MediaUrlCheck check_media_url(const std::string& url, const std::vector<std::string>& allowed_origins) {
  MediaUrlCheck r;
  if (url.empty()) {
    r.error = "Enter a URL.";
    return r;
  }
  if (url.size() > 8192) {
    r.error = "The URL is longer than 8192 characters.";
    return r;
  }
  for (const unsigned char c : url) {
    if (c <= 0x20 || c >= 0x7f || c == '"' || c == '<' || c == '>' || c == '\\' || c == '`' || c == '^' ||
        c == '{' || c == '}' || c == '|') {
      r.error = "The URL contains spaces or characters that must be percent-encoded.";
      return r;
    }
  }
  if (lower(url.substr(0, 8)) != "https://") {
    r.error = "Only https:// URLs are accepted.";
    return r;
  }
  const size_t authority_end = url.find_first_of("/?#", 8);
  const std::string authority = url.substr(8, authority_end == std::string::npos ? std::string::npos : authority_end - 8);
  if (authority.find('@') != std::string::npos) {
    r.error = "URLs with a user name or password are not accepted.";
    return r;
  }
  const auto origin = normalize_origin("https://" + authority);
  if (!origin) {
    r.error = "The URL's host name is not valid.";
    return r;
  }
  if (std::find(allowed_origins.begin(), allowed_origins.end(), *origin) == allowed_origins.end()) {
    r.error = "The origin " + *origin + " is not in MEDIA_ALLOWED_ORIGINS.";
    return r;
  }
  r.ok = true;
  r.origin = *origin;
  return r;
}

std::string content_security_policy(const std::vector<std::string>& media_origins) {
  std::string extra;
  for (const auto& o : media_origins) extra += " " + o;
  return "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:" + extra +
         "; media-src 'self' blob:" + extra + "; connect-src 'self'" + extra +
         "; font-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'none';"
         " form-action 'self'; frame-ancestors 'none'";
}

bool is_safe_redirect_path(std::string_view path) {
  if (path.empty() || path.size() > 200 || path.front() != '/') return false;
  if (path.size() > 1 && (path[1] == '/' || path[1] == '\\')) return false;  // Protocol-relative.
  for (const unsigned char c : path) {
    if (c < 0x21 || c > 0x7e || c == '\\') return false;
  }
  return path == "/owner" || path.rfind("/owner/", 0) == 0 || path == "/moderator" || path.rfind("/moderator/", 0) == 0;
}

}  // namespace milf
