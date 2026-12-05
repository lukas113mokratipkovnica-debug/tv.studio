#!/usr/bin/env node
// Imports "Big Buck Bunny" (Blender Foundation, 2008, CC BY 3.0) into MILF Studios from the
// official download server, verifies it, and publishes it through the normal title importer.
//
//   node scripts/import-big-buck-bunny.mjs            (repository folder, local)
//   node /app/scripts/import-big-buck-bunny.mjs       (Render: service Shell)
//
// Options: --force (download and import again even if the current copy is verified),
//          --keep (keep the staging files), --api <path to milf-studios-api>.
//
// Safe to repeat. The film is downloaded to a staging folder next to the database (never
// inside MEDIA_ROOT, never in Git or the Docker image), checked against the size and
// SHA-256 pinned below, unpacked with its CRC checked, probed with ffprobe, and only then
// handed to `milf-studios-api import`, which writes video.mp4 under a temporary name and
// renames it into place before the catalog changes in one transaction. A failed or
// interrupted run leaves the last working copy playing. A repeat run with a verified copy
// downloads nothing: one film record, one media copy.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, readFileSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

// In the Docker image (Render Shell runs as root), run as the "milf" user like the API
// wrapper does, so every file this import creates has the same owner as the server's.
if (process.getuid?.() === 0 && existsSync('/usr/local/lib/milf-studios/milf-studios-api')) {
  const child = spawnSync('setpriv', ['--reuid=milf', '--regid=milf', '--init-groups', '--', process.execPath, ...process.argv.slice(1)], {
    stdio: 'inherit',
    env: { ...process.env, HOME: '/tmp' },
  });
  process.exit(child.status ?? 1);
}

// In a sandbox with an HTTPS proxy, Node's fetch needs to be told to use it.
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
if (proxy && !process.env.NODE_USE_ENV_PROXY) {
  const env = { ...process.env, NODE_USE_ENV_PROXY: '1', NODE_NO_WARNINGS: '1' };
  if (process.env.SSL_CERT_FILE && !env.NODE_EXTRA_CA_CERTS) env.NODE_EXTRA_CA_CERTS = process.env.SSL_CERT_FILE;
  const child = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env });
  process.exit(child.status ?? 1);
}

const FILM = {
  id: 'big-buck-bunny',
  name: 'Big Buck Bunny',
  // Official release, linked from https://peach.blender.org/download/ ("the new release").
  zipUrl: 'https://download.blender.org/demo/movies/BBB/bbb_sunflower_1080p_30fps_normal.mp4.zip',
  zipBytes: 275_524_128,
  zipSha256: 'e320fef389ec749117d0c1583945039266a40f25483881c2ff0d33207e62b362',
  entry: 'bbb_sunflower_1080p_30fps_normal.mp4',
  entryBytes: 276_134_947,
  entrySha256: 'ae51005850b0ff757fe60c3dd7a12d754d3cd2397d87d939b55235e457f97658',
  // Official press kit (https://peach.blender.org/press/): the film poster.
  presskitUrl: 'https://download.blender.org/peach/presskit.zip',
  presskitBytes: 3_151_972,
  presskitSha256: '70bef6a5eba71f84a3d41edac770a55e3549f0126613834a977b3ebb38c4d4f1',
  posterEntry: 'poster-presskit/poster_big.jpg',
  backdropAt: 124, // seconds: the three rodents in the meadow (a frame of the film)
};

