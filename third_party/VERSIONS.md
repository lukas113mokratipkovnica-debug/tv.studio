# Vendored C++ dependencies

These sources are committed so the API builds offline and reproducibly. Each is pinned
to an exact upstream release; the SHA-256 checksums below match the files in this folder.
Verify with: `sha256sum -c third_party/SHA256SUMS` (run from the repository root).

| Library | Version | Upstream | License |
|---|---|---|---|
| cpp-httplib (HTTP server) | v0.68.0 | https://github.com/yhirose/cpp-httplib | MIT |
| nlohmann/json | v3.12.0 | https://github.com/nlohmann/json | MIT |
| Argon2 reference implementation | 20190702 | https://github.com/P-H-C/phc-winner-argon2 | CC0 / Apache-2.0 |

SQLite is not vendored: the build links the system library (Ubuntu package
`libsqlite3-dev`, version 3.45.1 on Ubuntu 24.04; CMake requires 3.35 or newer).

To upgrade a library, replace its files with the new release, update this table and
`SHA256SUMS`, rebuild, and run `npm test`.
