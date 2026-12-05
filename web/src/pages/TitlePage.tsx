import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router';

import { api, ApiError, type Episode } from '../api';
import { Artwork } from '../components/Artwork';
import { POSTER_SIZES } from '../components/PosterCard';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { formatRuntime } from '../lib/format';
import { getProgress, isFinished, latestEpisode, resumePosition, subscribeProgress } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

function useProgressVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeProgress(() => setVersion((v) => v + 1)), []);
  return version;
}

function EpisodeItem({ titleId, episode }: { titleId: string; episode: Episode }) {
  const progress = getProgress(titleId, episode.id);
  const percent = progress ? Math.min(100, Math.round((progress.position / progress.duration) * 100)) : 0;
  return (
    <li className="episode">
      <Link
        to={`/watch/${titleId}?episode=${encodeURIComponent(episode.id)}`}
        className="episode__link"
        data-testid="episode-link"
        data-episode-id={episode.id}
      >
        <span className="episode__frame">
          <Artwork image={episode.still} alt="" sizes="(min-width: 768px) 240px, 40vw" className="episode__image" />
          {percent > 0 && (
            <span className="progress-bar" aria-hidden="true">
              <span className="progress-bar__fill" style={{ width: `${percent}%` }} />
            </span>
          )}
        </span>
        <span className="episode__body">
          <span className="episode__name">
            {episode.episode}. {episode.name}
          </span>
          <span className="episode__meta">
            {formatRuntime(episode.runtimeMinutes)}
            {progress && isFinished(progress) ? ' · Watched' : ''}
          </span>
          <span className="episode__synopsis">{episode.synopsis}</span>
        </span>
      </Link>
    </li>
  );
}

export default function TitlePage() {
  const { titleId = '' } = useParams();
  const { data: title, error, loading, reload } = useAsync(() => api.title(titleId), [titleId]);
  const [season, setSeason] = useState<number | undefined>(undefined);
  const seasonId = useId();
  useProgressVersion();
  useDocumentTitle(title?.name);

  useEffect(() => {
    if (!title?.seasons?.length) return;
    const latest = latestEpisode(title.id);
    const fromProgress = title.seasons.find((s) => s.episodes.some((e) => e.id === latest?.episodeId));
    setSeason((fromProgress ?? title.seasons[0]).season);
  }, [title]);

  if (loading && !title) return <Loading />;
  if (error) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <EmptyState title="We could not find that title.">
          <Link to="/browse" className="button button--ghost">
            Browse all titles
          </Link>
        </EmptyState>
      );
    }
    return <ErrorState message={error.message} onRetry={reload} />;
  }
  if (!title) return null;

  let playLabel = 'Play';
  let playPath = `/watch/${title.id}`;
  if (title.kind === 'series') {
    const latest = latestEpisode(title.id);
    if (latest?.episodeId) {
      playPath = `/watch/${title.id}?episode=${encodeURIComponent(latest.episodeId)}`;
      playLabel = latest.position > 5 && !isFinished(latest) ? `Resume ${latest.episodeLabel ?? ''}`.trim() : `Play ${latest.episodeLabel ?? ''}`.trim();
    } else {
      playLabel = 'Play Episode 1';
    }
  } else if (resumePosition(title.id) > 0) {
    playLabel = 'Resume';
  }

  const currentSeason = title.seasons?.find((s) => s.season === season) ?? title.seasons?.[0];
  const facts = [
    String(title.year),
    title.maturityRating,
    title.kind === 'movie'
      ? formatRuntime(title.runtimeMinutes ?? 0)
      : `${title.seasonCount === 1 ? '1 season' : `${title.seasonCount} seasons`}`,
  ];

  return (
    <article className="title-page" data-testid="title-page">
      <div className="title-page__backdrop" aria-hidden="true">
        <Artwork image={title.backdrop} alt="" sizes="100vw" className="title-page__backdrop-image" priority />
      </div>
      <div className="title-page__content">
        <div className="title-page__poster">
          <Artwork image={title.poster} alt={`${title.name} poster`} sizes={POSTER_SIZES} priority />
        </div>
        <div className="title-page__info">
          <h1 className="title-page__name">{title.name}</h1>
          <p className="title-page__facts">{facts.join('  •  ')}</p>
          <ul className="tags" aria-label="Genres">
            {title.genres.map((g) => (
              <li key={g}>
                <Link className="tag" to={`/browse?genre=${encodeURIComponent(g)}`}>
                  {g}
                </Link>
              </li>
            ))}
          </ul>
          <p className="title-page__synopsis">{title.synopsis}</p>
          <div className="hero__actions">
            <Link to={playPath} className="button button--primary button--large" data-testid="play-button">
              <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
                <path d="M8 5v14l11-7z" fill="currentColor" />
              </svg>
              {playLabel}
            </Link>
          </div>
        </div>
      </div>

      {title.seasons && currentSeason && (
        <section className="episodes" aria-labelledby="episodes-heading">
          <div className="episodes__header">
            <h2 id="episodes-heading" className="row__title">
              Episodes
            </h2>
            {title.seasons.length > 1 ? (
              <div className="field field--inline">
                <label htmlFor={seasonId} className="field__label">
                  Season
                </label>
                <select
                  id={seasonId}
                  className="input"
                  value={currentSeason.season}
                  onChange={(event) => setSeason(Number(event.target.value))}
                  data-testid="season-select"
                >
                  {title.seasons.map((s) => (
                    <option key={s.season} value={s.season}>
                      Season {s.season}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span className="episodes__season">Season {currentSeason.season}</span>
            )}
          </div>
          <ol className="episode-list" data-testid="episode-list">
            {currentSeason.episodes.map((episode) => (
              <EpisodeItem key={episode.id} titleId={title.id} episode={episode} />
            ))}
          </ol>
        </section>
      )}
    </article>
  );
}
