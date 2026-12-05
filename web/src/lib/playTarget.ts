// Decides what the primary "Watch" action does for a title, from local progress.
import { episodeCode, watchPath, type Episode, type TitleDetail, type TitleSummary } from '../api';
import { getProgress, isFinished, latestEpisode, resumePosition } from './progress';

export interface PlayTarget {
  label: string;
  /** Short supporting line, for example "34 min left". */
  detail?: string;
  path: string;
  kind: 'watch' | 'resume' | 'next' | 'unavailable';
  episode?: Episode;
  /** Seconds still to watch, used for "Ends at". */
  remainingSeconds?: number;
}

function minutesLeft(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  return `${m} min left`;
}

/** Summary-level target (home hero): no episode list available. */
export function summaryTarget(title: TitleSummary): PlayTarget {
  if (title.kind === 'series') {
    const latest = latestEpisode(title.id);
    if (latest?.episodeId) {
      const resuming = latest.position >= 5 && !isFinished(latest);
      return {
        label: resuming ? 'Resume' : 'Watch Now',
        detail: latest.episodeLabel,
        path: watchPath(title.id, latest.episodeId),
        kind: resuming ? 'resume' : 'watch',
      };
    }
    return { label: 'Watch Now', path: watchPath(title.id), kind: 'watch' };
  }
  const at = resumePosition(title.id);
  const entry = getProgress(title.id);
  if (at > 0 && entry) {
    return { label: 'Resume', detail: minutesLeft(entry.duration - entry.position), path: watchPath(title.id), kind: 'resume' };
  }
  return { label: 'Watch Now', path: watchPath(title.id), kind: 'watch' };
}

/** Detail-level target (title page) with episode awareness. */
export function detailTarget(title: TitleDetail): PlayTarget {
  if (title.kind === 'movie') {
    const runtime = (title.runtimeMinutes ?? 0) * 60;
    if (title.available === false) return { label: 'Not Available Yet', path: '', kind: 'unavailable' };
    const at = resumePosition(title.id);
    const entry = getProgress(title.id);
    if (at > 0 && entry) {
      const remaining = Math.max(0, entry.duration - entry.position);
      return { label: 'Resume', detail: minutesLeft(remaining), path: watchPath(title.id), kind: 'resume', remainingSeconds: remaining };
    }
    return { label: 'Watch Now', path: watchPath(title.id), kind: 'watch', remainingSeconds: runtime };
  }

  const episodes = (title.seasons ?? []).flatMap((s) => s.episodes);
  const playable = episodes.filter((e) => e.available);
  if (playable.length === 0) return { label: 'Not Available Yet', path: '', kind: 'unavailable' };
  const forEpisode = (e: Episode, label: string, kind: PlayTarget['kind'], remaining = e.runtimeSeconds): PlayTarget => ({
    label: `${label} ${episodeCode(e)}`,
    detail: e.name,
    path: watchPath(title.id, e.id),
    kind,
    episode: e,
    remainingSeconds: remaining,
  });

  const latest = latestEpisode(title.id);
  const latestEp = latest && episodes.find((e) => e.id === latest.episodeId);
  if (!latest || !latestEp) return forEpisode(playable[0], 'Play', 'watch');
  if (latest.position >= 5 && !isFinished(latest)) {
    const remaining = Math.max(0, latest.duration - latest.position);
    return { ...forEpisode(latestEp, 'Resume', 'resume', remaining), detail: `${latestEp.name} · ${minutesLeft(remaining)}` };
  }
  const index = episodes.indexOf(latestEp);
  if (isFinished(latest)) {
    const following = episodes.slice(index + 1).find((e) => e.available);
    return following ? forEpisode(following, 'Next Episode', 'next') : forEpisode(playable[0], 'Watch Again', 'watch');
  }
  // Queued at the start (for example after the previous episode ended).
  const previous = index > 0 ? getProgress(title.id, episodes[index - 1].id) : undefined;
  if (previous && isFinished(previous) && latestEp.available) return forEpisode(latestEp, 'Next Episode', 'next');
  return forEpisode(latestEp.available ? latestEp : playable[0], 'Play', 'watch');
}

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** "Ends at 9:42 PM" in the viewer's local time. */
export function endsAt(remainingSeconds: number, now = Date.now()): string {
  return clock.format(now + remainingSeconds * 1000);
}
