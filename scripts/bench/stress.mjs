#!/usr/bin/env node
// Stress test against a running production build on the bench catalog (scripts/bench/
// serve.sh + seed-catalog.mjs). Local and isolated: only the given base URL is contacted;
// TMDB, CineJoy and other external services are never in the path.
//
//   node scripts/bench/stress.mjs --base=http://127.0.0.1:18600 --label=after \
//     [--workloads=A,B,C,D,mix] [--levels=10,25,50,100] [--seconds=60] [--warmup=15] \
//     [--spike=200:20] [--sustain=600] [--viewer] [--owner-password-file=PATH]
//
// Workloads (each virtual user, VU, loops with human think times):
//   A browsing  home, 6 posters, a paginated catalog page, a title page and its backdrop
//   B search    types a word letter by letter (150 ms apart, superseded requests aborted),
//               then opens a result, changes the query or abandons
//   C streaming HLS (manifest, then 4 s segments kept 3 ahead of the playhead) or MP4 byte
//               ranges of the 1080p film paced at its bitrate; start/heartbeat/pause events
//   D mixed     browse, open playback, stream 20-40 s, seek, pause, resume, progress
//               heartbeats, while the owner edits metadata and adds episodes (catalog update)
//   mix         A, B, C and D together (1/4 of the VUs each)
// Each level runs after a warm-up; escalation stops when errors exceed 5% for 15 s in a
// row. Results: test-results/stress-<label>.json and a table on stdout.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { repoRoot } from '../lib-env.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.length ? v.join('=') : 'true'];
  }),
);
const BASE = args.base ?? 'http://127.0.0.1:18600';
const LABEL = args.label ?? 'run';
const WORKLOADS = (args.workloads ?? 'A,B,C,D,mix').split(',');
const LEVELS = (args.levels ?? '10,25,50,100').split(',').map(Number);
const SECONDS = Number(args.seconds ?? 60);
const WARMUP = Number(args.warmup ?? 15);
const CLK_TCK = Number(spawnSync('getconf', ['CLK_TCK']).stdout?.toString().trim() || 100);

// ---------------------------------------------------------------------------------------
// Measurement
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const between = (lo, hi) => lo + Math.random() * (hi - lo);
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1))];
}

function serverPid() {
  const port = new URL(BASE).port;
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!cmd.includes('milf-studios-api') || !cmd.includes('serve')) continue;
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8');
      if (env.includes(`API_PORT=${port}\0`)) return Number(pid);
    } catch {}
  }
  return null;
}
function readProc(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    return {
      ticks: Number(f[11]) + Number(f[12]),
      rssKb: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0),
      threads: Number(/Threads:\s+(\d+)/.exec(status)?.[1] ?? 0),
    };
  } catch {
    return null;
  }
}
function hostCpu() {
  const line = readFileSync('/proc/stat', 'utf8').split('\n')[0].split(/\s+/).slice(1).map(Number);
  const idle = line[3] + line[4];
  return { idle, total: line.reduce((a, b) => a + b, 0) };
}

class Recorder {
  constructor() {
    this.samples = [];
    this.perSecond = new Map();
    this.started = performance.now();
    this.bytes = 0;
    this.aborted = 0;
  }
  add(group, ok, ms, bytes = 0, extra = {}) {
    const s = Math.floor((performance.now() - this.started) / 1000);
    const b = this.perSecond.get(s) ?? { ok: 0, err: 0 };
    ok ? b.ok++ : b.err++;
    this.perSecond.set(s, b);
    this.bytes += bytes;
    this.samples.push({ group, ok, ms, ...extra });
  }
  /** Seconds in a row (so far) with more than 5% errors. */
  errorRun() {
    let run = 0;
    let worst = 0;
    const last = Math.floor((performance.now() - this.started) / 1000);
    for (let s = 0; s <= last; s++) {
      const b = this.perSecond.get(s);
      const total = b ? b.ok + b.err : 0;
      run = total > 0 && b.err / total > 0.05 ? run + 1 : 0;
      worst = Math.max(worst, run);
    }
    return worst;
  }
}

