#pragma once

#include <sqlite3.h>

#include <cstdint>
#include <filesystem>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>

namespace milf {

class DatabaseError : public std::runtime_error {
 public:
  using std::runtime_error::runtime_error;
};

// A prepared statement. Every value reaches SQLite through bind(); SQL text is never
// assembled from user input.
class Statement {
 public:
  Statement(sqlite3* db, std::string_view sql);
  ~Statement();
  Statement(const Statement&) = delete;
  Statement& operator=(const Statement&) = delete;
  Statement(Statement&& other) noexcept;
  Statement& operator=(Statement&&) = delete;

  Statement& bind(int index, std::int64_t value);
  Statement& bind(int index, int value) { return bind(index, static_cast<std::int64_t>(value)); }
  Statement& bind(int index, double value);
  Statement& bind(int index, std::string_view value);
  Statement& bind(int index, const std::string& value) { return bind(index, std::string_view(value)); }
  Statement& bind(int index, const char* value) { return bind(index, std::string_view(value)); }
  Statement& bind(int index, const std::optional<std::string>& value);
  Statement& bind(int index, const std::optional<std::int64_t>& value);
  Statement& bind_null(int index);

  // Returns true while a row is available.
  bool step();
  // Executes to completion, ignoring rows.
  void run();
  void reset();

  std::int64_t int64(int column) const;
  double real(int column) const;
  std::string text(int column) const;
  std::optional<std::string> optional_text(int column) const;
  bool is_null(int column) const;

 private:
  sqlite3* db_;
  sqlite3_stmt* stmt_;
};

class Database {
 public:
  explicit Database(const std::filesystem::path& path);
  ~Database();
  Database(const Database&) = delete;
  Database& operator=(const Database&) = delete;

  void exec(std::string_view sql);
  Statement prepare(std::string_view sql);
  std::int64_t changes() const;
  std::int64_t last_insert_rowid() const;
  sqlite3* handle() const { return db_; }

 private:
  sqlite3* db_ = nullptr;
};

// BEGIN IMMEDIATE ... COMMIT, rolled back automatically unless commit() was called.
//
// Write transactions in this process are serialized with a mutex before BEGIN IMMEDIATE.
// SQLite allows one writer at a time anyway; queueing on the mutex wakes the next writer
// as soon as the previous one commits, whereas SQLite's busy handler makes waiting
// writers sleep in fixed steps (which, under load, wasted time and capped throughput).
class Transaction {
 public:
  explicit Transaction(Database& db);
  ~Transaction();
  Transaction(const Transaction&) = delete;
  Transaction& operator=(const Transaction&) = delete;
  void commit();

 private:
  std::unique_lock<std::mutex> lock_;
  Database& db_;
  bool done_ = false;
};

// One connection per worker thread (SQLite connections must not be shared across
// threads without serialization). WAL mode lets readers run concurrently.
Database& thread_database(const std::filesystem::path& path);

// Copies the write-ahead log back into the database file and truncates it. Under a
// steady stream of overlapping readers SQLite's automatic PASSIVE checkpoint can
// never reset the log, so it grows without bound and every read gets slower. The API
// server calls this periodically from a maintenance thread. Returns true when the log
// was fully checkpointed and truncated.
bool checkpoint_wal(Database& db);

}  // namespace milf
