import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router';

import { api, ApiError, watchPath, type Episode, type TitleDetail } from '../api';
import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { POSTER_SIZES } from '../components/PosterCard';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { formatRuntime } from '../lib/format';
import { detailTarget, endsAt } from '../lib/playTarget';
import { getProgress, isFinished, latestEpisode, subscribeProgress } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

function useProgressVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeProgress(() => setVersion((v) => v + 1)), []);
  return version;
}

function EpisodeCard({ titleId, episode, isTarget }: { titleId: string; episode: Episode; isTarget: boolean }) {
  const progress = getProgress(titleId, episode.id);
  const finished = progress && isFinished(progress);
  const percent = progress && progress.duration > 0 ? Math.min(100, Math.round((progress.position / progress.duration) * 100)) : 0;
  const body = (
    <>
      <span className="episode-card__frame">
        <Artwork image={episode.still} alt="" sizes="(min-width: 1024px) 300px, (min-width: 640px) 45vw, 92vw" className="episode-card__image" fallbackLabel={`Episode ${episode.episode}`} />
        <span className="badge-overlay">E{episode.episode}</span>
        <span className="duration-chip">{episode.available ? formatRuntime(episode.runtimeMinutes) : 'Coming soon'}</span>
        {episode.available && (
          <span className="episode-card__play" aria-hidden="true">
            <Icon name="play" size={22} />
          </span>
        )}
        {percent > 0 && !finished && (
          <span className="progress-bar" aria-hidden="true">
            <span className="progress-bar__fill" style={{ width: `${percent}%` }} />
          </span>
        )}
      </span>
      <span className="episode-card__body">
        <span className="episode-card__name">
          {episode.episode}. {episode.name}
          {finished && (
            <span className="watched-tag">
              <Icon name="check" size={14} /> Watched
            </span>
          )}
          {isTarget && !finished && <span className="watched-tag watched-tag--next">{percent > 0 ? 'In progress' : 'Up next'}</span>}
        </span>
        <span className="episode-card__synopsis">{episode.synopsis}</span>
      </span>
    </>
  );
  return (
    <li className="episode-card-item">
      {episode.available ? (
        <Link to={watchPath(titleId, episode.id)} className="episode-card" data-testid="episode-link" data-episode-id={episode.id}>
          {body}
        </Link>
      ) : (
        <div className="episode-card is-unavailable" aria-disabled="true" data-testid="episode-unavailable" data-episode-id={episode.id}>
          {body}
        </div>
      )}
    </li>
  );
}