async function timed(rec, group, url, init = {}, extra = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, init);
    const body = await res.arrayBuffer();
    const ms = performance.now() - t0;
    const ok = res.ok || res.status === 304;
    rec.add(group, ok, ms, body.byteLength, { status: res.status, ...extra });
    return { ok, status: res.status, ms, body, headers: res.headers };
  } catch (error) {
    if (error?.name === 'AbortError') {
      rec.aborted++;
      return { ok: false, aborted: true };
    }
    const ms = performance.now() - t0;
    rec.add(group, false, ms, 0, { status: 0, error: String(error?.cause?.code ?? error) });
    return { ok: false, status: 0, ms };
  }
}
const json = (r) => {
  try {
    return JSON.parse(Buffer.from(r.body).toString('utf8'));
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------------------
// Data the workloads draw from (read once, before any measurement)
async function prepare() {
  const home = await (await fetch(`${BASE}/api/catalog/home`)).json();
  const total = (await (await fetch(`${BASE}/api/catalog/titles?limit=1`)).json()).total;
  const ids = [];
  for (let offset = 0; offset < total; offset += 100) {
    const page = await (await fetch(`${BASE}/api/catalog/titles?limit=100&offset=${offset}&sort=name`)).json();
    for (const t of page.items) ids.push({ id: t.id, kind: t.kind, available: t.available ?? (t.kind === 'movie' ? null : (t.playableEpisodeCount ?? 0) > 0), poster: t.poster?.src, backdrop: t.backdrop?.src });
  }
  // Playable titles (and an episode for series), checked through the public API.
  const playable = [];
  for (const t of ids.filter(() => Math.random() < 0.08).slice(0, 120)) {
    const detail = await (await fetch(`${BASE}/api/catalog/titles/${t.id}`)).json();
    const episode = detail.seasons?.flatMap((s) => s.episodes).find((e) => e.available)?.id;
    const info = await fetch(`${BASE}/api/playback/${t.id}${episode ? `?episode=${episode}` : ''}`);
    if (!info.ok) continue;
    const p = await info.json();
    if (p.sources?.length) playable.push({ id: t.id, episode, sources: p.sources, duration: p.durationSeconds });
  }
  const film = await (await fetch(`${BASE}/api/playback/big-buck-bunny`)).json().catch(() => null);
  const mp4 = film?.sources?.find((s) => s.type === 'mp4');
  let mp4Info = null;
  if (mp4) {
    const head = await fetch(`${BASE}${mp4.url}`, { headers: { Range: 'bytes=0-0' } });
    await head.arrayBuffer();
    const size = Number(head.headers.get('content-range')?.split('/')[1] ?? 0);
    mp4Info = { url: mp4.url, size, duration: film.durationSeconds, byteRate: size / film.durationSeconds };
  }
  const hls = [...new Set(playable.flatMap((p) => p.sources.filter((s) => s.type === 'hls').map((s) => s.url)))];
  const playlists = {};
  for (const url of hls) playlists[url] = parsePlaylist(await (await fetch(`${BASE}${url}`)).text(), url);
  const series = ids.filter((t) => t.kind === 'series');
  return { home, ids, playable, mp4: mp4Info, playlists, hls, series };
}

function parsePlaylist(text, url) {
  const base = url.slice(0, url.lastIndexOf('/') + 1);
  const out = [];
  let d = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('#EXTINF:')) d = Number.parseFloat(line.slice(8));
    else if (line && !line.startsWith('#')) out.push({ url: `${BASE}${base}${line.trim()}`, duration: d });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Workloads
const WORDS = ['silent harbor', 'signal', 'midnight', 'bunny', 'orchard', 'glass', 'winter road', 'lanterns', 'echo', 'mystery', 'quiet hours', 'xyzzy'];

async function browse(data, rec, deadline) {
  await timed(rec, 'home', `${BASE}/api/catalog/home`);
  // A browser fetches the posters in view (about 6) in parallel.
  const posters = data.home.rows.flatMap((r) => r.titles).slice(0, 24).filter(() => Math.random() < 0.25).slice(0, 6);
  await Promise.all(posters.map((t) => t.poster && timed(rec, 'image', `${BASE}${t.poster.src.replace(/poster-\d+/, 'poster-360')}`)));
  if (performance.now() > deadline) return;
  await sleep(between(1000, 3000));
  const type = pick(['movie', 'series', '']);
  const offset = 24 * Math.floor(Math.random() * 40);
  await timed(rec, 'catalog', `${BASE}/api/catalog/titles?limit=24&offset=${offset}${type ? `&type=${type}` : ''}&sort=${pick(['name', 'newest', 'year'])}`);
  if (performance.now() > deadline) return;
  await sleep(between(1000, 3000));
  const t = pick(data.ids);
  await timed(rec, 'title', `${BASE}/api/catalog/titles/${t.id}`);
  if (t.backdrop) await timed(rec, 'image', `${BASE}${t.backdrop.replace(/backdrop-\d+/, 'backdrop-1280')}`);
  await sleep(between(1000, 3000));
}

async function search(data, rec, deadline) {
  let word = pick(WORDS);
  for (let round = 0; round < 2 && performance.now() < deadline; round++) {
    let controller = null;
    let pending = null;
    for (let i = 1; i <= word.length; i++) {
      // The client debounces (140 ms) and aborts a request superseded by a later keystroke.
      controller?.abort();
      controller = new AbortController();
      pending = timed(rec, 'search', `${BASE}/api/catalog/titles?q=${encodeURIComponent(word.slice(0, i))}`, { signal: controller.signal });
      await sleep(150);
    }
    const r = await pending;
    const items = r?.ok ? json(r)?.items ?? [] : [];
    const next = Math.random();
    if (next < 0.5 && items.length) {
      await sleep(between(500, 1500));
      await timed(rec, 'title', `${BASE}/api/catalog/titles/${pick(items).id}`);
      break;
    }
    if (next < 0.8) {
      word = pick(WORDS); // Changes the query.
      await sleep(between(300, 900));
      continue;
    }
    break; // Abandons.
  }
  await sleep(between(1000, 2000));
}

class Events {
  constructor(rec, titleId, episodeId) {
    Object.assign(this, { rec, titleId, episodeId, playbackId: randomUUID(), viewerId: `stress-${randomUUID()}` });
  }
  send(type) {
    return timed(this.rec, 'events', `${BASE}/api/playback/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, playbackId: this.playbackId, viewerId: this.viewerId, titleId: this.titleId, episodeId: this.episodeId }),
    });
  }
}

/** Streams `seconds` of playback at real pace; returns when done or past the deadline. */
async function stream(data, rec, deadline, seconds, { seek = false } = {}) {
  const item = pick(data.playable);
  await timed(rec, 'playback', `${BASE}/api/playback/${item.id}${item.episode ? `?episode=${item.episode}` : ''}`);
  const ev = new Events(rec, item.id, item.episode);
  const useMp4 = data.mp4 && Math.random() < 0.5;
  const started = performance.now();
  let heartbeat = started;
  await ev.send('start');
  const until = Math.min(deadline, started + seconds * 1000);
  const tick = async () => {
    if (performance.now() - heartbeat >= 15_000) {
      heartbeat = performance.now();
      await ev.send('heartbeat');
    }
  };
  if (useMp4) {
    // Byte ranges paced at the film's bitrate, 2 MB at a time, kept 10 s ahead.
    const { url, size, byteRate } = data.mp4;
    const chunk = 2 * 1024 * 1024;
    let pos = Math.floor(Math.random() * 0.5 * size);
    let buffered = 0; // seconds of media downloaded
    const t0 = performance.now();
    while (performance.now() < until) {
      const playhead = (performance.now() - t0) / 1000;
      if (buffered - playhead > 10) await sleep((buffered - playhead - 10) * 1000);
      if (seek && Math.random() < 0.08) pos = Math.floor(Math.random() * (size - chunk)); // A seek: a far range.
      const end = Math.min(size - 1, pos + chunk - 1);
      const r = await timed(rec, 'mp4-range', `${BASE}${url}`, { headers: { Range: `bytes=${pos}-${end}` } }, { media: (end - pos + 1) / byteRate });
      const mediaSeconds = (end - pos + 1) / byteRate;
      if (r.ok) rec.samples.at(-1).slow = r.ms > mediaSeconds * 1000;
      buffered += mediaSeconds;
      pos = end + 1 >= size ? 0 : end + 1;
      await tick();
    }
  } else {
    const url = pick(data.hls);
    await timed(rec, 'manifest', `${BASE}${url}`);
    const segments = data.playlists[url];
    let i = seek ? Math.floor(Math.random() * segments.length) : 0;
    let buffered = 0;
    const t0 = performance.now();
    while (performance.now() < until) {
      const playhead = (performance.now() - t0) / 1000;
      const seg = segments[i % segments.length];
      if (buffered - playhead > seg.duration * 3) await sleep((buffered - playhead - seg.duration * 3) * 1000);
      const r = await timed(rec, 'segment', seg.url, {}, { media: seg.duration });
      if (r.ok) rec.samples.at(-1).slow = r.ms > seg.duration * 1000;
      buffered += seg.duration;
      i = seek && Math.random() < 0.1 ? Math.floor(Math.random() * segments.length) : i + 1;
      await tick();
    }
  }
  await ev.send('pause');
}

async function mixed(data, rec, deadline) {
  await browse(data, rec, deadline);
  if (performance.now() > deadline) return;
  await stream(data, rec, deadline, between(20, 40), { seek: true }); // Play, seek, pause.
  await sleep(between(1000, 3000));
  if (performance.now() < deadline) await stream(data, rec, deadline, between(10, 20)); // Resume later.
}

const WORKLOAD_FNS = {
  A: browse,
  B: search,
  C: (data, rec, deadline) => stream(data, rec, deadline, between(30, 90), { seek: Math.random() < 0.3 }),
  D: mixed,
};

// ---------------------------------------------------------------------------------------
// Catalog update during D: owner metadata edits and new episodes (signed in with a
// password read from a file, never printed).
async function ownerSession() {
  const file = args['owner-password-file'];
  if (!file) return null;
  const password = readFileSync(file, 'utf8').trim();
  const res = await fetch(`${BASE}/api/private/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) throw new Error(`owner sign-in failed: ${res.status}`);
  const body = await res.json();
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, csrf: body.csrfToken };
}

function catalogUpdater(owner, data, rec, stopAt) {
  const headers = { 'Content-Type': 'application/json', Origin: BASE, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrf };
  const visible = [];
  return (async () => {
    let n = 0;
    while (performance.now() < stopAt) {
      n++;
      const t = pick(data.ids);
      const synopsis = `Edited during the stress test (${n}). A quiet week turns into a search for the truth.`;
      const r = await timed(rec, 'owner-write', `${BASE}/api/owner/titles/${t.id}`, { method: 'PATCH', headers, body: JSON.stringify({ synopsis }) });
      if (r.ok) {
        // How soon the public title page shows the edit.
        const t0 = performance.now();
        for (let i = 0; i < 20; i++) {
          const d = json(await timed(rec, 'title', `${BASE}/api/catalog/titles/${t.id}`));
          if (d?.synopsis === synopsis) {
            visible.push(performance.now() - t0);
            break;
          }
          await sleep(50);
        }
      }
      if (n % 5 === 0) {
        const s = pick(data.series);
        const number = 100 + n;
        await timed(rec, 'owner-write', `${BASE}/api/owner/titles/${s.id}/episodes`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: `${s.id}-stress-${number}`.slice(0, 80), name: `Stress Episode ${number}`, synopsis: 'Added during the stress test.', season: 9, episode: number, runtimeMinutes: 30, status: 'published' }),
        });
      }
      await sleep(2000);
    }
    return visible;
  })();
}

