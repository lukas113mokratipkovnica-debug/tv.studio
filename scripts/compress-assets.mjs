#!/usr/bin/env node
// Writes a gzip copy next to each built JavaScript, CSS, SVG and JSON asset in dist/assets.
// The API serves the .gz file to browsers that accept gzip (single-service hosting);
// nginx can use the same files with `gzip_static on`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, constants } from 'node:zlib';

import { repoRoot } from './lib-env.mjs';

const assets = join(repoRoot, 'dist', 'assets');
let count = 0;
let before = 0;
let after = 0;
for (const name of readdirSync(assets)) {
  if (!/\.(js|css|svg|json)$/.test(name)) continue;
  const path = join(assets, name);
  if (!statSync(path).isFile()) continue;
  const source = readFileSync(path);
  const compressed = gzipSync(source, { level: constants.Z_BEST_COMPRESSION });
  writeFileSync(`${path}.gz`, compressed);
  count += 1;
  before += source.length;
  after += compressed.length;
}
console.log(`Compressed ${count} assets: ${(before / 1024).toFixed(1)} kB -> ${(after / 1024).toFixed(1)} kB gzip.`);
