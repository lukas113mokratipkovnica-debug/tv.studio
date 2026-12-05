// Typed client for the MILF Studios API. In development Vite proxies /api and /media
// to the C++ server, so every request stays on the page's own origin.

export interface Artwork {
  src: string;
  srcSet: string;
  width: number;
  height: number;
}

export interface TitleSummary {
  id: string;
  kind: 'movie' | 'series';
  name: string;
  synopsis: string;
  year: number;
  maturityRating: string;
  featured: boolean;
  genres: string[];
  poster: Artwork;
  backdrop: Artwork;
  runtimeMinutes?: number;
  seasonCount?: number;
  episodeCount?: number;
}

export interface Episode {
  id: string;
  season: number;
  episode: number;
  name: string;
  synopsis: string;
  runtimeMinutes: number;
  still: Artwork;
}

export interface TitleDetail extends TitleSummary {
  seasons?: { season: number; episodes: Episode[] }[];
}

export interface HomeData {
  featured: TitleSummary | null;
  rows: { id: string; name: string; titles: TitleSummary[] }[];
}

export interface TitleList {
  items: TitleSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface Genre {
  name: string;
  count: number;
}

export interface EpisodeRef {
  id: string;
  season: number;
  episode: number;
  name: string;
}

export interface PlaybackInfo {
  titleId: string;
  titleName: string;
  kind: 'movie' | 'series';
  backdrop: Artwork;
  episode: EpisodeRef | null;
  nextEpisode: EpisodeRef | null;
  durationSeconds: number;
  sources: { type: 'hls' | 'mp4'; url: string; mimeType: string }[];
  captions: { language: string; label: string; url: string; default: boolean }[];
}

export interface AdminSession {
  authenticated: boolean;
  username: string;
  csrfToken: string;
}

export type StatsRange = '24h' | '7d' | '30d';

export interface AdminStats {
  range: StatsRange;
  bucket: 'hour' | 'day';
  from: number;
  to: number;
  watchingNow: number;
  playbackStarts: number;
  hoursWatched: number;
  secondsWatched: number;
  playbackErrors: number;
  series: { start: number; hours: number; seconds: number }[];
  topTitles: {
    titleId: string;
    name: string;
    kind: string;
    hoursWatched: number;
    secondsWatched: number;
    playbackStarts: number;
  }[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach MILF Studios. Check your connection and try again.');
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    const retry = Number(response.headers.get('Retry-After') ?? '') || undefined;
    throw new ApiError(
      response.status,
      error?.code ?? 'request_failed',
      error?.message ?? `The request failed (HTTP ${response.status}).`,
      retry,
    );
  }
  return body as T;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

export const api = {
  home: () => request<HomeData>('/api/catalog/home'),
  genres: () => request<Genre[]>('/api/catalog/genres'),
  titles: (params: { q?: string; type?: string; genre?: string; sort?: string; limit?: number; offset?: number }) =>
    request<TitleList>(`/api/catalog/titles${query(params)}`),
  title: (id: string) => request<TitleDetail>(`/api/catalog/titles/${encodeURIComponent(id)}`),
  playback: (titleId: string, episodeId?: string) =>
    request<PlaybackInfo>(`/api/playback/${encodeURIComponent(titleId)}${query({ episode: episodeId })}`),

  adminSession: () => request<AdminSession>('/api/admin/session'),
  signIn: (username: string, password: string) =>
    request<AdminSession>('/api/admin/sign-in', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  signOut: (csrfToken: string) =>
    request<{ authenticated: false }>('/api/admin/sign-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: '{}',
    }),
  stats: (range: StatsRange) => request<AdminStats>(`/api/admin/stats${query({ range })}`),
  live: () => request<{ watchingNow: number; at: number }>('/api/admin/live'),
};
