#pragma once

#include <httplib.h>

#include "analytics.hpp"
#include "auth.hpp"
#include "config.hpp"

namespace milf {

struct AppContext {
  explicit AppContext(Config c) : config(std::move(c)), auth(config) {}
  Config config;
  AuthService auth;
  AnalyticsService analytics;
};

// Registers every API route and the /media static mount on `server`.
void configure_server(httplib::Server& server, AppContext& app);

// Runs migrations, binds BIND_ADDRESS:API_PORT and serves until SIGINT/SIGTERM.
int run_server(const Config& config);

}  // namespace milf