// ---------------------------------------------------------------------------------------
// A real browser viewer during the mixed load: first frame and stalls.
async function browserViewer(stopAt) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const out = [];
  try {
    while (performance.now() < stopAt - 20_000) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, storageState: { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'milfStudios.introSeen', value: '1' }] }] } });
      const page = await ctx.newPage();
      const path = pick(['/watch/big-buck-bunny', '/watch/the-glass-harbor', '/watch/northbound-signal']);
      const t0 = Date.now();
      await page.goto(BASE + path);
      const result = await page.evaluate(() => new Promise((resolve) => {
        const start = performance.now();
        const find = () => document.querySelector('video');
        const wait = () => {
          const v = find();
          if (!v) return setTimeout(wait, 50);
          let first = null;
          let stalls = 0;
          let stalledMs = 0;
          let waitingAt = 0;
          v.addEventListener('playing', () => {
            if (first === null) first = performance.now() - start;
            if (waitingAt) { stalledMs += performance.now() - waitingAt; waitingAt = 0; }
          });
          v.addEventListener('waiting', () => { if (first !== null) { stalls++; waitingAt = performance.now(); } });
          setTimeout(() => resolve({ firstFrame: first, stalls, stalledMs: Math.round(stalledMs), t: v.currentTime }), 20_000);
        };
        wait();
      }));
      out.push({ path, navigationToFirstFrameMs: result.firstFrame === null ? null : Math.round(result.firstFrame + 0), loadMs: Date.now() - t0, ...result });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return out;
}

