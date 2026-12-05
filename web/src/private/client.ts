// Private Access client: owner and moderator endpoints. This module is only loaded by the
// Private Access dialog and the panels, so none of it is part of the public home bundle.
// The CSRF token lives in memory only; nothing here touches browser storage.
import { ApiError, query, request, type Artwork, type Episode, type PlaybackInfo } from '../api';

export type Role = 'owner' | 'moderator';

export interface PrivateSession {
  authenticated: true;
  role: Role;
  auditId: string;
  csrfToken: string;
  expiresAt: number;
  home: string;
}

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';

export interface Incident {
  id: number;
  titleName: string;
  episode: { season: number; episode: number; name: string } | null;
  code: string;
  status: IncidentStatus;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrences: number;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  resolvedAt: number | null;
  resolvedBy: string | null;
  note: string;
  noteUpdatedAt: number | null;
  noteBy: string | null;
  // Owner only.
  titleId?: string;
  episodeId?: string | null;
  sampleMessage?: string;
}

export interface IncidentList {
  items: Incident[];
  counts: Record<IncidentStatus, number>;
}

export interface LiveOverview {
  watchingNow: number;
  byTitle: { titleName: string; viewers: number }[];
  errorsLastHour: number;
  at: number;
}

export type StatsRange = '24h' | '7d' | '30d';

export interface Stats {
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
  topTitles: { titleId: string; name: string; kind: string; hoursWatched: number; secondsWatched: number; playbackStarts: number }[];
}

export interface OwnerOverview {
  catalog: {
    published: number;
    drafts: number;
    episodes: number;
    remoteSources: number;
    problems: { titleId: string; titleName: string; code: string; message: string }[];
  };
  system: {
    schemaVersion: number;
    databaseBytes: number;
    walBytes: number;
    mediaFreeBytes: number | null;
    uptimeSeconds: number;
    environment: string;
    mediaAllowedOrigins: string[];
  };
  access: {
    ownerConfigured: boolean;
    moderatorConfigured: boolean;
    ownerPasswordUpdatedAt: number;
    moderatorPasswordUpdatedAt: number;
    ownerSessions: number;
    moderatorSessions: number;
  };
}

export interface AuditEntry {
  id: number;
  at: number;
  role: string;
  auditId: string;
  action: string;
  target: string;
  detail: string;
}

export interface OwnerTitleRow {
  id: string;
  kind: 'movie' | 'series';
  name: string;
  year: number;
  status: 'published' | 'draft';
  featured: boolean;
  updatedAt: number;
  episodeCount: number;
  sourceCount: number;
  activeReports: number;
}

export interface OwnerSource {
  id: number;
  type: 'hls' | 'mp4';
  url: string;
  origin: 'library' | 'remote';
  label: string;
  position: number;
}

export interface OwnerCaption {
  id: number;
  language: string;
  label: string;
  url: string;
  default: boolean;
  origin: 'library' | 'upload';
}

export interface OwnerEpisode extends Episode {
  sources: OwnerSource[];
  captions: OwnerCaption[];
  status?: 'published' | 'draft';
  origin?: 'library' | 'owner' | 'discovery';
  readiness?: Readiness;
}

export type ArtworkKind = 'poster' | 'backdrop' | 'episode_still';

export interface ArtworkRecord {
  episodeId: string;
  kind: ArtworkKind;
  status: 'provider' | 'owner' | 'placeholder' | 'review' | 'failed';
  provider: string;
  sourceUrl: string;
  attribution: string;
  reuseStatus: 'licensed' | 'owner_supplied' | 'not_authorized';
  contentHash: string;
  width: number | null;
  height: number | null;
  locked: boolean;
  detail: string;
  updatedAt: number;
}

export interface ArtworkRefreshReport {
  titles: number;
  imported: number;
  unchanged: number;
  ownerKept: number;
  locked: number;
  placeholders: number;
  review: number;
  failed: number;
  error: string | null;
  notes: { titleId: string; name: string; status: string; detail: string }[];
  title: OwnerTitle;
}

export interface ArtworkSummary {
  provider: 'tmdb' | 'none';
  byKind: Record<ArtworkKind, Record<'provider' | 'owner' | 'placeholder' | 'review' | 'failed' | 'locked', number>>;
  uncheckedTitles: number;
  attention: { titleId: string; name: string; episodeId: string; kind: ArtworkKind; status: string; detail: string; updatedAt: number }[];
}

