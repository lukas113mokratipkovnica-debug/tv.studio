#pragma once

#include <cstdint>
#include <optional>
#include <string>

#include <json.hpp>

#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"

namespace milf {

// Owner Panel catalog management. Every function validates its input and writes an
// audit entry. Errors are returned (not thrown) as English messages with an HTTP status.
struct OwnerResult {
  int status = 200;
  std::string code;     // Machine-readable error code when status >= 400.
  std::string message;  // English message when status >= 400.
  nlohmann::json body;  // Response body when status < 400.

  static OwnerResult ok(nlohmann::json body, int status = 200) { return {status, "", "", std::move(body)}; }
  static OwnerResult fail(int status, std::string code, std::string message) {
    return {status, std::move(code), std::move(message), nullptr};
  }
};

class OwnerCatalog {
 public:
  explicit OwnerCatalog(const Config& config) : config_(config) {}

  nlohmann::json list_titles(Database& db);
  OwnerResult title_detail(Database& db, const std::string& id);
  // origin: "owner" (Owner Panel) or "discovery" (from a discovery candidate; gated).
  OwnerResult create_title(Database& db, const nlohmann::json& body, const AccessIdentity& actor,
                           const std::string& origin = "owner");
  OwnerResult update_title(Database& db, const std::string& id, const nlohmann::json& body, const AccessIdentity& actor);
  // What deleting would remove, so the confirmation can state the actual effect.
  OwnerResult delete_preview(Database& db, const std::string& id);
  OwnerResult delete_title(Database& db, const std::string& id, const std::string& confirm_name,
                           const AccessIdentity& actor);

  OwnerResult create_episode(Database& db, const std::string& title_id, const nlohmann::json& body,
                             const AccessIdentity& actor, const std::string& origin = "owner");
  OwnerResult update_episode(Database& db, const std::string& episode_id, const nlohmann::json& body,
                             const AccessIdentity& actor);
  OwnerResult delete_episode(Database& db, const std::string& episode_id, const AccessIdentity& actor);

  // Direct HTTPS media URL (HLS playlist or MP4) from an approved origin.
  OwnerResult add_source(Database& db, const nlohmann::json& body, const AccessIdentity& actor);
  OwnerResult update_source(Database& db, std::int64_t id, const nlohmann::json& body, const AccessIdentity& actor);
  OwnerResult delete_source(Database& db, std::int64_t id, const AccessIdentity& actor);

  // Raw body uploads. Captions: WebVTT or SubRip (converted), up to 2 MiB. Artwork:
  // JPEG or PNG, up to 10 MiB, checked by file signature and resized with FFmpeg.
  OwnerResult upload_caption(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                             const std::string& language, const std::string& label, bool make_default,
                             const std::string& body, const AccessIdentity& actor);
  OwnerResult delete_caption(Database& db, std::int64_t id, const AccessIdentity& actor);
  OwnerResult upload_artwork(Database& db, const std::string& title_id, const std::string& kind,
                             const std::string& body, const AccessIdentity& actor);
  // mode: "remote" (with url) or "none".
  OwnerResult set_artwork(Database& db, const std::string& title_id, const std::string& kind, const nlohmann::json& body,
                          const AccessIdentity& actor);

  // Correct a title's match: its stable ID (tmdb:movie:<id> / tmdb:series:<id>) and the
  // public listing page it came from. Never touches playback sources.
  OwnerResult set_links(Database& db, const std::string& title_id, const nlohmann::json& body, const AccessIdentity& actor);
  // Lock or unlock one artwork placement; a locked placement is never replaced by a sync.
  OwnerResult set_artwork_lock(Database& db, const std::string& title_id, const std::string& kind,
                               const std::string& episode_id, bool locked, const AccessIdentity& actor);

  static constexpr size_t kMaxCaptionBytes = 2 * 1024 * 1024;
  static constexpr size_t kMaxArtworkBytes = 10 * 1024 * 1024;

 private:
  const Config& config_;
};

// Converts SubRip text to WebVTT. Exposed for unit tests.
std::string srt_to_vtt(const std::string& srt);
// True when the text is a WebVTT file (optional UTF-8 BOM, then "WEBVTT").
bool looks_like_vtt(const std::string& text);
// "jpg", "png" or "" from the file signature.
std::string image_type(const std::string& bytes);

}  // namespace milf
