// MILF Studios API and administration command-line tool.
#include <termios.h>
#include <unistd.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <ctime>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "audit.hpp"
#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"
#include "artwork.hpp"
#include "discovery.hpp"
#include "http_server.hpp"
#include "importer.hpp"
#include "logger.hpp"
#include "migrations.hpp"
#include "security.hpp"

namespace {

void print_usage() {
  std::cout << R"(MILF Studios API

Usage: milf-studios-api <command> [options]

Commands:
  serve                         Run migrations and start the API (default).
  migrate                       Apply pending database migrations (a populated
                                database is backed up first).
  set-owner-password [--password-stdin]
                                Set or rotate the Owner Panel password. Asks twice
                                with hidden input. Ends every owner session. Run it
                                on the server to recover owner access.
  set-moderator-password [--password-stdin]
                                Set or rotate the shared Moderator Panel password.
                                Ends every moderator session.
  revoke-sessions --role owner|moderator|all
                                End sessions without changing passwords.
  disable-access --role owner|moderator
                                Remove a role's password and end its sessions.
  access-status                 Show which roles are set up and their session
                                counts (never shows passwords or hashes).
  import <folder> [--skip-existing] [--force-media] [--preserve-owner-edits]
                                Import a title folder that contains title.json.
  sync-status                   Show the daily catalog check: schedule, source,
                                last runs and items needing attention.
  sync-now                      Run the catalog check now (same logic as the
                                schedule and the Owner Panel "Run now").
  sync-import <file.csv>        Import candidates from a CSV file for review.
  sync-feed <https-url>|--clear Set or remove the partner feed URL.
  sync-pause | sync-resume      Pause or resume the daily schedule.
  sync-draft <candidate>        Create a private catalog draft from a candidate.
  artwork-check                 Check the TMDB token with one request (the token
                                is read from TMDB_READ_ACCESS_TOKEN, never printed).
  artwork-refresh [--title <id>] [--force] [--limit N]
                                Import posters, backdrops and episode stills from
                                TMDB for titles with a stable ID. Owner and locked
                                artwork is kept (--force also replaces unlocked
                                owner artwork).
  artwork-status                Artwork counts and items needing attention.
  config                        Show the resolved settings.
  help                          Show this help.

--password-stdin reads one line from standard input (for automation); passwords are
never accepted as command-line arguments.
Settings come from <repository>/.env; environment variables override them.
)";
}

std::string option_value(const std::vector<std::string>& args, const std::string& name) {
  for (size_t i = 0; i + 1 < args.size(); ++i) {
    if (args[i] == name) return args[i + 1];
  }
  return {};
}

bool has_flag(const std::vector<std::string>& args, const std::string& name) {
  for (const auto& a : args) {
    if (a == name) return true;
  }
  return false;
}

std::string read_hidden(const std::string& prompt) {
  std::cout << prompt << std::flush;
  termios old_settings{};
  const bool tty = ::isatty(STDIN_FILENO) && ::tcgetattr(STDIN_FILENO, &old_settings) == 0;
  if (tty) {
    termios hidden = old_settings;
    hidden.c_lflag &= ~static_cast<tcflag_t>(ECHO);
    ::tcsetattr(STDIN_FILENO, TCSANOW, &hidden);
  }
  std::string value;
  std::getline(std::cin, value);
  if (tty) {
    ::tcsetattr(STDIN_FILENO, TCSANOW, &old_settings);
    std::cout << '\n';
  }
  return value;
}

std::unique_ptr<milf::Database> open_database(const milf::Config& config) {
  std::filesystem::create_directories(config.database_path.parent_path());
  auto db = std::make_unique<milf::Database>(config.database_path);
  milf::run_migrations(*db, milf::migration_backup_path(config.database_path, milf::latest_migration_version()));
  return db;
}

std::string console_actor() {
  const char* user = std::getenv("USER");
  return std::string("server console") + (user && *user ? " (" + std::string(user) + ")" : "");
}

