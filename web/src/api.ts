// Typed client for the public MILF Studios API. Requests stay on the page's own origin
// (Vite proxies /api and /media in development; the API serves the app in production).
// Private Access (owner and moderator) calls live in ./private/client.ts so that code is
// only downloaded when the panel or the Private Access dialog is opened.

export interface Artwork {
  src: string;
  srcSet: string;
  width: number;
  height: number;
}

export interface FocalPoint {
  x: number;
  y: number;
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
  /** null when the owner chose "no artwork"; the app shows a designed placeholder. */
  poster: Artwork | null;
  backdrop: Artwork | null;
  /** Where the subject of the backdrop sits (percent); null means the default crop. */
  backdropFocus?: FocalPoint | null;
  runtimeMinutes?: number;
  seasonCount?: number;
  /** Episodes in the list we hold; 0 means the episode list is not known yet. */
  episodeCount?: number;
  /** Of those, the episodes that can be played now. */
  playableEpisodeCount?: number;
  /** When the title was published (ms since epoch); null for older library entries. */
  publishedAt?: number | null;
  /** Something can be played now (a film with a source, a series with a playable episode). */
  available?: boolean;
}

/** A recently published episode of a published series (home "New Episodes" shelf). */
export interface NewEpisode {
  titleId: string;
  titleName: string;
  id: string;
  season: number;
  episode: number;
  name: string;
  runtimeMinutes: number;
  runtimeSeconds: number;
  still: Artwork | null;
  publishedAt: number;
}

export interface Episode {
  id: string;
  season: number;
  episode: number;
  name: string;
  synopsis: string;
  runtimeMinutes: number;
  runtimeSeconds: number;
  available: boolean;
  still: Artwork | null;
}

export interface FilmCredits {
  heading?: string;
  lines?: string[];
  attribution?: string;
  license?: { name: string; url: string };
  licenseInfoUrl?: string;
  source?: { name?: string; page?: string; url?: string; file?: string; bytes?: number; sha256?: string };
  notes?: string[];
}

export interface TitleDetail extends TitleSummary {
  /** The film's own credits and licence (not the site's footer credits). */
  credits?: FilmCredits | null;
  status?: 'published' | 'draft';
  seasons?: { season: number; episodes: Episode[] }[];
}

export interface HomeData {
  featured: TitleSummary | null;
  /** Playable titles by publication date, newest first (last 90 days). */
  recentlyAdded: TitleSummary[];
  newEpisodes: NewEpisode[];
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
  /** Next episode only: false when it is listed but has nothing to play yet. */
  available?: boolean;
}

export interface MediaSource {
  id: number;
  type: 'hls' | 'mp4';
  url: string;
  label: string;
  origin: 'library' | 'remote';
  mimeType: string;
}

export interface CaptionTrack {
  language: string;
  label: string;
  url: string;
  default: boolean;
}

export interface PlaybackInfo {
  titleId: string;
  titleName: string;
  kind: 'movie' | 'series';
  backdrop: Artwork | null;
  episode: EpisodeRef | null;
  nextEpisode: EpisodeRef | null;
  previousEpisode: EpisodeRef | null;
  durationSeconds: number;
  sources: MediaSource[];
  captions: CaptionTrack[];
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

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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

export function query(params: Record<string, string | number | undefined>): string {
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
  /** Live search for the header: a few results; pass a signal to cancel stale requests. */
  search: (q: string, signal?: AbortSignal) =>
    request<TitleList>(`/api/catalog/titles${query({ q, limit: 8 })}`, { signal }),
  title: (id: string) => request<TitleDetail>(`/api/catalog/titles/${encodeURIComponent(id)}`),
  playback: (titleId: string, episodeId?: string) =>
    request<PlaybackInfo>(`/api/playback/${encodeURIComponent(titleId)}${query({ episode: episodeId })}`),
};

export function watchPath(titleId: string, episodeId?: string): string {
  return episodeId
    ? `/watch/${encodeURIComponent(titleId)}?episode=${encodeURIComponent(episodeId)}`
    : `/watch/${encodeURIComponent(titleId)}`;
}

export function episodeCode(e: { season: number; episode: number }): string {
  return `S${e.season}:E${e.episode}`;
}
