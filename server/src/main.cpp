// MILF Studios API and administration command-line tool.
#include <termios.h>
#include <unistd.h>

#include <cstdio>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "auth.hpp"
#include "config.hpp"
#include "database.hpp"
#include "http_server.hpp"
#include "importer.hpp"
#include "logger.hpp"
#include "migrations.hpp"

namespace {

void print_usage() {
  std::cout << R"(MILF Studios API

Usage: milf-studios-api <command> [options]

Commands:
  serve                         Run migrations and start the API (default).
  migrate                       Apply pending database migrations.
  create-admin [--username NAME] [--password-stdin]
                                Create an administrator. Prompts for the username
                                and asks for the password twice with hidden input.
                                --password-stdin reads the password from standard
                                input instead (for automation).
  delete-admin --username NAME  Delete an administrator and their sessions.
  list-admins                   List administrator usernames, one per line.
  import <folder> [--skip-existing] [--force-media]
                                Import a title folder that contains title.json.
  config                        Show the resolved settings.
  help                          Show this help.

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
  milf::run_migrations(*db);
  return db;
}

int create_admin_command(const milf::Config& config, const std::vector<std::string>& args) {
  std::string username = option_value(args, "--username");
  const bool from_stdin = has_flag(args, "--password-stdin");
  if (username.empty()) {
    if (from_stdin) {
      std::cerr << "Error: --password-stdin needs --username NAME.\n";
      return 2;
    }
    std::cout << "Administrator username: " << std::flush;
    std::getline(std::cin, username);
  }
  if (const auto error = milf::validate_admin_username(username); !error.empty()) {
    std::cerr << "Error: " << error << '\n';
    return 2;
  }
  std::string password;
  if (from_stdin) {
    std::getline(std::cin, password);
  } else {
    if (!::isatty(STDIN_FILENO)) {
      std::cerr << "Error: run this command in an interactive terminal, or use --password-stdin.\n";
      return 2;
    }
    password = read_hidden("Password (at least 12 characters, input hidden): ");
    const auto confirm = read_hidden("Repeat the password: ");
    if (password != confirm) {
      std::cerr << "Error: the passwords do not match. Nothing was changed.\n";
      return 2;
    }
  }
  if (const auto error = milf::validate_admin_password(password); !error.empty()) {
    std::cerr << "Error: " << error << '\n';
    return 2;
  }
  auto db = open_database(config);
  milf::create_admin(*db, username, password);
  std::cout << "Administrator \"" << username << "\" created. Double-click (or double-tap) the F in the "
            << "MILF Studios logo to sign in.\n";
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
      const int applied = milf::run_migrations(db);
      std::cout << "Database is up to date (" << applied << " migration(s) applied, schema version "
                << milf::latest_migration_version() << ").\n";
      return 0;
    }
    if (command == "create-admin") return create_admin_command(config, args);
    if (command == "delete-admin") {
      const auto username = option_value(args, "--username");
      if (username.empty()) {
        std::cerr << "Error: delete-admin needs --username NAME.\n";
        return 2;
      }
      auto db = open_database(config);
      if (!milf::delete_admin(*db, username)) {
        std::cerr << "No administrator named \"" << username << "\" exists.\n";
        return 1;
      }
      std::cout << "Administrator \"" << username << "\" deleted.\n";
      return 0;
    }
    if (command == "list-admins") {
      auto db = open_database(config);
      auto q = db->prepare("SELECT username FROM admins ORDER BY username;");
      while (q.step()) std::cout << q.text(0) << '\n';
      return 0;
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
                << "Trust proxy:     " << (config.trust_proxy ? "yes" : "no") << '\n';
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
