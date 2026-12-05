cmake_minimum_required(VERSION 3.20)
project(milf_studios_api VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_C_STANDARD 99)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(THIRD_PARTY_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../third_party)

find_package(Threads REQUIRED)
find_package(SQLite3 3.35 REQUIRED)
# HTTPS for the catalog check feed client (cpp-httplib needs OpenSSL 3).
find_package(OpenSSL 3.0 REQUIRED)

# Argon2 reference implementation (pinned: P-H-C/phc-winner-argon2 tag 20190702).
add_library(argon2 STATIC
  ${THIRD_PARTY_DIR}/argon2/src/argon2.c
  ${THIRD_PARTY_DIR}/argon2/src/core.c
  ${THIRD_PARTY_DIR}/argon2/src/encoding.c
  ${THIRD_PARTY_DIR}/argon2/src/ref.c
  ${THIRD_PARTY_DIR}/argon2/src/thread.c
  ${THIRD_PARTY_DIR}/argon2/src/blake2/blake2b.c)
target_include_directories(argon2
  PUBLIC ${THIRD_PARTY_DIR}/argon2/include
  PRIVATE ${THIRD_PARTY_DIR}/argon2/src)
target_link_libraries(argon2 PUBLIC Threads::Threads)
set_target_properties(argon2 PROPERTIES POSITION_INDEPENDENT_CODE ON)

# Application core shared by the server binary and the unit tests.
add_library(milf_core STATIC
  src/config.cpp
  src/database.cpp
  src/migrations.cpp
  src/security.cpp
  src/auth.cpp
  src/audit.cpp
  src/operations.cpp
  src/owner_catalog.cpp
  src/publication.cpp
  src/discovery.cpp
  src/artwork.cpp
  src/web_security.cpp
  src/analytics.cpp
  src/catalog.cpp
  src/importer.cpp
  src/process.cpp
  src/http_server.cpp
  src/logger.cpp)
target_include_directories(milf_core
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${THIRD_PARTY_DIR}/cpp-httplib
    ${THIRD_PARTY_DIR}/nlohmann
  PRIVATE
    ${THIRD_PARTY_DIR}/argon2/src/blake2)
target_compile_definitions(milf_core PUBLIC
  CPPHTTPLIB_THREAD_POOL_COUNT=32
  CPPHTTPLIB_THREAD_POOL_MAX_COUNT=256
  CPPHTTPLIB_OPENSSL_SUPPORT)
target_link_libraries(milf_core PUBLIC argon2 SQLite::SQLite3 OpenSSL::SSL OpenSSL::Crypto Threads::Threads)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(milf_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(milf-studios-api src/main.cpp)
target_link_libraries(milf-studios-api PRIVATE milf_core)

enable_testing()
add_executable(milf-studios-tests tests/test_main.cpp)
target_link_libraries(milf-studios-tests PRIVATE milf_core)
add_test(NAME unit COMMAND milf-studios-tests)
