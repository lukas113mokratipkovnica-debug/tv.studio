// Starts the work behind "Play" before the viewer presses it, so playback begins sooner:
// the player chunk and the playback JSON are requested in parallel instead of one after
// the other. Each prefetched response is used once and only while fresh.
import { api, type PlaybackInfo } from '../api';

const FRESH_MS = 60_000;
const cache = new Map<string, { at: number; promise: Promise<PlaybackInfo> }>();

const keyOf = (titleId: string, episodeId?: string) => `${titleId}::${episodeId ?? ''}`;

let watchChunk: Promise<unknown> | null = null;
/** Downloads the watch page (and player) chunk once. */
export function prefetchWatchChunk(): void {
  watchChunk ??= import('../pages/WatchPage').catch(() => {
    watchChunk = null;
  });
}

export function prefetchPlayback(titleId: string, episodeId?: string): void {
  const key = keyOf(titleId, episodeId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return;
  const promise = api.playback(titleId, episodeId);
  // A failed prefetch is forgotten; the watch page then asks again and shows the error.
  promise.catch(() => cache.delete(key));
  cache.set(key, { at: Date.now(), promise });
}

/** The prefetched playback info, if still fresh. Consumed on use. */
export function takePlayback(titleId: string, episodeId?: string): Promise<PlaybackInfo> | undefined {
  const key = keyOf(titleId, episodeId);
  const hit = cache.get(key);
  cache.delete(key);
  return hit && Date.now() - hit.at < FRESH_MS ? hit.promise : undefined;
}

/** Called once at start-up: a direct visit to /watch starts its data request immediately. */
export function prefetchFromLocation(location: Location): void {
  const match = /^\/watch\/([^/]+)\/?$/.exec(location.pathname);
  if (!match) return;
  let titleId: string;
  try {
    titleId = decodeURIComponent(match[1]);
  } catch {
    return;
  }
  const episode = new URLSearchParams(location.search).get('episode') ?? undefined;
  prefetchWatchChunk();
  prefetchPlayback(titleId, episode);
}