int set_password_command(const milf::Config& config, milf::Role role, const std::vector<std::string>& args) {
  const bool from_stdin = has_flag(args, "--password-stdin");
  for (const auto& a : args) {
    if (a.rfind("--password=", 0) == 0 || a == "--password") {
      std::cerr << "Error: passwords are never accepted as arguments. Use the hidden prompt or --password-stdin.\n";
      return 2;
    }
  }
  const std::string role_label = milf::role_name(role);
  std::string password;
  if (from_stdin) {
    std::getline(std::cin, password);
    if (!password.empty() && password.back() == '\r') password.pop_back();
  } else {
    if (!::isatty(STDIN_FILENO)) {
      std::cerr << "Error: run this command in an interactive terminal, or use --password-stdin.\n";
      return 2;
    }
    password = read_hidden("New " + role_label + " password (at least 12 characters, input hidden): ");
    const auto confirm = read_hidden("Repeat the " + role_label + " password: ");
    if (password != confirm) {
      std::cerr << "Error: the passwords do not match. Nothing was changed.\n";
      return 2;
    }
  }
  if (const auto error = milf::validate_access_password(password); !error.empty()) {
    std::cerr << "Error: " << error << " Nothing was changed.\n";
    return 2;
  }
  auto db = open_database(config);
  milf::set_role_password(*db, role, password, console_actor());
  std::fill(password.begin(), password.end(), '\0');
  std::cout << "The " << role_label << " password is set. Every existing " << role_label
            << " session has been signed out.\n"
            << "Open the private entrance by double-clicking (or double-tapping) the F in the MILF Studios logo.\n";
  return 0;
}

int access_status_command(const milf::Config& config) {
  auto db = open_database(config);
  const auto s = milf::access_status(*db, milf::now_ms());
  auto when = [](std::int64_t ms) {
    if (ms == 0) return std::string("-");
    const std::time_t t = static_cast<std::time_t>(ms / 1000);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof buf, "%Y-%m-%d %H:%M UTC", &tm);
    return std::string(buf);
  };
  std::cout << "Owner password:     " << (s.owner_configured ? "set (changed " + when(s.owner_updated_at) + ")" : "NOT SET")
            << "\nModerator password: "
            << (s.moderator_configured ? "set (changed " + when(s.moderator_updated_at) + ")" : "NOT SET")
            << "\nActive sessions:    " << s.owner_sessions << " owner, " << s.moderator_sessions << " moderator\n";
  if (!s.owner_configured && !s.moderator_configured) {
    std::cout << "Private access is disabled until a password is set (set-owner-password).\n";
  }
  return 0;
}

std::string utc_text(std::int64_t ms) {
  const std::time_t t = static_cast<std::time_t>(ms / 1000);
  std::tm tm{};
  gmtime_r(&t, &tm);
  char buf[32];
  std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M UTC", &tm);
  return buf;
}

void print_run(const nlohmann::json& run) {
  if (run.is_null()) {
    std::cout << "  (none)\n";
    return;
  }
  std::cout << "  #" << run["id"].get<std::int64_t>() << ' ' << run["status"].get<std::string>() << " ("
            << run["trigger"].get<std::string>() << ", " << run["channel"].get<std::string>() << ") started "
            << utc_text(run["startedAt"].get<std::int64_t>()) << '\n';
  if (!run["errorCode"].get<std::string>().empty()) {
    std::cout << "    " << run["errorCode"].get<std::string>() << ": " << run["errorMessage"].get<std::string>() << '\n';
  } else {
    std::cout << "    " << run["itemsSeen"] << " items; new: " << run["newMovies"] << " movies, " << run["newSeries"]
              << " series, " << run["newEpisodes"] << " episodes; " << run["duplicatesSkipped"] << " duplicates skipped; "
              << run["needsReview"] << " need review; " << run["unchanged"] << " already known\n";
  }
}

