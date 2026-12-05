#pragma once

#include <optional>
#include <string>
#include <vector>

#include <json.hpp>

#include "config.hpp"
#include "database.hpp"

namespace milf {

// Artwork from an authorized provider (TMDB). A title is looked up only by its stable ID
// (titles.external_key, for example tmdb:series:1396), never by name, and the provider's
// record must agree with the title's name and year before anything is imported. Owner
// artwork (uploads, links, title.json imports) and locked placements are never replaced.
//
// Every placement has one row in the artwork table (poster, backdrop, episode_still)
// recording its status, provider, source URL, attribution and reuse status. Originals are
// stored once per content hash under <MEDIA_ROOT>/artwork/originals/; the resized variants
// the site serves are written below <MEDIA_ROOT>/library/<title>/ as for uploads.

struct ArtworkReport {
  int titles = 0;        // titles looked at
  int imported = 0;      // placements imported or replaced from the provider
  int unchanged = 0;     // provider artwork already current (nothing downloaded)
  int owner_kept = 0;    // owner artwork left as it is
  int locked = 0;        // locked placements left as they are
  int placeholders = 0;  // no artwork available: the branded placeholder is shown
  int review = 0;        // provider record does not match, or the image has the wrong shape
  int failed = 0;        // download, type or decode failures
  int deduplicated = 0;  // originals already stored under the same content hash
  int metadata_filled = 0;
  std::string error;     // the whole run stopped (for example the provider rejected the token)
  std::vector<nlohmann::json> notes;  // per-title outcomes worth showing (review, failed)
  nlohmann::json to_json() const;
};

struct ArtworkOptions {
  bool force = false;  // also replace owner artwork that is not locked, and re-download
  std::optional<std::string> title_id;  // one title, or all titles
  int limit = 0;  // most titles to look at (0: all)
};

// HTTP GET used by the provider (proxy-aware: honours HTTPS_PROXY / NO_PROXY and
// SSL_CERT_FILE). Exposed for tests. The bearer token is only ever put in a header.
struct HttpResult {
  int status = 0;
  std::string body;
  std::string content_type;
  std::string error;  // network error, in English, without secrets
};
HttpResult http_get(const std::string& url, const std::string& bearer, size_t max_bytes);

class ArtworkService {
 public:
  explicit ArtworkService(const Config& config) : config_(config) {}

  bool provider_enabled() const { return !config_.tmdb_read_access_token.empty(); }
  ArtworkReport refresh(Database& db, const ArtworkOptions& options);
  // Counts per placement and status, the provider state and the items needing attention.
  nlohmann::json summary(Database& db) const;
  // One request that only checks the token (GET /authentication). Never returns the token.
  nlohmann::json check_provider() const;
  // Up to `limit` TMDB search results for a title with no stable ID (suggestions only:
  // they are never applied automatically).
  nlohmann::json suggestions(const std::string& kind, const std::string& name, std::optional<int> year, int limit) const;

 private:
  const Config& config_;
};

// "tmdb:movie:603" -> {"movie", 603}; "tmdb:series:1396" -> {"tv", 1396}; otherwise none.
std::optional<std::pair<std::string, long long>> tmdb_ref(const std::string& external_key);
// Lowercase hex SHA-256 of the bytes.
std::string sha256_hex(const std::string& bytes);

}  // namespace milf
