#!/usr/bin/env node
// Load test for MILF Studios against an isolated local instance (temporary SQLite
// database, the local demo media, its own port). Two scenarios are measured separately:
//   A. catalog, search, and analytics API requests (closed loop, no think time),
//   B. HLS playlist and segment delivery paced like real playback.
// Each scenario warms up, then runs 10, 25, 50 and 100 concurrent virtual users for
// LEVEL_SECONDS (default 60) each. Load stops increasing when the error rate stays above
// 5% for 15 consecutive seconds.
//
// Usage (from the repository root):
//   npm run load-test                     # both scenarios
//   npm run load-test -- --scenario=A     # one scenario
//   LEVEL_SECONDS=10 npm run load-test    # shorter smoke run
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';

import { loadEnv, repoRoot } from './lib-env.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const scenarios = args.scenario ? [args.scenario.toUpperCase()] : ['A', 'B'];
const LEVELS = (args.levels ?? '10,25,50,100').split(',').map(Number);
const LEVEL_SECONDS = Number(process.env.LEVEL_SECONDS || 60);
const WARMUP_SECONDS = Number(process.env.WARMUP_SECONDS || 10);
const PORT = Number(process.env.LOAD_API_PORT || 18090);
const BASE = `http://127.0.0.1:${PORT}`;
const runDir = join(repoRoot, 'var', 'test', `load-${Date.now()}`);
const api = join(repoRoot, 'server', 'build', 'milf-studios-api');
const demoBuild = join(repoRoot, 'var', 'demo-build');
const CLK_TCK = 100;

const env = {
  ...loadEnv(),
  DATABASE_PATH: join(runDir, 'load.sqlite3'),
  API_PORT: String(PORT),
  BIND_ADDRESS: '127.0.0.1',
  LOG_LEVEL: 'warn',
  APP_ENV: 'development',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

function readProc(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const cpuTicks = Number(fields[11]) + Number(fields[12]);
    const rssKb = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0);
    const threads = Number(/Threads:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0);
    return { cpuTicks, rssKb, threads };
  } catch {
    return null;
  }
}

/** Runs `vus` workers for `seconds`, sampling the server process once per second. */
async function runLevel(vus, seconds, worker, serverPid) {
  const samples = [];
  const perSecond = new Map();
  const record = (ok, ms, extra) => {
    const second = Math.floor((performance.now() - started) / 1000);
    const bucket = perSecond.get(second) ?? { ok: 0, err: 0 };
    ok ? bucket.ok++ : bucket.err++;
    perSecond.set(second, bucket);
    samples.push({ ok, ms, ...extra });
  };
  const started = performance.now();
  const deadline = started + seconds * 1000;
  const cpuStart = readProc(serverPid);
  const clientCpuStart = process.cpuUsage();
  let peakRss = 0;
  let peakThreads = 0;
  const sampler = setInterval(() => {
    const p = readProc(serverPid);
    if (p) {
      peakRss = Math.max(peakRss, p.rssKb);
      peakThreads = Math.max(peakThreads, p.threads);
    }
  }, 1000);
  await Promise.all(Array.from({ length: vus }, (_, i) => worker(i, deadline, record)));
  clearInterval(sampler);
  const elapsed = (performance.now() - started) / 1000;
  const cpuEnd = readProc(serverPid);
  const clientCpu = process.cpuUsage(clientCpuStart);

  // Longest run of consecutive seconds with more than 5% errors.
  let run = 0;
  let worstRun = 0;
  for (let s = 0; s < Math.ceil(elapsed); s++) {
    const b = perSecond.get(s) ?? { ok: 0, err: 0 };
    const total = b.ok + b.err;
    run = total > 0 && b.err / total > 0.05 ? run + 1 : 0;
    worstRun = Math.max(worstRun, run);
  }
  return {
    vus,
    seconds: Number(elapsed.toFixed(1)),
    samples,
    sustainedErrorSeconds: worstRun,
    serverCpuPercent: cpuStart && cpuEnd ? ((cpuEnd.cpuTicks - cpuStart.cpuTicks) / CLK_TCK / elapsed) * 100 : null,
    serverPeakRssMb: peakRss / 1024,
    serverPeakThreads: peakThreads,
    loadGeneratorCpuPercent: ((clientCpu.user + clientCpu.system) / 1e6 / elapsed) * 100,
    loadAverage1m: loadavg()[0],
  };
}