// ---------------------------------------------------------------------------------------
async function runLevel(name, vus, seconds, data, { owner = null, viewer = false } = {}) {
  const rec = new Recorder();
  const pid = serverPid();
  const p0 = pid && readProc(pid);
  const h0 = hostCpu();
  const c0 = process.cpuUsage();
  let peakRss = 0;
  let peakThreads = 0;
  let stopped = false;
  const sampler = setInterval(() => {
    const p = pid && readProc(pid);
    if (p) {
      peakRss = Math.max(peakRss, p.rssKb);
      peakThreads = Math.max(peakThreads, p.threads);
    }
    if (rec.errorRun() >= 15) stopped = true;
  }, 1000);
  const deadline = performance.now() + seconds * 1000;
  const fns = name === 'mix' ? ['A', 'B', 'C', 'D'] : [name];
  const updater = owner && (name === 'D' || name === 'mix') ? catalogUpdater(owner, data, rec, deadline) : null;
  const viewerRun = viewer && (name === 'D' || name === 'mix') ? browserViewer(deadline) : null;
  await Promise.all(
    Array.from({ length: vus }, async (_, i) => {
      await sleep(Math.random() * 3000); // Arrivals spread over 3 s.
      const fn = WORKLOAD_FNS[fns[i % fns.length]];
      while (performance.now() < deadline && !stopped) await fn(data, rec, deadline);
    }),
  );
  clearInterval(sampler);
  const visible = updater ? await updater : null;
  const viewerResults = viewerRun ? await viewerRun.catch((e) => [{ error: String(e) }]) : null;
  const elapsed = (performance.now() - rec.started) / 1000;
  const p1 = pid && readProc(pid);
  const h1 = hostCpu();
  const c1 = process.cpuUsage(c0);

  const groups = {};
  for (const s of rec.samples) (groups[s.group] ??= []).push(s);
  const byGroup = Object.fromEntries(
    Object.entries(groups).map(([g, xs]) => {
      const ms = xs.map((x) => x.ms).sort((a, b) => a - b);
      const errors = xs.filter((x) => !x.ok).length;
      const media = xs.filter((x) => x.media !== undefined && x.ok);
      return [g, {
        requests: xs.length,
        rps: +(xs.length / elapsed).toFixed(1),
        p50: +percentile(ms, 50).toFixed(1),
        p95: +percentile(ms, 95).toFixed(1),
        p99: +percentile(ms, 99).toFixed(1),
        max: +(ms.at(-1) ?? 0).toFixed(1),
        errorRate: +((errors / xs.length) * 100).toFixed(2),
        ...(media.length ? { slowerThanPlayback: +((media.filter((x) => x.slow).length / media.length) * 100).toFixed(2) } : {}),
        ...(errors ? { statuses: Object.entries(xs.filter((x) => !x.ok).reduce((m, x) => ((m[x.status ?? 0] = (m[x.status ?? 0] ?? 0) + 1), m), {})).map(([k, v]) => `${k}:${v}`).join(' ') } : {}),
      }];
    }),
  );
  const all = rec.samples.map((s) => s.ms).sort((a, b) => a - b);
  const errors = rec.samples.filter((s) => !s.ok).length;
  const catalogReads = rec.samples.filter((s) => ['home', 'catalog', 'title', 'search'].includes(s.group)).map((s) => s.ms).sort((a, b) => a - b);
  const hostBusy = 1 - (h1.idle - h0.idle) / Math.max(1, h1.total - h0.total);
  return {
    workload: name,
    vus,
    seconds: +elapsed.toFixed(1),
    requests: rec.samples.length,
    rps: +(rec.samples.length / elapsed).toFixed(1),
    p50: +percentile(all, 50).toFixed(1),
    p95: +percentile(all, 95).toFixed(1),
    p99: +percentile(all, 99).toFixed(1),
    catalogReadP95: +percentile(catalogReads, 95).toFixed(1),
    errorRate: +((errors / Math.max(1, rec.samples.length)) * 100).toFixed(2),
    abortedSearches: rec.aborted,
    worstErrorRunSeconds: rec.errorRun(),
    stoppedByErrorRule: stopped,
    bandwidthMbps: +((rec.bytes * 8) / elapsed / 1e6).toFixed(1),
    serverCpuPercent: p0 && p1 ? Math.round(((p1.ticks - p0.ticks) / CLK_TCK / elapsed) * 100) : null,
    serverPeakRssMb: +(peakRss / 1024).toFixed(1),
    serverPeakThreads: peakThreads,
    hostCpuBusyPercent: Math.round(hostBusy * 100),
    loadGeneratorCpuPercent: Math.round(((c1.user + c1.system) / 1e6 / elapsed) * 100),
    loadAverage1m: +loadavg()[0].toFixed(2),
    groups: byGroup,
    ...(visible ? { ownerEditVisibleMs: { count: visible.length, p50: Math.round(percentile([...visible].sort((a, b) => a - b), 50)), max: Math.round(Math.max(0, ...visible)) } } : {}),
    ...(viewerResults ? { browserViewer: viewerResults } : {}),
  };
}

