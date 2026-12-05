#include "logger.hpp"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <mutex>
#include <string>

#include "web_security.hpp"

namespace milf::log {
namespace {
std::atomic<int> g_level{static_cast<int>(Level::info)};
std::mutex g_mutex;

const char* label(Level level) {
  switch (level) {
    case Level::debug: return "DEBUG";
    case Level::info: return "INFO";
    case Level::warn: return "WARN";
    case Level::error: return "ERROR";
  }
  return "INFO";
}
}  // namespace

void set_level(std::string_view name) {
  Level level = Level::info;
  if (name == "debug") level = Level::debug;
  else if (name == "warn" || name == "warning") level = Level::warn;
  else if (name == "error") level = Level::error;
  g_level.store(static_cast<int>(level));
}

bool enabled(Level level) { return static_cast<int>(level) >= g_level.load(); }

void write(Level level, std::string_view message) {
  if (!enabled(level)) return;
  const auto now = std::chrono::system_clock::now();
  const auto t = std::chrono::system_clock::to_time_t(now);
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000;
  std::tm tm{};
  gmtime_r(&t, &tm);
  char stamp[32];
  std::strftime(stamp, sizeof stamp, "%Y-%m-%dT%H:%M:%S", &tm);
  // Every line is redacted: no cookies, tokens, or passwords reach the log, and control
  // characters cannot forge extra lines.
  const std::string safe = redact_for_log(message);
  std::lock_guard lock(g_mutex);
  std::fprintf(stderr, "%s.%03dZ %-5s %.*s\n", stamp, static_cast<int>(ms), label(level),
               static_cast<int>(safe.size()), safe.data());
  std::fflush(stderr);
}

}  // namespace milf::log