function Synopsis({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 220;
  return (
    <div className="synopsis">
      <p className={`synopsis__text${long && !open ? ' is-clamped' : ''}`}>{text}</p>
      {long && (
        <button type="button" className="link-button" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Show Less' : 'Read More'}
        </button>
      )}
    </div>
  );
}

function Episodes({ title, targetId }: { title: TitleDetail; targetId?: string }) {
  const [season, setSeason] = useState<number | undefined>(undefined);
  const [order, setOrder] = useState<'oldest' | 'newest'>('oldest');
  const seasonId = useId();

  useEffect(() => {
    if (!title.seasons?.length) return;
    const latest = latestEpisode(title.id);
    const fromProgress = title.seasons.find((s) => s.episodes.some((e) => e.id === latest?.episodeId));
    setSeason((fromProgress ?? title.seasons[0]).season);
  }, [title]);

  const current = title.seasons?.find((s) => s.season === season) ?? title.seasons?.[0];
  if (!title.seasons || !current) return null;
  const list = order === 'oldest' ? current.episodes : [...current.episodes].reverse();
  return (
    <section className="episodes" aria-labelledby="episodes-heading">
      <div className="episodes__header">
        <h2 id="episodes-heading" className="section-title">
          Episodes
        </h2>
        <div className="episodes__tools">
          {title.seasons.length > 1 ? (
            <div className="select-wrap">
              <label htmlFor={seasonId} className="visually-hidden">
                Season
              </label>
              <select id={seasonId} className="input input--pill" value={current.season} onChange={(event) => setSeason(Number(event.target.value))} data-testid="season-select">
                {title.seasons.map((s) => (
                  <option key={s.season} value={s.season}>
                    Season {s.season} ({s.episodes.length} episodes)
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="chip">Season {current.season}</span>
          )}
          <div className="segmented segmented--small" role="group" aria-label="Episode order">
            {(['oldest', 'newest'] as const).map((o) => (
              <button key={o} type="button" className={`segmented__option${order === o ? ' is-selected' : ''}`} aria-pressed={order === o} onClick={() => setOrder(o)}>
                {o === 'oldest' ? 'Oldest' : 'Newest'}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ol className="episode-grid" data-testid="episode-list">
        {list.map((episode) => (
          <EpisodeCard key={episode.id} titleId={title.id} episode={episode} isTarget={episode.id === targetId} />
        ))}
      </ol>
    </section>
  );
}

export default function TitlePage() {
  const { titleId = '' } = useParams();
  const { data: title, error, loading, reload } = useAsync(() => api.title(titleId), [titleId]);
  useProgressVersion();
  useDocumentTitle(title?.name);

  if (loading && !title) return <Loading />;
  if (error) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <div className="page">
          <EmptyState title="We could not find that title.">
            <p className="muted">It may have been removed or the link is incomplete.</p>
            <div className="actions">
              <Link to="/search" className="button button--primary">
                Search Titles
              </Link>
              <Link to="/" className="button button--ghost">
                Go Home
              </Link>
            </div>
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="page">
        <ErrorState message={error.message} onRetry={reload} />
      </div>
    );
  }
  if (!title) return null;

  const target = detailTarget(title);
  const runtimeText =
    title.kind === 'movie'
      ? formatRuntime(title.runtimeMinutes ?? 0)
      : `${title.seasonCount === 1 ? '1 season' : `${title.seasonCount} seasons`} · ${title.episodeCount ?? 0} episodes`;

  return (
    <article className="title-page" data-testid="title-page">
      <div className="title-page__backdrop" aria-hidden="true">
        <Artwork image={title.backdrop} alt="" sizes="100vw" className="title-page__backdrop-image" priority />
      </div>
      <div className="title-page__content">
        <div className="title-page__poster">
          <Artwork image={title.poster} alt={`${title.name} poster`} sizes={POSTER_SIZES} shape="poster" fallbackLabel={title.name} priority />
        </div>
        <div className="title-page__info">
          <p className="eyebrow">{title.kind === 'movie' ? 'Movie' : 'TV show'}</p>
          <h1 className="title-page__name">{title.name}</h1>
          <p className="meta-row">
            <span className="rating-badge">{title.maturityRating}</span>
            <span>{title.year}</span>
            <span>{runtimeText}</span>
          </p>
          <ul className="tags" aria-label="Genres">
            {title.genres.map((g) => (
              <li key={g}>
                <Link className="tag" to={`/browse?genre=${encodeURIComponent(g)}`}>
                  {g}
                </Link>
              </li>
            ))}
          </ul>
          <div className="actions">
            {target.kind === 'unavailable' ? (
              <button type="button" className="button button--large" disabled data-testid="play-button">
                {target.label}
              </button>
            ) : (
              <Link to={target.path} className="button button--primary button--large" data-testid="play-button" data-kind={target.kind}>
                <Icon name={target.kind === 'next' ? 'next' : 'play'} size={20} />
                {target.label}
              </Link>
            )}
          </div>
          {target.detail && target.kind !== 'unavailable' && <p className="muted small play-detail">{target.detail}</p>}
          <Synopsis text={title.synopsis} />
          {target.remainingSeconds !== undefined && target.remainingSeconds > 0 && (
            <dl className="info-card" data-testid="info-card">
              <div>
                <dt>{title.kind === 'movie' ? 'Runtime' : 'Episode runtime'}</dt>
                <dd>{formatRuntime(Math.max(1, Math.round((target.episode?.runtimeSeconds ?? (title.runtimeMinutes ?? 0) * 60) / 60)))}</dd>
              </div>
              <div>
                <dt>{target.kind === 'resume' ? 'If you resume now' : 'If you start now'}</dt>
                <dd>Ends at {endsAt(target.remainingSeconds)}</dd>
              </div>
            </dl>
          )}
        </div>
      </div>

      <Episodes title={title} targetId={target.episode?.id} />
    </article>
  );
}
