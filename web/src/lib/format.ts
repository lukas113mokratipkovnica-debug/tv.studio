// en-US formatting helpers shared by public pages and the admin dashboard.
export const LOCALE = 'en-US';

const integer = new Intl.NumberFormat(LOCALE);
const oneDecimal = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 0, maximumFractionDigits: 1 });

export function formatInteger(value: number): string {
  return integer.format(value);
}

export function formatHours(value: number): string {
  return oneDecimal.format(value);
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = String(s % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

export function formatRuntime(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatInteger(count)} ${count === 1 ? singular : plural}`;
}

/**
 * Series size for the title page facts. An empty episode list means the episodes are not
 * listed yet (missing metadata), which is different from known episodes that cannot be
 * played yet; neither ever reads "0 seasons, 0 episodes".
 */
export function seriesExtent(seasons: number, episodes: number, playable: number | undefined): { extent: string; note: string | null } {
  if (episodes <= 0) return { extent: 'Episodes not listed yet', note: null };
  const extent = `${pluralize(seasons, 'season')}, ${pluralize(episodes, 'episode')}`;
  if (playable === undefined || playable >= episodes) return { extent, note: null };
  if (playable === 0) return { extent, note: 'No episodes are playable yet.' };
  return { extent, note: `${pluralize(playable, 'episode')} of ${formatInteger(episodes)} can be played now.` };
}

const dayLabel = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const hourLabel = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', timeZone: 'UTC' });
const fullLabel = new Intl.DateTimeFormat(LOCALE, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

export function formatBucket(startMs: number, bucket: 'hour' | 'day'): string {
  return bucket === 'hour' ? hourLabel.format(startMs) : dayLabel.format(startMs);
}

export function formatTimestamp(ms: number): string {
  return fullLabel.format(ms);
}