const CREDITS = {
  heading: 'Film credits',
  lines: [
    'Big Buck Bunny (2008), the Peach open movie project',
    'Written and directed by Sacha Goedegebure',
    'Art director: Andreas Goralczyk · Lead artist: Enrico Valenza',
    'Animators: Nathan Vegdahl, William Reynish',
    'Technical directors: Campbell Barton, Brecht van Lommel',
    'Music by Jan Morgenstern',
    'Produced by Ton Roosendaal, Blender Foundation',
  ],
  attribution: '(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org',
  license: { name: 'Creative Commons Attribution 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
  licenseInfoUrl: 'https://peach.blender.org/about/',
  source: {
    name: 'Blender Foundation (official download)',
    page: 'https://peach.blender.org/download/',
    url: FILM.zipUrl,
    file: FILM.entry,
    bytes: FILM.entryBytes,
    sha256: FILM.entrySha256,
  },
  notes: [
    'The complete film, including its full end credits roll.',
    'Video: the official H.264 stream, unchanged. Audio: the official stereo track converted from MP3 to AAC for browsers (the 5.1 AC-3 track is not included).',
    'Poster: the official press-kit poster, with its sponsor-logo strip removed. Backdrop: a frame from the film at 2:04.',
  ],
};

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const log = (message) => process.stdout.write(`[big-buck-bunny] ${message}\n`);
function fail(message, code = 1) {
  process.stderr.write(`[big-buck-bunny] Error: ${message}\n`);
  process.exit(code);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function findApi() {
  const explicit = option('--api') || process.env.MILF_STUDIOS_API;
  if (explicit) return explicit;
  const local = join(repoRoot, 'server', 'build', 'milf-studios-api');
  if (existsSync(local)) return local;
  return 'milf-studios-api'; // On PATH in the Docker image.
}

function runApi(api, apiArgs, inherit = false) {
  const r = spawnSync(api, apiArgs, { encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe', cwd: repoRoot });
  if (r.error) fail(`could not run ${api}: ${r.error.message}`);
  return r;
}

function readConfig(api) {
  const r = runApi(api, ['config']);
  if (r.status !== 0) fail(`milf-studios-api config failed: ${(r.stderr || '').trim()}`);
  const value = (key) => (r.stdout.match(new RegExp(`^${key}:\\s+(.+)$`, 'm')) || [])[1]?.trim();
  const database = value('DATABASE_PATH');
  const media = value('MEDIA_ROOT');
  if (!database || !media) fail('could not read DATABASE_PATH and MEDIA_ROOT from milf-studios-api config.');
  return { database, media };
}

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=index,codec_type,codec_name,profile,width,height,channels,sample_rate', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe could not read ${file}`);
  const j = JSON.parse(r.stdout);
  const video = j.streams.find((s) => s.codec_type === 'video');
  const audio = j.streams.filter((s) => s.codec_type === 'audio');
  return { duration: Number(j.format.duration), size: Number(j.format.size), video, audio };
}

async function sha256File(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Downloads url to dest, resuming a partial .part file, then checks size and SHA-256. */
async function download(url, dest, bytes, sha256) {
  if (existsSync(dest) && statSync(dest).size === bytes && (await sha256File(dest)) === sha256) {
    log(`Using the verified download already in staging: ${dest}`);
    return;
  }
  const part = `${dest}.part`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const have = existsSync(part) ? statSync(part).size : 0;
    if (have > bytes) rmSync(part);
    const from = existsSync(part) ? statSync(part).size : 0;
    try {
      const res = await fetch(url, { headers: from ? { Range: `bytes=${from}-` } : {} });
      if (from && res.status === 200) rmSync(part); // Server ignored the range: start over.
      else if (!(res.status === 200 || res.status === 206)) throw new Error(`HTTP ${res.status}`);
      const start = res.status === 206 ? from : 0;
      log(`Downloading ${url} (${start ? `resuming at ${(start / 1e6).toFixed(1)} MB, ` : ''}${(bytes / 1e6).toFixed(1)} MB total)`);
      let got = start;
      let shown = 0;
      const meter = new Transform({
        transform(chunk, _e, cb) {
          got += chunk.length;
          if (got - shown > 25e6) {
            shown = got;
            log(`  ${((got / bytes) * 100).toFixed(0)}%`);
          }
          cb(null, chunk);
        },
      });
      await pipeline(res.body, meter, createWriteStream(part, { flags: start ? 'a' : 'w' }));
      break;
    } catch (error) {
      if (attempt === 4) throw new Error(`download failed after 4 attempts: ${error.message}`);
      log(`  interrupted (${error.message}); retrying`);
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  const size = statSync(part).size;
  if (size !== bytes) throw new Error(`downloaded ${size} bytes, expected ${bytes}`);
  const digest = await sha256File(part);
  if (digest !== sha256) {
    rmSync(part);
    throw new Error(`SHA-256 mismatch (got ${digest}); the download was discarded`);
  }
  renameSync(part, dest);
  log(`Verified ${dest}: ${bytes} bytes, SHA-256 ${sha256}`);
}

/** Finds one entry of a zip file through its central directory. */
function zipEntry(zipPath, name) {
  const size = statSync(zipPath).size;
  const fd = openSync(zipPath, 'r');
  try {
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize);
    readSync(fd, cd, 0, cdSize, cdOffset);
    for (let p = 0; p < cdSize; ) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt zip directory');
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compressed = cd.readUInt32LE(p + 20);
      const uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const local = cd.readUInt32LE(p + 42);
      const entryName = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (entryName === name) {
        const header = Buffer.alloc(30);
        readSync(fd, header, 0, 30, local);
        if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('corrupt zip entry');
        const dataStart = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        return { method, crc, compressed, uncompressed, dataStart };
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error(`${name} is not in ${zipPath}`);
  } finally {
    closeSync(fd);
  }
}

/** Extracts one zip entry to dest (via a .part file), checking its CRC-32 and size. */
async function extract(zipPath, name, dest) {
  const e = zipEntry(zipPath, name);
  if (e.method !== 8 && e.method !== 0) throw new Error(`unsupported zip compression ${e.method}`);
  const part = `${dest}.part`;
  let crc = 0;
  let size = 0;
  const check = new Transform({
    transform(chunk, _e, cb) {
      crc = zlib.crc32(chunk, crc);
      size += chunk.length;
      cb(null, chunk);
    },
  });
  const source = createReadStream(zipPath, { start: e.dataStart, end: e.dataStart + e.compressed - 1 });
  const stages = e.method === 8 ? [source, zlib.createInflateRaw(), check] : [source, check];
  await pipeline(...stages, createWriteStream(part));
  if (size !== e.uncompressed || (crc >>> 0) !== e.crc) {
    rmSync(part);
    throw new Error(`${name} failed its zip check (size ${size}/${e.uncompressed}, CRC ${crc >>> 0}/${e.crc})`);
  }
  renameSync(part, dest);
}

function ffmpeg(ffArgs, what) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...ffArgs], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed while ${what}: ${(r.stderr || '').trim().split('\n').pop()}`);
}

async function alreadyCurrent(config) {
  const sourceFile = join(config.media, 'library', FILM.id, 'source.json');
  const video = join(config.media, 'library', FILM.id, 'video.mp4');
  if (!existsSync(sourceFile) || !existsSync(video)) return false;
  try {
    const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
    if (source.entrySha256 !== FILM.entrySha256 || source.output?.bytes !== statSync(video).size) return false;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(config.database, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM titles t JOIN media_sources m ON m.title_id = t.id AND m.kind = 'mp4' AND m.path = ? WHERE t.id = ?")
        .get(`library/${FILM.id}/video.mp4`, FILM.id);
      return row.n === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

async function main() {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    if (spawnSync(tool, ['-version']).status !== 0) fail(`${tool} is required.`);
  }
  const api = findApi();
  const config = readConfig(api);
  log(`Database: ${config.database}`);
  log(`Media:    ${config.media}`);
  // A run that was interrupted while the importer wrote its temporary copy leaves it behind;
  // it was never served (the catalog points at video.mp4), so it is removed here.
  const staleTmp = join(config.media, 'library', FILM.id, 'video.tmp.mp4');
  if (existsSync(staleTmp)) {
    rmSync(staleTmp);
    log('Removed an unfinished copy left by an interrupted import.');
  }
  if (!flag('--force') && (await alreadyCurrent(config))) {
    rmSync(join(dirname(config.database), 'import-staging', FILM.id), { recursive: true, force: true });
    log('Already imported and verified (same official file, one catalog record, one media copy). Nothing to do.');
    log('Use --force to download and import it again.');
    return;
  }

  // Staging lives next to the database, outside MEDIA_ROOT, so nothing half-done is served.
  const staging = join(dirname(config.database), 'import-staging', FILM.id);
  mkdirSync(staging, { recursive: true });
  const free = statfsSync(staging).bavail * statfsSync(staging).bsize;
  const needed = 900e6; // zip + unpacked film + the importer's temporary copy
  if (free < needed) fail(`not enough free disk space in ${staging}: ${(free / 1e6).toFixed(0)} MB free, about ${(needed / 1e6).toFixed(0)} MB needed.`);

  const zip = join(staging, 'film.zip');
  await download(FILM.zipUrl, zip, FILM.zipBytes, FILM.zipSha256);
  const film = join(staging, 'film.mp4');
  if (!(existsSync(film) && statSync(film).size === FILM.entryBytes && (await sha256File(film)) === FILM.entrySha256)) {
    log('Unpacking the film and checking its CRC-32');
    await extract(zip, FILM.entry, film);
    const digest = await sha256File(film);
    if (digest !== FILM.entrySha256) throw new Error(`the unpacked film has SHA-256 ${digest}, expected ${FILM.entrySha256}`);
  }
  const info = probe(film);
  log(`Source: ${info.video.codec_name} ${info.video.profile ?? ''} ${info.video.width}x${info.video.height}, audio ${info.audio.map((a) => `${a.codec_name} ${a.channels}ch`).join(' + ')}, ${info.duration.toFixed(1)} s`);
  if (info.video.codec_name !== 'h264' || info.video.width !== 1920 || info.video.height !== 1080) throw new Error('unexpected video stream');
  if (!info.audio.length) throw new Error('the film has no audio track');
  if (Math.abs(info.duration - 634.6) > 2) throw new Error(`unexpected runtime ${info.duration} s`);

  // Artwork: official poster (sponsor-logo strip cropped: logos are excluded from the
  // CC licence) and a wide frame of the film for the backdrop.
  const presskit = join(staging, 'presskit.zip');
  await download(FILM.presskitUrl, presskit, FILM.presskitBytes, FILM.presskitSha256);
  const posterSource = join(staging, 'poster-official.jpg');
  await extract(presskit, FILM.posterEntry, posterSource);
  ffmpeg(['-i', posterSource, '-vf', 'crop=1500:1950:0:0', '-q:v', '2', join(staging, 'poster.jpg')], 'preparing the poster');
  ffmpeg(['-ss', String(FILM.backdropAt), '-i', film, '-frames:v', '1', '-q:v', '2', join(staging, 'backdrop.jpg')], 'capturing the backdrop');

  const title = {
    id: FILM.id,
    kind: 'movie',
    name: FILM.name,
    synopsis:
      "A giant, gentle rabbit's quiet day in the meadow is spoiled by three mischievous rodents, until he plans a revenge of his own. The Blender Foundation's open movie, made entirely with free software.",
    year: 2008,
    maturityRating: 'G',
    genres: ['Animation', 'Comedy', 'Family'],
    backdropFocus: { x: 60, y: 45 },
    poster: 'poster.jpg',
    backdrop: 'backdrop.jpg',
    video: 'film.mp4',
    hls: false, // One MP4 served with byte ranges: seeking never downloads the whole film.
    credits: CREDITS,
    artwork: {
      poster: {
        provider: 'Blender Foundation press kit',
        sourceUrl: FILM.presskitUrl,
        attribution: `${CREDITS.attribution}. Licensed CC BY 3.0. Cropped (sponsor logos removed).`,
        reuseStatus: 'licensed',
      },
      backdrop: {
        provider: 'Frame from the film',
        sourceUrl: FILM.zipUrl,
        attribution: `${CREDITS.attribution}. Licensed CC BY 3.0. Frame at 2:04.`,
        reuseStatus: 'licensed',
      },
    },
  };
  writeFileSync(join(staging, 'title.json'), `${JSON.stringify(title, null, 2)}\n`);

  log('Importing into the catalog (the video stream is copied; the stereo audio becomes AAC)');
  const imported = runApi(api, ['import', staging, '--preserve-owner-edits', ...(flag('--force') ? ['--force-media'] : [])], true);
  if (imported.status !== 0) throw new Error('milf-studios-api import failed; the previous copy (if any) is unchanged');

  const libraryDir = join(config.media, 'library', FILM.id);
  const out = join(libraryDir, 'video.mp4');
  const final = probe(out);
  const audio = final.audio[0];
  if (final.video.codec_name !== 'h264' || audio?.codec_name !== 'aac') throw new Error('the imported file is not H.264 + AAC');
  const output = { bytes: statSync(out).size, sha256: await sha256File(out), duration: final.duration, video: `${final.video.codec_name} ${final.video.width}x${final.video.height}`, audio: `${audio.codec_name} ${audio.channels}ch ${audio.sample_rate} Hz` };
  const record = { title: FILM.id, importedAt: new Date().toISOString(), sourceUrl: FILM.zipUrl, zipSha256: FILM.zipSha256, entry: FILM.entry, entrySha256: FILM.entrySha256, license: CREDITS.license, attribution: CREDITS.attribution, output };
  writeFileSync(join(libraryDir, 'source.json.part'), `${JSON.stringify(record, null, 2)}\n`);
  renameSync(join(libraryDir, 'source.json.part'), join(libraryDir, 'source.json'));
  log(`Ready: ${out} (${(output.bytes / 1e6).toFixed(1)} MB, ${output.video}, ${output.audio}, ${output.duration.toFixed(1)} s)`);
  log(`Title page: /title/${FILM.id}`);
  if (!flag('--keep')) {
    rmSync(staging, { recursive: true, force: true });
    log('Staging files removed.');
  }
}

main().catch((error) => fail(error.message));