function summarize(level, extra = {}) {
  const latencies = level.samples.map((s) => s.ms).sort((a, b) => a - b);
  const errors = level.samples.filter((s) => !s.ok).length;
  return {
    vus: level.vus,
    seconds: level.seconds,
    requests: level.samples.length,
    rps: Number((level.samples.length / level.seconds).toFixed(1)),
    p50: Number(percentile(latencies, 50).toFixed(1)),
    p95: Number(percentile(latencies, 95).toFixed(1)),
    p99: Number(percentile(latencies, 99).toFixed(1)),
    max: Number((latencies.at(-1) ?? 0).toFixed(1)),
    errors,
    errorRate: Number(((errors / Math.max(1, level.samples.length)) * 100).toFixed(2)),
    sustainedErrorSeconds: level.sustainedErrorSeconds,
    serverCpuPercent: level.serverCpuPercent === null ? null : Number(level.serverCpuPercent.toFixed(0)),
    serverPeakRssMb: Number(level.serverPeakRssMb.toFixed(1)),
    serverPeakThreads: level.serverPeakThreads,
    loadGeneratorCpuPercent: Number(level.loadGeneratorCpuPercent.toFixed(0)),
    loadAverage1m: Number(level.loadAverage1m.toFixed(2)),
    ...extra,
  };
}

async function timed(url, init) {
  const t0 = performance.now();
  try {
    const response = await fetch(url, init);
    const body = await response.arrayBuffer();
    return { ok: response.ok, status: response.status, ms: performance.now() - t0, bytes: body.byteLength };
  } catch (error) {
    return { ok: false, status: 0, ms: performance.now() - t0, bytes: 0, error: String(error) };
  }
}

