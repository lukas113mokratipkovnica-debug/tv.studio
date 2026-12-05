#include "analytics.hpp"

#include "operations.hpp"

#include <algorithm>
#include <cmath>
#include <map>
#include <vector>

namespace milf {
namespace {
constexpr std::int64_t kHourMs = 3600LL * 1000;
constexpr std::int64_t kDayMs = 24 * kHourMs;

std::int64_t floor_to(std::int64_t t, std::int64_t unit) { return t - (((t % unit) + unit) % unit); }

double round2(double v) { return std::round(v * 100.0) / 100.0; }

bool title_exists(Database& db, const std::string& title_id, const std::optional<std::string>& episode_id) {
  if (episode_id) {
    auto q = db.prepare("SELECT 1 FROM episodes WHERE id = ?1 AND title_id = ?2;");
    q.bind(1, *episode_id).bind(2, title_id);
    return q.step();
  }
  auto q = db.prepare("SELECT 1 FROM titles WHERE id = ?1;");
  q.bind(1, title_id);
  return q.step();
}
}  // namespace

std::optional<PlaybackEventType> parse_event_type(const std::string& value) {
  if (value == "start") return PlaybackEventType::start;
  if (value == "heartbeat") return PlaybackEventType::heartbeat;
  if (value == "pause") return PlaybackEventType::pause;
  if (value == "end") return PlaybackEventType::end;
  if (value == "error") return PlaybackEventType::error;
  return std::nullopt;
}

bool is_valid_range(const std::string& range) { return range == "24h" || range == "7d" || range == "30d"; }

void AnalyticsService::credit(Database& db, const std::string& session_id, const std::string& title_id,
                              std::int64_t from, std::int64_t to) {
  // Split the interval at hour boundaries so hourly and daily charts stay exact.
  std::int64_t cursor = from;
  while (cursor < to) {
    const std::int64_t hour = floor_to(cursor, kHourMs);
    const std::int64_t slice_end = std::min(to, hour + kHourMs);
    db.prepare(
          "INSERT INTO watch_time (session_id, title_id, hour_start, watched_ms) VALUES (?1, ?2, ?3, ?4)"
          " ON CONFLICT(session_id, hour_start) DO UPDATE SET watched_ms = watched_ms + excluded.watched_ms;")
        .bind(1, session_id)
        .bind(2, title_id)
        .bind(3, hour)
        .bind(4, slice_end - cursor)
        .run();
    db.prepare(
          "INSERT INTO title_hourly (hour_start, title_id, watched_ms) VALUES (?1, ?2, ?3)"
          " ON CONFLICT(hour_start, title_id) DO UPDATE SET watched_ms = watched_ms + excluded.watched_ms;")
        .bind(1, hour)
        .bind(2, title_id)
        .bind(3, slice_end - cursor)
        .run();
    cursor = slice_end;
  }
  db.prepare("UPDATE playback_sessions SET watched_ms = watched_ms + ?1 WHERE id = ?2;")
      .bind(1, to - from)
      .bind(2, session_id)
      .run();
}

EventOutcome AnalyticsService::record(Database& db, const PlaybackEvent& event, std::int64_t now) {
  Transaction tx(db);

  bool exists = false;
  bool active = false;
  std::int64_t last_event_at = 0;
  std::string session_title;
  {
    auto q = db.prepare("SELECT title_id, active, last_event_at FROM playback_sessions WHERE id = ?1;");
    q.bind(1, event.playback_id);
    if (q.step()) {
      exists = true;
      session_title = q.text(0);
      active = q.int64(1) != 0;
      last_event_at = q.int64(2);
    }
  }

  // Credits the time since the previous event if the session was active and the gap
  // fits the activity window; then moves the event clock forward.
  auto settle = [&](bool stay_active) {
    if (active && now > last_event_at && now - last_event_at <= kActiveWindowMs) {
      credit(db, event.playback_id, session_title, last_event_at, now);
    }
    db.prepare("UPDATE playback_sessions SET last_event_at = MAX(last_event_at, ?1), active = ?2 WHERE id = ?3;")
        .bind(1, now)
        .bind(2, stay_active ? 1 : 0)
        .bind(3, event.playback_id)
        .run();
  };

  EventOutcome outcome = EventOutcome::recorded;
  switch (event.type) {
    case PlaybackEventType::start:
      if (!exists) {
        if (!title_exists(db, event.title_id, event.episode_id)) return EventOutcome::unknown_title;
        db.prepare(
              "INSERT INTO playback_sessions (id, viewer_id, title_id, episode_id, started_at, last_event_at, active)"
              " VALUES (?1, ?2, ?3, ?4, ?5, ?5, 1);")
            .bind(1, event.playback_id)
            .bind(2, event.viewer_id)
            .bind(3, event.title_id)
            .bind(4, event.episode_id)
            .bind(5, now)
            .run();
        db.prepare(
              "INSERT INTO title_hourly (hour_start, title_id, starts) VALUES (?1, ?2, 1)"
              " ON CONFLICT(hour_start, title_id) DO UPDATE SET starts = starts + 1;")
            .bind(1, floor_to(now, kHourMs))
            .bind(2, event.title_id)
            .run();
      } else {
        settle(true);  // A repeated start never counts as a second playback start.
        outcome = EventOutcome::duplicate;
      }
      break;
    case PlaybackEventType::heartbeat:
      if (!exists) return EventOutcome::ignored;
      settle(true);
      break;
    case PlaybackEventType::pause:
      if (!exists) return EventOutcome::ignored;
      if (!active) outcome = EventOutcome::duplicate;
      settle(false);
      break;
    case PlaybackEventType::end:
      if (!exists) return EventOutcome::ignored;
      if (!active) outcome = EventOutcome::duplicate;
      settle(false);
      db.prepare("UPDATE playback_sessions SET ended_at = COALESCE(ended_at, ?1) WHERE id = ?2;")
          .bind(1, now)
          .bind(2, event.playback_id)
          .run();
      break;
    case PlaybackEventType::error: {
      if (!title_exists(db, event.title_id, event.episode_id)) return EventOutcome::unknown_title;
      if (exists) settle(false);
      db.prepare(
            "INSERT OR IGNORE INTO playback_errors (session_id, title_id, episode_id, code, message, occurred_at)"
            " VALUES (?1, ?2, ?3, ?4, ?5, ?6);")
          .bind(1, event.playback_id)
          .bind(2, event.title_id)
          .bind(3, event.episode_id)
          .bind(4, event.error_code.empty() ? std::string("unknown") : event.error_code)
          .bind(5, event.error_message)
          .bind(6, now)
          .run();
      if (db.changes() == 0) {
        outcome = EventOutcome::duplicate;
      } else {
        record_incident(db, event.title_id, event.episode_id,
                        event.error_code.empty() ? std::string("unknown") : event.error_code, event.error_message,
                        now);
      }
      break;
    }
  }
  tx.commit();
  return outcome;
}

std::int64_t AnalyticsService::watching_now(Database& db, std::int64_t now) {
  auto q = db.prepare("SELECT COUNT(*) FROM playback_sessions WHERE active = 1 AND last_event_at > ?1;");
  q.bind(1, now - kActiveWindowMs);
  q.step();
  return q.int64(0);
}

nlohmann::json AnalyticsService::stats(Database& db, const std::string& range, std::int64_t now) {
  const bool hourly = range == "24h";
  const std::int64_t unit = hourly ? kHourMs : kDayMs;
  const int buckets = range == "24h" ? 24 : range == "7d" ? 7 : 30;
  const std::int64_t last_bucket = floor_to(now, unit);
  const std::int64_t from = last_bucket - static_cast<std::int64_t>(buckets - 1) * unit;

  std::int64_t starts = 0;
  std::int64_t errors = 0;
  {
    // `from` is aligned to a UTC hour, so the hourly rollup counts exactly the starts
    // with started_at >= from.
    auto q = db.prepare("SELECT COALESCE(SUM(starts), 0) FROM title_hourly WHERE hour_start >= ?1;");
    q.bind(1, from);
    q.step();
    starts = q.int64(0);
  }
  {
    auto q = db.prepare("SELECT COUNT(*) FROM playback_errors WHERE occurred_at >= ?1;");
    q.bind(1, from);
    q.step();
    errors = q.int64(0);
  }

  std::map<std::int64_t, std::int64_t> bucket_ms;
  for (int i = 0; i < buckets; ++i) bucket_ms[from + i * unit] = 0;
  std::int64_t total_ms = 0;
  {
    auto q = db.prepare("SELECT hour_start, SUM(watched_ms) FROM title_hourly WHERE hour_start >= ?1 GROUP BY hour_start;");
    q.bind(1, from);
    while (q.step()) {
      const std::int64_t bucket = floor_to(q.int64(0), unit);
      if (bucket_ms.count(bucket)) {
        bucket_ms[bucket] += q.int64(1);
        total_ms += q.int64(1);
      }
    }
  }

  nlohmann::json series = nlohmann::json::array();
  for (const auto& [start, ms] : bucket_ms) {
    series.push_back({{"start", start}, {"hours", round2(ms / 3600000.0)}, {"seconds", ms / 1000}});
  }

  nlohmann::json top = nlohmann::json::array();
  {
    auto q = db.prepare(
        "SELECT h.title_id, COALESCE(t.name, h.title_id), COALESCE(t.kind, ''), SUM(h.watched_ms), SUM(h.starts)"
        " FROM title_hourly h LEFT JOIN titles t ON t.id = h.title_id"
        " WHERE h.hour_start >= ?1"
        " GROUP BY h.title_id ORDER BY SUM(h.watched_ms) DESC, SUM(h.starts) DESC, 2 ASC LIMIT 10;");
    q.bind(1, from);
    while (q.step()) {
      top.push_back({{"titleId", q.text(0)},
                     {"name", q.text(1)},
                     {"kind", q.text(2)},
                     {"hoursWatched", round2(q.int64(3) / 3600000.0)},
                     {"secondsWatched", q.int64(3) / 1000},
                     {"playbackStarts", q.int64(4)}});
    }
  }

  return {{"range", range},
          {"bucket", hourly ? "hour" : "day"},
          {"from", from},
          {"to", now},
          {"watchingNow", watching_now(db, now)},
          {"playbackStarts", starts},
          {"hoursWatched", round2(total_ms / 3600000.0)},
          {"secondsWatched", total_ms / 1000},
          {"playbackErrors", errors},
          {"series", series},
          {"topTitles", top}};
}

}  // namespace milf