int artwork_command(const milf::Config& config, const std::string& command, const std::vector<std::string>& args) {
  milf::ArtworkService service(config);
  if (command == "artwork-check") {
    const auto r = service.check_provider();
    if (!r["configured"].get<bool>()) {
      std::cout << "TMDB: not configured (TMDB_READ_ACCESS_TOKEN is empty).\n";
      return 1;
    }
    std::cout << "TMDB: " << (r["authenticated"].get<bool>() ? "authenticated" : "NOT authenticated") << " (HTTP "
              << r["status"] << (r["error"].is_string() ? ", " + r["error"].get<std::string>() : "") << ")\n";
    return r["authenticated"].get<bool>() ? 0 : 1;
  }
  auto db = open_database(config);
  if (command == "artwork-refresh") {
    milf::ArtworkOptions options;
    if (const auto t = option_value(args, "--title"); !t.empty()) options.title_id = t;
    if (const auto l = option_value(args, "--limit"); !l.empty()) options.limit = std::stoi(l);
    options.force = std::find(args.begin(), args.end(), "--force") != args.end();
    const auto report = service.refresh(*db, options);
    std::cout << report.to_json().dump(2) << '\n';
    return report.error.empty() ? 0 : 1;
  }
  if (command == "artwork-status") {
    std::cout << service.summary(*db).dump(2) << '\n';
    return 0;
  }
  std::cerr << "Error: unknown command " << command << ". Run help for the list.\n";
  return 2;
}

