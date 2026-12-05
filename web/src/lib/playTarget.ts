// Decides what the primary "Watch" action does for a title, from local progress.
import { episodeCode, watchPath, type Episode, type TitleDetail, type TitleSummary } from '../api';
import { formatClock, formatRuntime } from './format';
import { getProgress, isFinished, latestEpisode, resumePosition } from './progress';

export interface PlayTarget {
  label: string;
  /** Short supporting line, for example "S1:E2 · The Relay Tower · 34 min left". */
  detail?: string;
  path: string;
  kind: 'watch' | 'resume' | 'next' | 'unavailable';
  episode?: Episode;
  /** Resume position in seconds, when resuming. */
  position?: number;
}

function minutesLeft(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  return `${m} min left`;
}

/** "at 12:34 · 27 min left" for a resume point. */
function resumeDetail(position: number, duration: number): string {
  return `From ${formatClock(position)} · ${minutesLeft(duration - position)}`;
}

/** Summary-level target (home hero): no episode list available. */
export function summaryTarget(title: TitleSummary): PlayTarget {
  if (title.kind === 'series') {
    const latest = latestEpisode(title.id);
    if (latest?.episodeId && latest.upNext) {
      // Queued when the previous episode finished: one action starts it.
      return { label: 'Play Next Episode', detail: latest.episodeLabel, path: watchPath(title.id, latest.episodeId), kind: 'next' };
    }
    if (latest?.episodeId && latest.position >= 5 && !isFinished(latest)) {
      return {
        label: 'Resume',
        detail: [latest.episodeLabel, resumeDetail(latest.position, latest.duration)].filter(Boolean).join(' · '),
        path: watchPath(title.id, latest.episodeId),
        kind: 'resume',
        position: latest.position,
      };
    }
    if (latest?.episodeId && isFinished(latest)) {
      // Finished, and no next episode can be played yet.
      return { label: 'Watch Again', detail: 'Season 1, Episode 1', path: watchPath(title.id), kind: 'watch' };
    }
    if (latest?.episodeId) {
      return { label: 'Play', detail: latest.episodeLabel, path: watchPath(title.id, latest.episodeId), kind: 'watch' };
    }
    return { label: 'Start Series', detail: 'Season 1, Episode 1', path: watchPath(title.id), kind: 'watch' };
  }
  const at = resumePosition(title.id);
  const entry = getProgress(title.id);
  if (at > 0 && entry) {
    return { label: 'Resume', detail: resumeDetail(entry.position, entry.duration), path: watchPath(title.id), kind: 'resume', position: at };
  }
  return { label: 'Watch Now', path: watchPath(title.id), kind: 'watch' };
}

/** Detail-level target (title page) with episode awareness. */
export function detailTarget(title: TitleDetail): PlayTarget {
  if (title.kind === 'movie') {
    if (title.available === false) return { label: 'Not Available Yet', path: '', kind: 'unavailable' };
    const at = resumePosition(title.id);
    const entry = getProgress(title.id);
    if (at > 0 && entry) {
      return { label: 'Resume', detail: resumeDetail(entry.position, entry.duration), path: watchPath(title.id), kind: 'resume', position: at };
    }
    return { label: 'Watch Now', detail: title.runtimeMinutes ? formatRuntime(title.runtimeMinutes) : undefined, path: watchPath(title.id), kind: 'watch' };
  }

  const episodes = (title.seasons ?? []).flatMap((s) => s.episodes);
  const playable = episodes.filter((e) => e.available);
  if (playable.length === 0) return { label: 'Not Available Yet', path: '', kind: 'unavailable' };
  const forEpisode = (e: Episode, label: string, kind: PlayTarget['kind'], detail?: string): PlayTarget => ({
    label,
    // The label already names the episode code, except for "Play Next Episode".
    detail: detail ?? (label.includes(episodeCode(e)) ? e.name : `${episodeCode(e)} · ${e.name}`),
    path: watchPath(title.id, e.id),
    kind,
    episode: e,
  });

  const latest = latestEpisode(title.id);
  const latestEp = latest && episodes.find((e) => e.id === latest.episodeId);
  if (!latest || !latestEp) return forEpisode(playable[0], `Play ${episodeCode(playable[0])}`, 'watch');
  if (latest.position >= 5 && !isFinished(latest)) {
    return {
      ...forEpisode(latestEp, `Resume ${episodeCode(latestEp)}`, 'resume', `${latestEp.name} · ${resumeDetail(latest.position, latest.duration)}`),
      position: latest.position,
    };
  }
  const index = episodes.indexOf(latestEp);
  if (latest.upNext && latestEp.available) return forEpisode(latestEp, 'Play Next Episode', 'next');
  if (isFinished(latest)) {
    const following = episodes.slice(index + 1).find((e) => e.available);
    return following
      ? forEpisode(following, 'Play Next Episode', 'next')
      : forEpisode(playable[0], `Watch Again from ${episodeCode(playable[0])}`, 'watch');
  }
  // Queued at the start (for example after the previous episode ended).
  const previous = index > 0 ? getProgress(title.id, episodes[index - 1].id) : undefined;
  if (previous && isFinished(previous) && latestEp.available) return forEpisode(latestEp, 'Play Next Episode', 'next');
  const start = latestEp.available ? latestEp : playable[0];
  return forEpisode(start, `Play ${episodeCode(start)}`, 'watch');
}