export interface OwnerTitle {
  id: string;
  kind: 'movie' | 'series';
  name: string;
  synopsis: string;
  year: number;
  maturityRating: string;
  featured: boolean;
  genres: string[];
  status: 'published' | 'draft';
  runtimeMinutes?: number;
  poster: Artwork | null;
  backdrop: Artwork | null;
  artwork: { posterMode: string; posterUrl: string; backdropMode: string; backdropUrl: string };
  /** Stable ID used for artwork and metadata, e.g. tmdb:series:1396 ('' when unmatched). */
  externalKey?: string;
  /** Public page the title was listed on (a reference, never a playback source). */
  sourcePageUrl?: string;
  artworkRecords?: ArtworkRecord[];
  sources?: OwnerSource[];
  captions?: OwnerCaption[];
  seasons?: { season: number; episodes: OwnerEpisode[] }[];
  origin?: 'library' | 'owner' | 'discovery';
  /** Publication checks; gated for titles that came from catalog discovery. */
  readiness?: Readiness;
}

export interface DeletePreview {
  titleId: string;
  name: string;
  kind: string;
  episodes: number;
  sources: number;
  captions: number;
  playbackSessions: number;
  mediaFolder: string;
}


// ---- Catalog Sync ------------------------------------------------------------------------

export interface SyncRun {
  id: number;
  trigger: 'schedule' | 'manual' | 'csv' | 'console';
  channel: 'feed' | 'csv' | 'none';
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'baseline' | 'succeeded' | 'failed' | 'interrupted' | 'skipped';
  errorCode: string;
  errorMessage: string;
  attempts: number;
  itemsSeen: number;
  newMovies: number;
  newSeries: number;
  newEpisodes: number;
  duplicatesSkipped: number;
  needsReview: number;
  unchanged: number;
  triggeredBy: string;
  coverage: SyncCoverage | null;
  skippedRows?: string[];
  invalidRows?: number;
}

/** What a run read, as reported by the collector or feed ("coverage"). */
export interface SyncCoverage {
  source?: string;
  site?: string;
  checkedAt?: string;
  timeZone?: string;
  listings?: { listing: string; loads: number; titles: number }[];
  seriesOpened?: number;
  episodesAired?: number;
  episodesUpcomingSkipped?: number;
  episodesOlderSkipped?: number;
  notCovered?: string;
  counts?: { movies: number; series: number; episodes: number };
}

export interface SyncHealth {
  cinejoy: { name: string; status: string; label: string; checkedOn: string; summary: string; fields: string; alternative: string };
  source: {
    configured: boolean;
    kind: 'none' | 'partner_feed' | 'cinejoy_collector' | 'collector';
    label: string;
    feedUrl?: string;
    tokenConfigured?: boolean;
  };
  schedule: {
    enabled: boolean;
    paused: boolean;
    time: string;
    timeZone: string;
    runnerActive: boolean;
    nextRunAt: number | null;
    state: 'active' | 'paused' | 'disabled' | 'configured';
  };
  baselineAt: number | null;
  lastSuccessAt: number | null;
  running: boolean;
  lastRun: SyncRun | null;
  lastSuccessfulRun: SyncRun | null;
  pending: {
    newMovies: number;
    newSeries: number;
    newEpisodes: number;
    needsReview: number;
    openFlags: number;
    drafts: number;
    duplicates: number;
    total: number;
    published: number;
    awaitingReview: number;
    needsAttention: number;
  };
  totals: {
    moviesDiscovered: number;
    seriesDiscovered: number;
    episodesDiscovered: number;
    episodesAdded: number;
    titlesPublished: number;
    failedSinceLastSuccess: number;
  };
  recentRuns: SyncRun[];
  /** Owner only. */
  artwork?: ArtworkSummary;
}

export type SyncItemStatus =
  | 'baseline'
  | 'new'
  | 'needs_review'
  | 'duplicate'
  | 'in_catalog'
  | 'matched'
  | 'drafted'
  | 'published'
  | 'dismissed';

export interface SyncItem {
  id: number;
  kind: 'movie' | 'series' | 'episode';
  title: string;
  year: number | null;
  seriesTitle: string;
  season: number | null;
  episode: number | null;
  episodeTitle: string;
  releaseDate: string;
  firstSeenAt: number;
  lastSeenAt: number;
  status: SyncItemStatus;
  reviewReason: string;
  flagCount: number;
  // Owner only:
  channel?: 'feed' | 'csv';
  sourceUrl?: string;
  duplicateOf?: number | null;
  matchedTitleId?: string | null;
  matchedEpisodeId?: string | null;
  draftTitleId?: string | null;
  draftEpisodeId?: string | null;
  editedFields?: string[];
  ownerNote?: string;
}