function meetsTargets(r) {
  return r.catalogReadP95 < 300 && r.errorRate < 1 && !r.stoppedByErrorRule;
}

function print(r) {
  const g = Object.entries(r.groups).map(([k, v]) => `${k} p95 ${v.p95}${v.errorRate ? ` err ${v.errorRate}%` : ''}${v.slowerThanPlayback !== undefined ? ` slow ${v.slowerThanPlayback}%` : ''}`).join(' | ');
  console.log(`${r.workload.padEnd(4)} ${String(r.vus).padStart(4)} VUs ${String(r.rps).padStart(7)} rps  p95 ${r.p95} ms  catalog p95 ${r.catalogReadP95} ms  err ${r.errorRate}%  ${r.bandwidthMbps} Mbps  server CPU ${r.serverCpuPercent}% RSS ${r.serverPeakRssMb} MB  host ${r.hostCpuBusyPercent}%  gen CPU ${r.loadGeneratorCpuPercent}%${meetsTargets(r) ? '' : '  (targets missed)'}`);
  console.log(`     ${g}`);
}

// ---------------------------------------------------------------------------------------
const data = await prepare();
const owner = await ownerSession();
const result = {
  label: LABEL,
  base: BASE,
  startedAt: new Date().toISOString(),
  conditions: {
    commit: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot }).stdout.toString().trim(),
    host: `${cpus().length} vCPU ${cpus()[0].model}, ${Math.round(totalmem() / 1e9)} GB RAM, no cgroup limits; load generator on the same host`,
    node: process.versions.node,
    catalog: { titles: data.ids.length, playableSample: data.playable.length, hlsPlaylists: data.hls.length, mp4: data.mp4 && { mb: +(data.mp4.size / 1e6).toFixed(0), mbps: +((data.mp4.byteRate * 8) / 1e6).toFixed(2) } },
    levelSeconds: SECONDS,
    warmupSeconds: WARMUP,
    catalogUpdateDuringD: !!owner,
    targets: 'catalog reads p95 < 300 ms and < 1% failures',
  },
  levels: [],
};
console.log(`catalog ${data.ids.length} titles, ${data.playable.length} playable sampled, ${data.hls.length} HLS playlists, MP4 ${data.mp4 ? 'yes' : 'no'}; server pid ${serverPid()}`);

