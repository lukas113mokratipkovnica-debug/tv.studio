// MILF Studios API and administration command-line tool.
#include <termios.h>
#include <unistd.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "audit.hpp"
#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"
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
  import <folder> [--skip-existing] [--force-media]
                                Import a title folder that contains title.json.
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
                << "Media origins:   " << config.media_allowed_origins.size() << " approved\n";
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