// ---------- Scenario A: catalog, search, analytics ----------
function scenarioA(cookie, titleIds) {
  const searches = ['glass', 'signal', 'mystery', 'relay tower', 'drama', 'night', 'orchard', 'quiet', 'zzz'];
  return async (vu, deadline, record) => {
    const viewerId = `load-viewer-${vu}-${randomBytes(4).toString('hex')}`;
    let playbackId = null;
    while (performance.now() < deadline) {
      const r = Math.random();
      let result;
      if (r < 0.25) result = await timed(`${BASE}/api/catalog/home`);
      else if (r < 0.5) result = await timed(`${BASE}/api/catalog/titles?q=${encodeURIComponent(pick(searches))}`);
      else if (r < 0.65) result = await timed(`${BASE}/api/catalog/titles/${pick(titleIds)}`);
      else if (r < 0.7) result = await timed(`${BASE}/api/catalog/titles?type=series&genre=Mystery&sort=year`);
      else if (r < 0.9) {
        const type = playbackId && Math.random() < 0.8 ? 'heartbeat' : 'start';
        if (type === 'start') playbackId = randomUUID();
        result = await timed(`${BASE}/api/playback/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type, playbackId, viewerId, titleId: 'the-glass-harbor' }),
        });
      } else {
        result = await timed(`${BASE}/api/admin/stats?range=${pick(['24h', '7d', '30d'])}`, { headers: { Cookie: cookie } });
      }
      record(result.ok, result.ms);
    }
  };
}

// ---------- Scenario B: HLS paced like playback ----------
async function loadPlaylists() {
  const response = await fetch(`${BASE}/api/catalog/titles?limit=100`);
  const { items } = await response.json();
  const playlists = [];
  for (const title of items) {
    const detail = await (await fetch(`${BASE}/api/catalog/titles/${title.id}`)).json();
    const episodes = detail.seasons ? detail.seasons.flatMap((s) => s.episodes.map((e) => e.id)) : [undefined];
    for (const episode of episodes) {
      const info = await (await fetch(`${BASE}/api/playback/${title.id}${episode ? `?episode=${episode}` : ''}`)).json();
      const hls = info.sources.find((s) => s.type === 'hls');
      if (hls) playlists.push(hls.url);
    }
  }
  return playlists;
}

function parsePlaylist(text, playlistUrl) {
  const baseUrl = playlistUrl.slice(0, playlistUrl.lastIndexOf('/') + 1);
  const segments = [];
  let duration = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('#EXTINF:')) duration = Number.parseFloat(line.slice(8));
    else if (line && !line.startsWith('#')) segments.push({ url: `${BASE}${baseUrl}${line.trim()}`, duration });
  }
  return segments;
}

function scenarioB(playlists) {
  const BUFFER_SEGMENTS = 3; // Players fetch a few segments ahead before playing.
  return async (_vu, deadline, record) => {
    await sleep(Math.random() * 4000); // Viewers do not all press play at the same instant.
    while (performance.now() < deadline) {
      const url = pick(playlists);
      const manifest = await timed(`${BASE}${url}`);
      record(manifest.ok, manifest.ms, { kind: 'manifest', bytes: manifest.bytes });
      if (!manifest.ok) {
        await sleep(1000);
        continue;
      }
      const segments = parsePlaylist(await (await fetch(`${BASE}${url}`)).text(), url);
      const playStart = performance.now();
      let bufferedUntil = 0; // Seconds of media downloaded.
      for (const segment of segments) {
        if (performance.now() >= deadline) return;
        // Stay BUFFER_SEGMENTS ahead of the playhead, like a real player.
        const playhead = (performance.now() - playStart) / 1000;
        const ahead = bufferedUntil - playhead;
        const target = segment.duration * BUFFER_SEGMENTS;
        if (ahead > target) await sleep((ahead - target) * 1000);
        const result = await timed(segment.url);
        record(result.ok, result.ms, {
          kind: 'segment',
          bytes: result.bytes,
          slow: result.ms > segment.duration * 1000,
        });
        bufferedUntil += segment.duration;
      }
    }
  };
}

function printTable(title, rows) {
  console.log(`\n${title}`);
  console.table(
    rows.map((r) => ({
      VUs: r.vus,
      'req/s': r.rps,
      'p50 ms': r.p50,
      'p95 ms': r.p95,
      'p99 ms': r.p99,
      'errors %': r.errorRate,
      ...(r.segments !== undefined ? { segments: r.segments, 'slow seg %': r.slowSegmentPercent, 'MB/s': r.throughputMBps } : {}),
      'API CPU %': r.serverCpuPercent,
      'API RSS MB': r.serverPeakRssMb,
    })),
  );
}

const children = [];
function cleanup() {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  if (!process.env.KEEP_TEST_DATA) rmSync(runDir, { recursive: true, force: true });
}
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});

try {
  if (!existsSync(api) || !existsSync(demoBuild)) throw new Error('Run ./scripts/bootstrap.sh first.');
  mkdirSync(runDir, { recursive: true });
  const runSync = (a, input) => {
    const r = spawnSync(api, a, { cwd: repoRoot, env, input, stdio: [input ? 'pipe' : 'ignore', 'ignore', 'inherit'] });
    if (r.status !== 0) throw new Error(`milf-studios-api ${a.join(' ')} failed`);
  };
  runSync(['migrate']);
  for (const id of readdirSync(demoBuild)) runSync(['import', join(demoBuild, id)]);
  const password = randomBytes(18).toString('base64url');
  runSync(['create-admin', '--username', 'load-admin', '--password-stdin'], `${password}\n`);

  const server = spawn(api, ['serve'], { cwd: repoRoot, env, stdio: 'inherit' });
  children.push(server);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      await sleep(100);
    }
  }
  const signIn = await fetch(`${BASE}/api/admin/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'load-admin', password }),
  });
  const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
  if (!signIn.ok || !cookie) throw new Error('Load-test administrator could not sign in.');
  const titleIds = (await (await fetch(`${BASE}/api/catalog/titles?limit=100`)).json()).items.map((t) => t.id);

  const report = {
    startedAt: new Date().toISOString(),
    environment: {
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model,
      memoryGb: Number((totalmem() / 1024 ** 3).toFixed(1)),
      node: process.versions.node,
      levelSeconds: LEVEL_SECONDS,
      warmupSeconds: WARMUP_SECONDS,
      target: BASE,
    },
    scenarios: {},
  };

  for (const scenario of scenarios) {
    const worker = scenario === 'A' ? scenarioA(cookie, titleIds) : scenarioB(await loadPlaylists());
    console.log(`\nScenario ${scenario}: warming up for ${WARMUP_SECONDS} s with 5 virtual users…`);
    await runLevel(5, WARMUP_SECONDS, worker, server.pid);
    const rows = [];
    for (const vus of LEVELS) {
      console.log(`Scenario ${scenario}: ${vus} virtual users for ${LEVEL_SECONDS} s…`);
      const level = await runLevel(vus, LEVEL_SECONDS, worker, server.pid);
      let extra = {};
      if (scenario === 'B') {
        const segments = level.samples.filter((s) => s.kind === 'segment');
        const bytes = level.samples.reduce((sum, s) => sum + (s.bytes ?? 0), 0);
        const segLatency = segments.map((s) => s.ms).sort((a, b) => a - b);
        extra = {
          segments: segments.length,
          manifests: level.samples.length - segments.length,
          slowSegmentPercent: Number(((segments.filter((s) => s.slow).length / Math.max(1, segments.length)) * 100).toFixed(2)),
          segmentP95: Number(percentile(segLatency, 95).toFixed(1)),
          throughputMBps: Number((bytes / 1e6 / level.seconds).toFixed(2)),
          throughputMbps: Number(((bytes * 8) / 1e6 / level.seconds).toFixed(1)),
        };
      }
      const row = summarize(level, extra);
      rows.push(row);
      console.log(`  ${row.rps} req/s, p95 ${row.p95} ms, errors ${row.errorRate}%`);
      if (row.sustainedErrorSeconds >= 15) {
        console.log(`  Errors stayed above 5% for ${row.sustainedErrorSeconds} s; not increasing load further.`);
        break;
      }
    }
    report.scenarios[scenario] = rows;
    printTable(`Scenario ${scenario} results`, rows);
  }

  report.finishedAt = new Date().toISOString();
  mkdirSync(join(repoRoot, 'test-results'), { recursive: true });
  const out = join(repoRoot, 'test-results', `load-test-${args.label ?? 'latest'}.json`);
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`\nSaved ${out}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  cleanup();
}
