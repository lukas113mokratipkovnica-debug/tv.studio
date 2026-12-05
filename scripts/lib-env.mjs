// Shared helpers for the Node scripts: repository root and .env loading.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Parses KEY=VALUE lines the same way the C++ server does. */
export function parseEnvFile(file) {
  const values = {};
  if (!existsSync(file)) return values;
  for (let line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (key) values[key] = value;
  }
  return values;
}

/** .env values with real environment variables taking precedence. */
export function loadEnv() {
  return { ...parseEnvFile(join(repoRoot, '.env')), ...process.env };
}
