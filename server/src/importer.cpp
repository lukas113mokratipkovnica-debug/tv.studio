#include "importer.hpp"

#include "artwork.hpp"

#include <algorithm>
#include <fstream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <vector>

#include <json.hpp>

#include "catalog.hpp"
#include "logger.hpp"
#include "process.hpp"
#include "security.hpp"

namespace fs = std::filesystem;
using nlohmann::json;

namespace milf {
namespace {

struct CaptionSpec {
  fs::path file;
  std::string language;
  std::string label;
  bool is_default = false;
};

struct EpisodeSpec {
  std::string id;
  int season = 1;
  int number = 1;
  std::string name;
  std::string synopsis;
  fs::path video;
  std::optional<fs::path> still;
  bool hls = true;
  std::vector<CaptionSpec> captions;
};

struct TitleSpec {
  std::string id;
  std::string kind;
  std::string name;
  std::string synopsis;
  int year = 0;
  std::string maturity_rating = "NR";
  std::vector<std::string> genres;
  bool featured = false;
  std::optional<std::string> backdrop_focus;  // "x y"; absent keeps the current value.
  fs::path poster;
  fs::path backdrop;
  fs::path video;  // Movies only.
  bool hls = true;
  std::vector<CaptionSpec> captions;
  std::vector<EpisodeSpec> episodes;
  std::string credits;  // JSON text, or empty
  json artwork;         // provenance per placement: {"poster": {...}, "backdrop": {...}}
};

[[noreturn]] void invalid(const std::string& message) { throw std::runtime_error("title.json: " + message); }

std::string require_string(const json& j, const char* key, const std::string& where) {
  if (!j.contains(key) || !j[key].is_string() || j[key].get<std::string>().empty()) {
    invalid(where + "\"" + key + "\" is required and must be text.");
  }
  return j[key].get<std::string>();
}

fs::path source_file(const fs::path& folder, const std::string& relative, const std::string& what) {
  const fs::path rel(relative);
  if (rel.is_absolute() || rel.lexically_normal().string().rfind("..", 0) == 0) {
    invalid(what + " must be a file inside the title folder: " + relative);
  }
  const fs::path full = folder / rel;
  if (!fs::is_regular_file(full)) invalid(what + " not found: " + full.string());
  return full;
}

std::vector<CaptionSpec> parse_captions(const json& j, const fs::path& folder, const std::string& where) {
  std::vector<CaptionSpec> out;
  if (!j.contains("captions")) return out;
  if (!j["captions"].is_array()) invalid(where + "\"captions\" must be a list.");
  for (const auto& c : j["captions"]) {
    CaptionSpec spec;
    spec.file = source_file(folder, require_string(c, "file", where + "caption "), "Caption file");
    const auto ext = spec.file.extension().string();
    if (ext != ".vtt" && ext != ".srt") invalid("Caption files must be .vtt or .srt: " + spec.file.string());
    spec.language = c.value("language", std::string("en-US"));
    spec.label = c.value("label", std::string("English"));
    spec.is_default = c.value("default", false);
    out.push_back(spec);
  }
  return out;
}

TitleSpec parse_spec(const fs::path& folder) {
  const fs::path file = folder / "title.json";
  std::ifstream in(file);
  if (!in) throw std::runtime_error("Cannot read " + file.string());
  json j = json::parse(in, nullptr, false);
  if (j.is_discarded() || !j.is_object()) invalid("the file is not valid JSON.");

  TitleSpec t;
  t.id = require_string(j, "id", "");
  if (!is_valid_slug(t.id)) invalid("\"id\" must use lowercase letters, numbers, and single hyphens.");
  t.kind = require_string(j, "kind", "");
  if (t.kind != "movie" && t.kind != "series") invalid("\"kind\" must be \"movie\" or \"series\".");
  t.name = require_string(j, "name", "");
  t.synopsis = require_string(j, "synopsis", "");
  if (!j.contains("year") || !j["year"].is_number_integer()) invalid("\"year\" must be a whole number.");
  t.year = j["year"].get<int>();
  t.maturity_rating = j.value("maturityRating", std::string("NR"));
  t.featured = j.value("featured", false);
  if (j.contains("backdropFocus")) {
    const auto focus = parse_backdrop_focus(j["backdropFocus"]);
    if (!focus) invalid("\"backdropFocus\" must be {\"x\": 0-100, \"y\": 0-100} (percent of the backdrop).");
    t.backdrop_focus = *focus;
  }
  if (j.contains("genres")) {
    if (!j["genres"].is_array()) invalid("\"genres\" must be a list of text values.");
    for (const auto& g : j["genres"]) {
      if (!g.is_string() || g.get<std::string>().empty()) invalid("\"genres\" must be a list of text values.");
      t.genres.push_back(g.get<std::string>());
    }
  }
  t.poster = source_file(folder, require_string(j, "poster", ""), "Poster image");
  t.backdrop = source_file(folder, require_string(j, "backdrop", ""), "Backdrop image");
  t.hls = j.value("hls", true);
  if (j.contains("credits")) {
    if (!j["credits"].is_object()) invalid("\"credits\" must be an object.");
    t.credits = j["credits"].dump();
    if (t.credits.size() > 16 * 1024) invalid("\"credits\" is too long.");
  }
  if (j.contains("artwork")) {
    if (!j["artwork"].is_object()) invalid("\"artwork\" must be an object with poster and backdrop details.");
    t.artwork = j["artwork"];
  }

  if (t.kind == "movie") {
    t.video = source_file(folder, require_string(j, "video", ""), "Video file");
    t.captions = parse_captions(j, folder, "");
  } else {
    if (!j.contains("episodes") || !j["episodes"].is_array() || j["episodes"].empty()) {
      invalid("a series needs an \"episodes\" list with at least one episode.");
    }
    for (const auto& e : j["episodes"]) {
      EpisodeSpec ep;
      const std::string where = "episode ";
      ep.id = require_string(e, "id", where);
      if (!is_valid_slug(ep.id)) invalid("episode \"id\" must use lowercase letters, numbers, and single hyphens.");
      ep.season = e.value("season", 1);
      ep.number = e.value("episode", 0);
      if (ep.season < 1 || ep.number < 1) invalid("episode \"season\" and \"episode\" must be 1 or higher.");
      ep.name = require_string(e, "name", where);
      ep.synopsis = require_string(e, "synopsis", where);
      ep.video = source_file(folder, require_string(e, "video", where), "Episode video");
      if (e.contains("still")) ep.still = source_file(folder, require_string(e, "still", where), "Episode still");
      ep.hls = e.value("hls", t.hls);
      ep.captions = parse_captions(e, folder, where);
      t.episodes.push_back(ep);
    }
  }
  return t;
}

bool needs_update(const fs::path& source, const fs::path& output, bool force) {
  if (force || !fs::exists(output)) return true;
  return fs::last_write_time(source) > fs::last_write_time(output);
}

void run_ffmpeg(std::vector<std::string> args, const std::string& what) {
  args.insert(args.begin(), {"ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y"});
  if (run_process(args).exit_code != 0) throw std::runtime_error("ffmpeg failed while " + what + ".");
}

}  // namespace

void make_renditions(const fs::path& source, const fs::path& dest_base, const int* widths, size_t count,
                     double aspect, bool force) {
  for (size_t i = 0; i < count; ++i) {
    const int w = widths[i];
    const int h = static_cast<int>(w * aspect + 0.5) / 2 * 2;
    const fs::path out = dest_base.string() + "-" + std::to_string(w) + ".jpg";
    if (!needs_update(source, out, force)) continue;
    run_ffmpeg({"-i", source.string(), "-vf",
                "scale=" + std::to_string(w) + ":" + std::to_string(h) +
                    ":force_original_aspect_ratio=increase,crop=" + std::to_string(w) + ":" + std::to_string(h),
                "-frames:v", "1", "-q:v", "4", out.string()},
               "resizing " + source.filename().string());
  }
}

namespace {

double probe_duration(const fs::path& video) {
  const auto r = run_process({"ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                              "default=noprint_wrappers=1:nokey=1", video.string()},
                             true);
  if (r.exit_code != 0) throw std::runtime_error("ffprobe could not read " + video.string());
  try {
    return std::stod(r.output);
  } catch (const std::exception&) {
    throw std::runtime_error("ffprobe returned no duration for " + video.string());
  }
}


struct StreamCodecs {
  std::string video;  // first video stream
  std::string audio;  // first audio stream ("" when none)
};

StreamCodecs stream_codecs(const fs::path& video) {
  StreamCodecs c;
  for (const char* sel : {"v:0", "a:0"}) {
    const auto r = run_process({"ffprobe", "-v", "error", "-select_streams", sel, "-show_entries", "stream=codec_name",
                                "-of", "default=noprint_wrappers=1:nokey=1", video.string()},
                               true);
    if (r.exit_code != 0) throw std::runtime_error("ffprobe could not read " + video.string());
    auto name = r.output.substr(0, r.output.find('\n'));
    (std::string(sel) == "v:0" ? c.video : c.audio) = name;
  }
  if (c.video.empty()) throw std::runtime_error("The file has no video stream: " + video.string());
  return c;
}

struct VideoOutput {
  std::vector<std::pair<std::string, std::string>> sources;  // kind, path relative to media root
  std::vector<std::pair<CaptionSpec, std::string>> captions;
  int runtime_seconds = 0;
};

VideoOutput process_video(const fs::path& media_root, const fs::path& dest_dir, const fs::path& video, bool hls,
                          const std::vector<CaptionSpec>& captions, bool force) {
  fs::create_directories(dest_dir);
  VideoOutput out;
  const fs::path mp4 = dest_dir / "video.mp4";
  if (needs_update(video, mp4, force)) {
    log::info("Preparing " + mp4.string());
    const fs::path tmp = dest_dir / "video.tmp.mp4";
    std::vector<std::string> args = {"-i", video.string(), "-map", "0:v:0", "-map", "0:a:0?"};
    const auto codecs = stream_codecs(video);
    // Copy what browsers already play; re-encode only the stream that needs it. An H.264
    // film with an MP3 track keeps its video bit for bit and gets an AAC track.
    if (codecs.video == "h264") {
      args.insert(args.end(), {"-c:v", "copy"});
    } else {
      args.insert(args.end(), {"-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
                               "-force_key_frames", "expr:gte(t,n_forced*2)"});
    }
    if (codecs.audio.empty() || codecs.audio == "aac") {
      args.insert(args.end(), {"-c:a", "copy"});
    } else {
      args.insert(args.end(), {"-c:a", "aac", "-b:a", "160k", "-ac", "2"});
    }
    args.insert(args.end(), {"-movflags", "+faststart", tmp.string()});
    run_ffmpeg(args, "preparing " + video.filename().string());
    fs::rename(tmp, mp4);
  }
  const auto rel = [&](const fs::path& p) { return fs::relative(p, media_root).generic_string(); };

  if (hls) {
    const fs::path hls_dir = dest_dir / "hls";
    const fs::path playlist = hls_dir / "index.m3u8";
    if (needs_update(mp4, playlist, force)) {
      log::info("Packaging HLS in " + hls_dir.string());
      fs::remove_all(hls_dir);
      fs::create_directories(hls_dir);
      run_ffmpeg({"-i", mp4.string(), "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-f", "hls", "-hls_time", "4",
                  "-hls_playlist_type", "vod", "-hls_flags", "independent_segments", "-hls_segment_filename",
                  (hls_dir / "segment-%03d.ts").string(), playlist.string()},
                 "packaging HLS");
    }
    out.sources.emplace_back("hls", rel(playlist));
  }
  out.sources.emplace_back("mp4", rel(mp4));

  for (const auto& c : captions) {
    const fs::path dest = dest_dir / ("captions-" + c.language + ".vtt");
    if (needs_update(c.file, dest, force)) {
      if (c.file.extension() == ".vtt") {
        fs::copy_file(c.file, dest, fs::copy_options::overwrite_existing);
      } else {
        run_ffmpeg({"-i", c.file.string(), dest.string()}, "converting captions");
      }
    }
    out.captions.emplace_back(c, rel(dest));
  }
  out.runtime_seconds = static_cast<int>(probe_duration(mp4) + 0.5);
  return out;
}

void insert_media(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id,
                  const VideoOutput& media) {
  for (const auto& [kind, path] : media.sources) {
    db.prepare("INSERT INTO media_sources (title_id, episode_id, kind, path) VALUES (?1, ?2, ?3, ?4);")
        .bind(1, title_id)
        .bind(2, episode_id)
        .bind(3, kind)
        .bind(4, path)
        .run();
  }
  for (const auto& [spec, path] : media.captions) {
    db.prepare(
          "INSERT INTO caption_tracks (title_id, episode_id, language, label, path, is_default)"
          " VALUES (?1, ?2, ?3, ?4, ?5, ?6);")
        .bind(1, title_id)
        .bind(2, episode_id)
        .bind(3, spec.language)
        .bind(4, spec.label)
        .bind(5, path)
        .bind(6, spec.is_default ? 1 : 0)
        .run();
  }
}

}  // namespace

ImportResult import_title(const Config& config, Database& db, const fs::path& folder_in,
                          const ImportOptions& options) {
  const fs::path folder = fs::absolute(folder_in).lexically_normal();
  if (!fs::is_directory(folder)) throw std::runtime_error("Not a folder: " + folder.string());
  const TitleSpec spec = parse_spec(folder);
  ImportResult result{spec.id, spec.name, false, static_cast<int>(spec.episodes.size())};

  const fs::path title_dir = config.media_root / "library" / spec.id;
  if (options.skip_existing) {
    auto q = db.prepare("SELECT 1 FROM titles WHERE id = ?1;");
    q.bind(1, spec.id);
    if (q.step() && fs::exists(title_dir)) {
      result.skipped = true;
      return result;
    }
  }
  for (const char* tool : {"ffmpeg", "ffprobe"}) {
    if (!program_available(tool)) throw std::runtime_error(std::string(tool) + " is required to import media.");
  }

  fs::create_directories(title_dir);
  bool exists = false;
  {
    auto q = db.prepare("SELECT 1 FROM titles WHERE id = ?1;");
    q.bind(1, spec.id);
    exists = q.step();
  }
  // Artwork the owner locked in the Owner Panel is never overwritten by an import.
  auto locked = [&](const char* kind) {
    auto q = db.prepare("SELECT locked FROM artwork WHERE title_id = ?1 AND episode_id = '' AND kind = ?2;");
    q.bind(1, spec.id).bind(2, kind);
    return q.step() && q.int64(0) != 0;
  };
  const bool poster_locked = locked("poster");
  const bool backdrop_locked = locked("backdrop");
  if (!poster_locked) {
    make_renditions(spec.poster, title_dir / "poster", kPosterWidths, std::size(kPosterWidths), 1.5, options.force_media);
  }
  if (!backdrop_locked) {
    make_renditions(spec.backdrop, title_dir / "backdrop", kBackdropWidths, std::size(kBackdropWidths), 9.0 / 16.0,
                    options.force_media);
  }

  std::optional<VideoOutput> movie_media;
  std::vector<VideoOutput> episode_media;
  if (spec.kind == "movie") {
    movie_media = process_video(config.media_root, title_dir, spec.video, spec.hls, spec.captions, options.force_media);
  } else {
    for (const auto& ep : spec.episodes) {
      const fs::path ep_dir = title_dir / ep.id;
      auto media = process_video(config.media_root, ep_dir, ep.video, ep.hls, ep.captions, options.force_media);
      const fs::path still_source = ep.still ? *ep.still : ep_dir / "still-source.jpg";
      if (!ep.still && needs_update(ep_dir / "video.mp4", still_source, options.force_media)) {
        const int at = std::max(1, media.runtime_seconds / 4);
        run_ffmpeg({"-ss", std::to_string(at), "-i", (ep_dir / "video.mp4").string(), "-frames:v", "1", "-q:v", "3",
                    still_source.string()},
                   "capturing an episode still");
      }
      make_renditions(still_source, ep_dir / "still", kStillWidths, std::size(kStillWidths), 9.0 / 16.0,
                      options.force_media);
      episode_media.push_back(std::move(media));
    }
  }

  const std::int64_t now = now_ms();
  Transaction tx(db);
  const bool keep_metadata = exists && options.preserve_owner_edits;
  if (keep_metadata) {
    // Same ID, watch history and owner edits (name, synopsis, genres, focal point, status):
    // only the media, runtime and credits are refreshed.
    db.prepare("UPDATE titles SET runtime_seconds = ?2, credits = ?3, updated_at = ?4 WHERE id = ?1;")
        .bind(1, spec.id)
        .bind(2, movie_media ? std::optional<std::int64_t>(movie_media->runtime_seconds) : std::nullopt)
        .bind(3, spec.credits)
        .bind(4, now)
        .run();
  } else {
  db.prepare(
        "INSERT INTO titles (id, kind, name, synopsis, year, maturity_rating, runtime_seconds, featured, created_at,"
        " updated_at, published_at, backdrop_focus) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?9, COALESCE(?10, ''))"
        " ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, synopsis = excluded.synopsis,"
        " year = excluded.year, maturity_rating = excluded.maturity_rating, "
        // A focal point set in the Owner Panel survives a re-import without one.
        " backdrop_focus = CASE WHEN ?10 IS NULL THEN titles.backdrop_focus ELSE excluded.backdrop_focus END,"
        " runtime_seconds = excluded.runtime_seconds, featured = excluded.featured, updated_at = excluded.updated_at,"
        // A re-import keeps the original publication date (and the owner's draft status).
        " published_at = CASE WHEN titles.status = 'published' THEN COALESCE(titles.published_at, excluded.published_at)"
        " ELSE titles.published_at END;")
      .bind(1, spec.id)
      .bind(2, spec.kind)
      .bind(3, spec.name)
      .bind(4, spec.synopsis)
      .bind(5, spec.year)
      .bind(6, spec.maturity_rating)
      .bind(7, movie_media ? std::optional<std::int64_t>(movie_media->runtime_seconds) : std::nullopt)
      .bind(8, spec.featured ? 1 : 0)
      .bind(9, now)
      .bind(10, spec.backdrop_focus)
      .run();
  db.prepare("UPDATE titles SET credits = ?2 WHERE id = ?1;").bind(1, spec.id).bind(2, spec.credits).run();
  }
  // Artwork provenance: one row per placement, never touching a locked choice.
  for (const char* kind : {"poster", "backdrop"}) {
    const json info = spec.artwork.is_object() && spec.artwork.contains(kind) && spec.artwork[kind].is_object()
                          ? spec.artwork[kind]
                          : json::object();
    const fs::path& file = std::string(kind) == "poster" ? spec.poster : spec.backdrop;
    std::ifstream in(file, std::ios::binary);
    const std::string bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    db.prepare(
          "INSERT INTO artwork (title_id, episode_id, kind, status, provider, source_url, attribution, reuse_status,"
          " content_hash, updated_at) VALUES (?1, '', ?2, 'owner', ?3, ?4, ?5, ?6, ?7, ?8)"
          " ON CONFLICT (title_id, episode_id, kind) DO UPDATE SET status = 'owner', provider = excluded.provider,"
          " source_url = excluded.source_url, attribution = excluded.attribution, reuse_status = excluded.reuse_status,"
          " content_hash = excluded.content_hash, detail = '', updated_at = excluded.updated_at WHERE artwork.locked = 0;")
        .bind(1, spec.id)
        .bind(2, kind)
        .bind(3, info.value("provider", std::string("Title folder import")))
        .bind(4, info.value("sourceUrl", std::string()))
        .bind(5, info.value("attribution", std::string()))
        .bind(6, info.value("reuseStatus", std::string("owner_supplied")) == "licensed" ? "licensed" : "owner_supplied")
        .bind(7, sha256_hex(bytes))
        .bind(8, now)
        .run();
  }
  if (!poster_locked || !backdrop_locked) {
    db.prepare("UPDATE titles SET poster_mode = CASE WHEN ?2 THEN poster_mode ELSE 'library' END,"
               " backdrop_mode = CASE WHEN ?3 THEN backdrop_mode ELSE 'library' END,"
               " artwork_version = artwork_version + 1 WHERE id = ?1;")
        .bind(1, spec.id)
        .bind(2, poster_locked ? 1 : 0)
        .bind(3, backdrop_locked ? 1 : 0)
        .run();
  }
  // Replace only what the importer owns. Owner Panel changes survive a re-import:
  // remote sources, uploaded captions, episodes added in the panel, publication status,
  // and artwork set in the panel.
  if (!keep_metadata) db.prepare("DELETE FROM title_genres WHERE title_id = ?1;").bind(1, spec.id).run();
  db.prepare("DELETE FROM media_sources WHERE title_id = ?1 AND origin = 'library';").bind(1, spec.id).run();
  db.prepare("DELETE FROM caption_tracks WHERE title_id = ?1 AND origin = 'library';").bind(1, spec.id).run();
  for (const auto& g : keep_metadata ? std::vector<std::string>{} : spec.genres) {
    db.prepare("INSERT OR IGNORE INTO title_genres (title_id, genre) VALUES (?1, ?2);")
        .bind(1, spec.id)
        .bind(2, g)
        .run();
  }
  if (movie_media) insert_media(db, spec.id, std::nullopt, *movie_media);
  for (size_t i = 0; i < spec.episodes.size(); ++i) {
    const auto& ep = spec.episodes[i];
    db.prepare(
          "INSERT INTO episodes (id, title_id, season_number, episode_number, name, synopsis, runtime_seconds,"
          " has_still, published_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)"
          " ON CONFLICT(id) DO UPDATE SET season_number = excluded.season_number,"
          " episode_number = excluded.episode_number, name = excluded.name, synopsis = excluded.synopsis,"
          " runtime_seconds = excluded.runtime_seconds, has_still = 1 WHERE episodes.title_id = excluded.title_id;")
        .bind(1, ep.id)
        .bind(2, spec.id)
        .bind(3, ep.season)
        .bind(4, ep.number)
        .bind(5, ep.name)
        .bind(6, ep.synopsis)
        .bind(7, episode_media[i].runtime_seconds)
        .bind(8, now)
        .run();
    insert_media(db, spec.id, ep.id, episode_media[i]);
  }
  tx.commit();
  return result;
}

}  // namespace milf
