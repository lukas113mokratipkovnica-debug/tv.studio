// Anonymous playback progress, stored only on the viewer's device (localStorage).
import type { Artwork } from '../api';

const STORAGE_KEY = 'milf-studios:progress:v1';
const VIEWER_KEY = 'milf-studios:viewer-id';
const MAX_ENTRIES = 200;
/** Positions closer than this to the start are not worth resuming. */
const RESUME_MIN_SECONDS = 5;
/**
 * Near the end counts as finished: the end credits. At least 15 s, otherwise 5% of the
 * running time up to 2.5 min (about 30 s for a 10-minute short, 2.5 min for a feature).
 */
const FINISHED_MIN_SECONDS = 15;
const FINISHED_SHARE = 0.05;
const FINISHED_MAX_SECONDS = 150;

export interface ProgressEntry {
  titleId: string;
  episodeId?: string;
  kind: 'movie' | 'series';
  titleName: string;
  episodeLabel?: string;
  backdrop: Artwork | null;
  position: number;
  duration: number;
  /**
   * When the viewer last watched this (playback moved or they sought), not when it was
   * written: a paused tab that closes later must not rank above what was watched since.
   */
  updatedAt: number;
  /** Queued after the previous episode finished; nothing of it watched yet. */
  upNext?: boolean;
}

type Store = Record<string, ProgressEntry>;

const listeners = new Set<() => void>();

function keyOf(titleId: string, episodeId?: string): string {
  return episodeId ? `${titleId}::${episodeId}` : titleId;
}

function read(): Store {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function write(store: Store): void {
  const entries = Object.entries(store).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_ENTRIES);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage can be full or disabled (private browsing); progress is a convenience only.
  }
  listeners.forEach((fn) => fn());
}

/** Seconds before the end from which a film or episode counts as watched. */
export function finishedWithin(duration: number): number {
  return Math.max(FINISHED_MIN_SECONDS, Math.min(duration * FINISHED_SHARE, FINISHED_MAX_SECONDS));
}

export function isFinished(entry: Pick<ProgressEntry, 'position' | 'duration'>): boolean {
  return entry.duration > 0 && entry.position >= entry.duration - finishedWithin(entry.duration);
}

/**
 * Stores a position. `watchedAt` is when the viewer last watched (defaults to now). A write
 * whose `watchedAt` is older than what is stored for the same film or episode is ignored,
 * so an older tab, or a late save from a closing page, never overwrites newer progress.
 * Returns whether it was stored.
 */
export function saveProgress(entry: Omit<ProgressEntry, 'updatedAt'>, watchedAt = Date.now()): boolean {
  if (!Number.isFinite(entry.position) || !Number.isFinite(entry.duration) || entry.duration <= 0) return false;
  const store = read();
  const key = keyOf(entry.titleId, entry.episodeId);
  const stored = store[key];
  if (stored && stored.updatedAt > watchedAt) return false;
  if (stored && stored.updatedAt === watchedAt && stored.position === entry.position && !stored.upNext === !entry.upNext) return true;
  const next: ProgressEntry = { ...entry, updatedAt: watchedAt };
  if (!next.upNext) delete next.upNext;
  store[key] = next;
  write(store);
  return true;
}

/**
 * After an episode is finished: put the next one at the front of Continue Watching (once;
 * progress already made on it is kept). `watchedAt` is when the previous one finished.
 */
export function queueNextEpisode(entry: Omit<ProgressEntry, 'updatedAt' | 'position' | 'upNext'>, watchedAt = Date.now()): void {
  const existing = getProgress(entry.titleId, entry.episodeId);
  if (existing && existing.updatedAt >= watchedAt) return;
  if (existing && existing.position >= RESUME_MIN_SECONDS && !isFinished(existing)) {
    saveProgress({ ...existing }, watchedAt + 1);
    return;
  }
  saveProgress({ ...entry, position: 0, upNext: true }, watchedAt + 1);
}

export function removeProgress(titleId: string, episodeId?: string): void {
  const store = read();
  delete store[keyOf(titleId, episodeId)];
  write(store);
}

export function getProgress(titleId: string, episodeId?: string): ProgressEntry | undefined {
  return read()[keyOf(titleId, episodeId)];
}

/** Position to resume from, or 0 to start at the beginning. */
export function resumePosition(titleId: string, episodeId?: string): number {
  const entry = getProgress(titleId, episodeId);
  if (!entry || entry.position < RESUME_MIN_SECONDS || isFinished(entry)) return 0;
  return entry.position;
}

/** The most recently watched episode of a series, if any. */
export function latestEpisode(titleId: string): ProgressEntry | undefined {
  const entries = Object.values(read())
    .filter((e) => e.titleId === titleId && e.episodeId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return entries.length ? meaningfulEntry(entries) : undefined;
}

/**
 * Of one title's entries (newest first): the one genuinely watched last, skipping episodes
 * only opened for a moment. When that one is finished, the next episode queued for it
 * wins, even though the end credits kept the finished one's time moving.
 */
function meaningfulEntry(entries: ProgressEntry[]): ProgressEntry {
  const watched = entries.find((e) => e.upNext || e.position >= RESUME_MIN_SECONDS) ?? entries[0];
  if (!watched.upNext && isFinished(watched)) {
    const queued = entries.find((e) => e.upNext);
    if (queued) return queued;
  }
  return watched;
}

/** Resumable: watched past the first seconds and not finished. */
export function isResumable(entry: Pick<ProgressEntry, 'position' | 'duration'>): boolean {
  return entry.position >= RESUME_MIN_SECONDS && !isFinished(entry);
}

/**
 * Continue Watching: per title, the film or episode watched last, most recent first. A
 * finished film drops out; a finished episode is replaced by its queued next episode
 * (the Player queues it only when that episode can be played), otherwise it drops out.
 * An episode opened for a second without real progress does not push aside one that was
 * genuinely watched.
 */
export function continueWatching(): ProgressEntry[] {
  const byTitle = new Map<string, ProgressEntry[]>();
  for (const entry of Object.values(read()).sort((a, b) => b.updatedAt - a.updatedAt)) {
    const list = byTitle.get(entry.titleId) ?? [];
    list.push(entry);
    byTitle.set(entry.titleId, list);
  }
  const out: ProgressEntry[] = [];
  for (const entries of byTitle.values()) {
    const latest = entries[0];
    const meaningful = meaningfulEntry(entries);
    if (isResumable(meaningful) || meaningful.upNext) out.push(meaningful);
    else if (!isFinished(latest)) out.push(latest); // Barely started, or only opened after a finished episode.
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function subscribeProgress(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

function randomId(): string {
  // randomUUID exists only in secure contexts (HTTPS or localhost).
  if (typeof crypto.randomUUID === 'function' && window.isSecureContext) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Anonymous, device-local identifier used only to group playback analytics. */
export function viewerId(): string {
  try {
    let id = window.localStorage.getItem(VIEWER_KEY);
    if (!id) {
      id = randomId();
      window.localStorage.setItem(VIEWER_KEY, id);
    }
    return id;
  } catch {
    return randomId();
  }
}

export function newPlaybackId(): string {
  return randomId();
}