for (const w of WORKLOADS) {
  if (WARMUP > 0) await runLevel(w, Math.min(5, LEVELS[0]), WARMUP, data);
  for (const vus of LEVELS) {
    const r = await runLevel(w, vus, SECONDS, data, { owner, viewer: !!args.viewer });
    result.levels.push(r);
    print(r);
    if (r.stoppedByErrorRule) {
      console.log(`     stop rule: errors above 5% for 15 s; not escalating ${w} further`);
      break;
    }
  }
}

const stable = (w) => result.levels.filter((r) => r.workload === w && meetsTargets(r)).reduce((m, r) => Math.max(m, r.vus), 0);
result.highestStable = Object.fromEntries(WORKLOADS.map((w) => [w, stable(w)]));

if (args.spike) {
  const [vus, secs] = args.spike.split(':').map(Number);
  const r = await runLevel('mix', vus, secs, data, { owner });
  r.workload = 'spike';
  result.spike = r;
  print(r);
}
if (args.sustain) {
  const vus = Number(args['sustain-vus'] ?? result.highestStable.mix ?? LEVELS[0]);
  const r = await runLevel('mix', vus, Number(args.sustain), data, { owner, viewer: !!args.viewer });
  r.workload = 'sustained';
  result.sustained = r;
  print(r);
}
result.finishedAt = new Date().toISOString();
mkdirSync(join(repoRoot, 'test-results'), { recursive: true });
const file = join(repoRoot, 'test-results', `stress-${LABEL}.json`);
writeFileSync(file, JSON.stringify(result, null, 2));
console.log('highest level meeting the targets:', JSON.stringify(result.highestStable));
console.log('wrote', file);
