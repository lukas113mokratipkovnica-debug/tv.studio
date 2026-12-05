#pragma once

#include <httplib.h>

#include "analytics.hpp"
#include "artwork.hpp"
#include "auth.hpp"
#include "config.hpp"
#include "discovery.hpp"
#include "owner_catalog.hpp"
#include "security.hpp"

namespace milf {

struct AppContext {
  explicit AppContext(Config c)
      : config(std::move(c)), access(config), owner(config), discovery(config), artwork(config), started_at(now_ms()) {}
  Config config;
  AccessService access;
  AnalyticsService analytics;
  OwnerCatalog owner;
  DiscoveryService discovery;
  ArtworkService artwork;
  std::int64_t started_at;
};

// Registers every API route, the /media static mount, and (when WEB_ROOT is set) the
// built web app with its security headers.
void configure_server(httplib::Server& server, AppContext& app);

// Runs migrations, binds BIND_ADDRESS:API_PORT and serves until SIGINT/SIGTERM.
int run_server(const Config& config);

}  // namespace milf
