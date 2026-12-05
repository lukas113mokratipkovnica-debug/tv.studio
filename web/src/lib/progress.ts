// Anonymous playback progress, stored only on the viewer's device (localStorage).
import type { Artwork } from '../api';

const STORAGE_KEY = 'milf-studios:progress:v1';
const VIEWER_KEY = 'milf-studios:viewer-id';
const MAX_ENTRIES = 200;
/** Positions closer than this to the start or the end are not worth resuming. */
const RESUME_MIN_SECONDS = 5;
const FINISHED_REMAINING_SECONDS = 15;

export interface ProgressEntry {
  titleId: string;
  episodeId?: string;
  kind: 'movie' | 'series';
  titleName: string;
  episodeLabel?: string;
  backdrop: Artwork | null;
  position: number;
  duration: number;
  updatedAt: number;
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

export function isFinished(entry: Pick<ProgressEntry, 'position' | 'duration'>): boolean {
  return entry.duration > 0 && entry.position >= entry.duration - FINISHED_REMAINING_SECONDS;
}

export function saveProgress(entry: Omit<ProgressEntry, 'updatedAt'>): void {
  if (!Number.isFinite(entry.position) || !Number.isFinite(entry.duration) || entry.duration <= 0) return;
  const store = read();
  store[keyOf(entry.titleId, entry.episodeId)] = { ...entry, updatedAt: Date.now() };
  write(store);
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
  return Object.values(read())
    .filter((e) => e.titleId === titleId && e.episodeId)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

/** One unfinished entry per title, most recent first. */
export function continueWatching(): ProgressEntry[] {
  const latestByTitle = new Map<string, ProgressEntry>();
  for (const entry of Object.values(read()).sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!latestByTitle.has(entry.titleId)) latestByTitle.set(entry.titleId, entry);
  }
  return [...latestByTitle.values()].filter((e) => !isFinished(e));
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