export interface Readiness {
  gated: boolean;
  hasSource: boolean;
  rightsConfirmed: boolean;
  rightsNote: string;
  rightsConfirmedAt: number | null;
  playbackChecked: boolean;
  playbackCheckedAt: number | null;
  ready: boolean;
  missing: string[];
}

export interface SyncItemDetail extends SyncItem {
  suggestions: { id: string; kind: 'movie' | 'series'; name: string; year: number | null; status: string }[];
  flags: { id: number; role: string; auditId: string; note: string; createdAt: number; resolvedAt: number | null }[];
  readiness?: Readiness;
  seriesReadiness?: Readiness;
  seriesStatus?: 'published' | 'draft' | null;
}

export interface SyncRunResult {
  run: SyncRun;
}

/** Raised (and broadcast) when the server no longer accepts this tab's session. */
export const SESSION_ENDED_EVENT = 'milf:private-session-ended';

let csrfToken = '';

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== 'GET') headers.set('X-CSRF-Token', csrfToken);
  try {
    return await request<T>(path, { ...init, headers, cache: 'no-store' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      csrfToken = '';
      window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT));
    }
    throw error;
  }
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const id = (value: string) => encodeURIComponent(value);

export const privateApi = {
  session: async () => {
    const s = await call<PrivateSession>('/api/private/session');
    setCsrfToken(s.csrfToken);
    return s;
  },
  signIn: async (password: string, next?: string) => {
    // Not routed through call(): a wrong password is a 401 that must not lock other tabs.
    const s = await request<PrivateSession>('/api/private/sign-in', { ...json('POST', { password, next }), cache: 'no-store' });
    setCsrfToken(s.csrfToken);
    return s;
  },
  signOut: () => call<{ authenticated: false }>('/api/private/sign-out', json('POST', {})),

  live: () => call<LiveOverview>('/api/ops/live'),
  incidents: (status: 'active' | IncidentStatus | 'all') => call<IncidentList>(`/api/ops/incidents${query({ status })}`),
  updateIncident: (incidentId: number, action: 'acknowledge' | 'resolve' | 'reopen' | 'note', note: string) =>
    call<Incident>(`/api/ops/incidents/${incidentId}`, json('POST', { action, note })),

  overview: () => call<OwnerOverview>('/api/owner/overview'),
  stats: (range: StatsRange) => call<Stats>(`/api/owner/stats${query({ range })}`),
  audit: (role?: string) => call<{ items: AuditEntry[] }>(`/api/owner/audit${query({ role })}`),
  revokeModerators: () => call<{ ended: number }>('/api/owner/sessions/revoke-moderators', json('POST', {})),

  titles: () => call<{ items: OwnerTitleRow[]; mediaAllowedOrigins: string[] }>('/api/owner/titles'),
  title: (titleId: string) => call<OwnerTitle>(`/api/owner/titles/${id(titleId)}`),
  createTitle: (body: { id: string; kind: string; name: string; synopsis: string; year: number }) =>
    call<OwnerTitle>('/api/owner/titles', json('POST', body)),
  updateTitle: (titleId: string, body: Record<string, unknown>) =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}`, json('PATCH', body)),
  deletePreview: (titleId: string) => call<DeletePreview>(`/api/owner/titles/${id(titleId)}/delete-preview`),
  deleteTitle: (titleId: string, confirmName: string) =>
    call<{ deleted: true; removed: DeletePreview }>(`/api/owner/titles/${id(titleId)}`, json('DELETE', { confirmName })),
  createEpisode: (titleId: string, body: Record<string, unknown>) =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}/episodes`, json('POST', body)),
  updateEpisode: (episodeId: string, body: Record<string, unknown>) =>
    call<unknown>(`/api/owner/episodes/${id(episodeId)}`, json('PATCH', body)),
  deleteEpisode: (episodeId: string) => call<unknown>(`/api/owner/episodes/${id(episodeId)}`, json('DELETE', {})),
  addSource: (body: { titleId: string; episodeId?: string; url: string; label?: string; type?: string; position?: number }) =>
    call<OwnerSource>('/api/owner/sources', json('POST', body)),
  updateSource: (sourceId: number, body: { label?: string; position?: number }) =>
    call<OwnerSource>(`/api/owner/sources/${sourceId}`, json('PATCH', body)),
  deleteSource: (sourceId: number) => call<unknown>(`/api/owner/sources/${sourceId}`, json('DELETE', {})),
  deleteCaption: (captionId: number) => call<unknown>(`/api/owner/captions/${captionId}`, json('DELETE', {})),
  uploadCaption: (
    titleId: string,
    file: Blob,
    params: { episode?: string; language: string; label: string; default?: boolean },
  ) =>
    call<OwnerCaption>(
      `/api/owner/titles/${id(titleId)}/captions${query({
        episode: params.episode,
        language: params.language,
        label: params.label,
        default: params.default ? 1 : undefined,
      })}`,
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file },
    ),
  uploadArtwork: (titleId: string, kind: 'poster' | 'backdrop', file: Blob) =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}/artwork/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }),
  setArtwork: (titleId: string, kind: 'poster' | 'backdrop', mode: 'remote' | 'none', url?: string) =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}/artwork/${kind}`, json('PUT', { mode, url })),

  setLinks: (titleId: string, body: { externalKey?: string; sourcePageUrl?: string }) =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}/links`, json('PUT', body)),
  setArtworkLock: (titleId: string, kind: ArtworkKind, locked: boolean, episodeId = '') =>
    call<OwnerTitle>(`/api/owner/titles/${id(titleId)}/artwork-lock`, json('PUT', { kind, locked, episodeId })),
  refreshArtwork: (titleId: string, force = false) =>
    call<ArtworkRefreshReport>(`/api/owner/titles/${id(titleId)}/artwork-refresh`, json('POST', { force })),
  artworkSuggestions: (titleId: string) =>
    call<{ provider: string; suggestions: { externalKey: string; name: string; year: number | null; sameName: boolean; sameYear: boolean }[] }>(
      `/api/owner/titles/${id(titleId)}/artwork-suggestions`,
    ),

  syncHealth: () => call<SyncHealth>('/api/ops/sync'),
  syncItems: (status: string, q = '') => call<{ items: SyncItem[]; total: number }>(`/api/ops/sync/items${query({ status, q })}`),
  flagSyncItem: (itemId: number, note: string) => call<unknown>(`/api/ops/sync/items/${itemId}/flag`, json('POST', { note })),
  syncSettings: (body: { feedUrl?: string; feedLabel?: string; schedulePaused?: boolean }) =>
    call<SyncHealth>('/api/owner/sync/settings', json('PATCH', body)),
  syncRun: () => call<SyncRunResult>('/api/owner/sync/run', json('POST', {})),
  syncImport: (file: Blob) =>
    call<SyncRunResult>('/api/owner/sync/import', { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: file }),
  syncItem: (itemId: number) => call<SyncItemDetail>(`/api/owner/sync/items/${itemId}`),
  updateSyncItem: (itemId: number, body: Record<string, unknown>) =>
    call<SyncItemDetail>(`/api/owner/sync/items/${itemId}`, json('PATCH', body)),
  matchSyncItem: (itemId: number, titleId: string, episodeId?: string) =>
    call<SyncItemDetail>(`/api/owner/sync/items/${itemId}/match`, json('POST', { titleId, episodeId })),
  draftSyncItem: (itemId: number, body: { titleId?: string } = {}) =>
    call<SyncItemDetail>(`/api/owner/sync/items/${itemId}/draft`, json('POST', body)),
  publishSyncItem: (itemId: number) => call<SyncItemDetail>(`/api/owner/sync/items/${itemId}/publish`, json('POST', {})),
  resolveSyncFlag: (flagId: number) => call<SyncItemDetail>(`/api/owner/sync/flags/${flagId}/resolve`, json('POST', {})),
  confirmRights: (body: { titleId: string; episodeId?: string; confirmed: boolean; note: string; includeSeries?: boolean }) =>
    call<{ readiness: Readiness }>('/api/owner/publication/rights', json('POST', body)),
  playbackCheck: (body: { titleId: string; episodeId?: string; sourceId: number }) =>
    call<{ readiness: Readiness }>('/api/owner/publication/playback-check', json('POST', body)),
  preview: (titleId: string, episodeId?: string) =>
    call<PlaybackInfo>(`/api/owner/preview/${id(titleId)}${query({ episode: episodeId })}`),
};