int sync_command(const milf::Config& config, const std::string& command, const std::vector<std::string>& args) {
  auto db = open_database(config);
  milf::DiscoveryService service(config);
  const auto actor = console_actor();
  if (command == "sync-now") {
    const auto out = service.run_feed(*db, "console", "console", actor);
    if (out.http_status >= 400) {
      std::cerr << "Error: " << out.message << '\n';
      return 1;
    }
    print_run(out.run);
    const auto status = out.run["status"].get<std::string>();
    return status == "failed" ? 1 : 0;
  }
  if (command == "sync-import") {
    if (args.size() < 2) {
      std::cerr << "Error: sync-import needs a CSV file path.\n";
      return 2;
    }
    std::ifstream in(args[1], std::ios::binary);
    if (!in) {
      std::cerr << "Error: cannot read " << args[1] << ".\n";
      return 1;
    }
    std::string body((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    if (body.size() > milf::DiscoveryService::kMaxCsvBytes) {
      std::cerr << "Error: CSV files must be 2 MiB or smaller.\n";
      return 1;
    }
    milf::record_audit(*db, milf::now_ms(), "console", actor, "discovery.csv_imported", "catalog-sync",
                       std::to_string(body.size()) + " bytes");
    const auto out = service.import_csv(*db, body, "console", actor);
    print_run(out.run);
    return out.http_status >= 400 || out.run["status"] == "failed" ? 1 : 0;
  }
  if (command == "sync-feed") {
    if (args.size() < 2) {
      std::cerr << "Error: sync-feed needs an https:// URL or --clear.\n";
      return 2;
    }
    const std::string url = args[1] == "--clear" ? "" : args[1];
    if (const auto e = milf::check_feed_url(url, config.is_production()); !e.empty()) {
      std::cerr << "Error: " << e << '\n';
      return 2;
    }
    const auto now = milf::now_ms();
    db->prepare("UPDATE discovery_state SET feed_url = ?1, updated_at = ?2 WHERE id = 1;").bind(1, url).bind(2, now).run();
    milf::record_audit(*db, now, "console", actor, "discovery.source_changed", "catalog-sync",
                       url.empty() ? "Feed removed" : "Feed set to " + milf::redact_url(url));
    std::cout << (url.empty() ? "Feed removed." : "Feed set to " + milf::redact_url(url) + ".") << '\n';
    return 0;
  }
  if (command == "sync-draft") {
    // Creates a private catalog draft from a candidate (same as the Owner Panel button).
    if (args.size() < 2) {
      std::cerr << "Error: sync-draft needs a candidate number (see sync-status or the Owner Panel).\n";
      return 2;
    }
    milf::OwnerCatalog owner(config);
    milf::AccessIdentity identity;
    identity.role = milf::Role::owner;
    identity.audit_id = "CONSOLE";
    const auto r = service.create_draft(*db, owner, std::stoll(args[1]), nlohmann::json::object(), identity);
    if (r.status >= 400) {
      std::cerr << "Error: " << r.message << '\n';
      return 1;
    }
    std::cout << "Draft created (private until published): " << r.body.value("draftTitleId", std::string()) << '\n';
    return 0;
  }
  if (command == "sync-pause" || command == "sync-resume") {
    const bool pause = command == "sync-pause";
    const auto now = milf::now_ms();
    db->prepare("UPDATE discovery_state SET schedule_paused = ?1, updated_at = ?2 WHERE id = 1;").bind(1, pause ? 1 : 0).bind(2, now).run();
    milf::record_audit(*db, now, "console", actor, pause ? "discovery.schedule_paused" : "discovery.schedule_resumed",
                       "catalog-sync", "");
    std::cout << (pause ? "Daily catalog check paused." : "Daily catalog check resumed.") << '\n';
    return 0;
  }
  if (command == "sync-status") {
    const auto h = service.health(*db, true, milf::now_ms());
    const auto& s = h["schedule"];
    std::cout << "Schedule:      " << (s["enabled"].get<bool>() ? "enabled" : "disabled (DISCOVERY_SCHEDULE_ENABLED=false)")
              << (s["paused"].get<bool>() ? ", paused in the Owner Panel" : "") << "; daily at "
              << s["time"].get<std::string>() << ' ' << s["timeZone"].get<std::string>()
              << " (runs inside the API server process)\n";
    if (!s["nextRunAt"].is_null()) std::cout << "Next check:    " << utc_text(s["nextRunAt"].get<std::int64_t>()) << '\n';
    const auto& src = h["source"];
    const auto kind = src["kind"].get<std::string>();
    const auto& totals = h["totals"];
    std::cout << "Source:        "
              << (kind == "partner_feed" ? "partner feed " + src["feedUrl"].get<std::string>()
                  : kind == "none"       ? std::string("none configured")
                                         : src["label"].get<std::string>() + " (DISCOVERY_COLLECTOR_COMMAND)")
              << '\n'
              << "Feed token:    " << (src["tokenConfigured"].get<bool>() ? "set" : "not set") << '\n'
              << "CineJoy:       " << h["cinejoy"]["label"].get<std::string>() << '\n'
              << "Last success:  "
              << (h["lastSuccessAt"].is_null() ? "never" : utc_text(h["lastSuccessAt"].get<std::int64_t>())) << '\n'
              << "Discovered:    " << totals["moviesDiscovered"] << " movies, " << totals["seriesDiscovered"] << " series, "
              << totals["episodesDiscovered"] << " episodes; " << totals["episodesAdded"] << " episodes added, "
              << totals["titlesPublished"] << " published\n"
              << "Awaiting:      " << h["pending"]["awaitingReview"] << " item(s) awaiting review; "
              << totals["failedSinceLastSuccess"] << " failed run(s) since the last success\n"
              << "Attention:     " << h["pending"]["needsAttention"] << " item(s) (new or needing review, plus open flags)\n"
              << "Recent runs:\n";
    for (const auto& run : h["recentRuns"]) print_run(run);
    if (h["recentRuns"].empty()) std::cout << "  (none)\n";
    return 0;
  }
  std::cerr << "Unknown command \"" << command << "\".\n";
  return 2;
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  const std::string command = args.empty() ? "serve" : args.front();
  if (command == "help" || command == "--help" || command == "-h") {
    print_usage();
    return 0;
  }
  try {
    const milf::Config config = milf::load_config();
    milf::log::set_level(config.log_level);

    if (command == "serve") return milf::run_server(config);
    if (command == "migrate") {
      std::filesystem::create_directories(config.database_path.parent_path());
      milf::Database db(config.database_path);
      const int applied = milf::run_migrations(
          db, milf::migration_backup_path(config.database_path, milf::latest_migration_version()));
      std::cout << "Database is up to date (" << applied << " migration(s) applied, schema version "
                << milf::latest_migration_version() << ").\n";
      return 0;
    }
    if (command == "set-owner-password") return set_password_command(config, milf::Role::owner, args);
    if (command == "set-moderator-password") return set_password_command(config, milf::Role::moderator, args);
    if (command == "access-status") return access_status_command(config);
    if (command == "revoke-sessions" || command == "disable-access") {
      const auto role_arg = option_value(args, "--role");
      const bool all = command == "revoke-sessions" && role_arg == "all";
      const auto role = milf::parse_role(role_arg);
      if (!role && !all) {
        std::cerr << "Error: " << command << " needs --role owner" << (command == "revoke-sessions" ? "|moderator|all" : "|moderator")
                  << ".\n";
        return 2;
      }
      auto db = open_database(config);
      if (command == "disable-access") {
        milf::disable_role(*db, *role, console_actor());
        std::cout << "The " << milf::role_name(*role) << " password was removed and its sessions ended.\n";
        return 0;
      }
      std::int64_t ended = 0;
      const auto now = milf::now_ms();
      for (const auto r : {milf::Role::owner, milf::Role::moderator}) {
        if (all || r == *role) {
          ended += milf::revoke_role_sessions(*db, r, now);
          milf::record_audit(*db, now, "console", console_actor(), "sessions.revoked", milf::role_name(r), "");
        }
      }
      std::cout << "Ended " << ended << " session(s).\n";
      return 0;
    }
    if (command == "create-admin" || command == "delete-admin" || command == "list-admins") {
      std::cerr << "\"" << command << "\" was replaced by private access passwords. Use set-owner-password and "
                << "set-moderator-password (see README, \"Private Access Setup\").\n";
      return 2;
    }
    if (command == "import") {
      if (args.size() < 2 || args[1].rfind("--", 0) == 0) {
        std::cerr << "Error: import needs a folder path, for example: import ./imports/my-movie\n";
        return 2;
      }
      milf::ImportOptions options;
      options.skip_existing = has_flag(args, "--skip-existing");
      options.force_media = has_flag(args, "--force-media");
      options.preserve_owner_edits = has_flag(args, "--preserve-owner-edits");
      std::filesystem::create_directories(config.media_root);
      auto db = open_database(config);
      const auto result = milf::import_title(config, *db, args[1], options);
      if (result.skipped) {
        std::cout << "Skipped \"" << result.name << "\" (" << result.title_id << "): already in the catalog.\n";
      } else {
        std::cout << "Imported \"" << result.name << "\" (" << result.title_id << ")";
        if (result.episodes > 0) std::cout << " with " << result.episodes << " episode(s)";
        std::cout << ".\n";
      }
      return 0;
    }
    if (command.rfind("sync-", 0) == 0) return sync_command(config, command, args);
    if (command.rfind("artwork-", 0) == 0) return artwork_command(config, command, args);
    if (command == "config") {
      std::cout << "Repository root: " << config.repo_root.string() << '\n'
                << "APP_ENV:         " << config.app_env << '\n'
                << "APP_PUBLIC_URL:  " << config.app_public_url << '\n'
                << "API address:     " << config.bind_address << ':' << config.api_port << '\n'
                << "DATABASE_PATH:   " << config.database_path.string() << '\n'
                << "MEDIA_ROOT:      " << config.media_root.string() << '\n'
                << "Secure cookies:  " << (config.cookie_secure ? "yes" : "no") << '\n'
                << "Trust proxy:     " << (config.trust_proxy ? "yes" : "no") << '\n'
                << "WEB_ROOT:        " << (config.web_root.empty() ? "(not served by the API)" : config.web_root.string()) << '\n'
                << "Media origins:   " << config.media_allowed_origins.size() << " approved\n"
                << "Catalog check:   " << (config.discovery_schedule_enabled ? "daily at " : "disabled (")
                << (config.discovery_hour < 10 ? "0" : "") << config.discovery_hour << ':'
                << (config.discovery_minute < 10 ? "0" : "") << config.discovery_minute << ' ' << config.discovery_timezone
                << (config.discovery_schedule_enabled ? "" : ")") << '\n'
                << "Feed token:      " << (config.discovery_feed_token.empty() ? "not set" : "set (hidden)") << '\n'
                << "TMDB token:      " << (config.tmdb_read_access_token.empty() ? "not set" : "set (hidden)") << '\n';
      return 0;
    }
    std::cerr << "Unknown command \"" << command << "\".\n\n";
    print_usage();
    return 2;
  } catch (const std::exception& e) {
    std::cerr << "Error: " << e.what() << '\n';
    return 1;
  }
}
