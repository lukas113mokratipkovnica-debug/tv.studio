import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router';

import { api, ApiError, watchPath, type Episode, type FilmCredits, type TitleDetail } from '../api';
import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { POSTER_SIZES } from '../components/PosterCard';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { formatRuntime, seriesExtent } from '../lib/format';
import { detailTarget } from '../lib/playTarget';
import { prefetchPlayback, prefetchWatchChunk } from '../lib/prefetch';
import { getProgress, isFinished, latestEpisode, subscribeProgress } from '../lib/progress';
import { useReveal } from '../lib/reveal';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

function useProgressVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeProgress(() => setVersion((v) => v + 1)), []);
  return version;
}

function EpisodeCard({ titleId, episode, isTarget }: { titleId: string; episode: Episode; isTarget: boolean }) {
  const progress = getProgress(titleId, episode.id);
  const finished = progress && isFinished(progress);
  const fraction = progress && progress.duration > 0 ? Math.min(1, progress.position / progress.duration) : 0;
  const percent = Math.round(fraction * 100);
  const state = finished ? 'Watched' : isTarget ? (percent > 0 ? 'In progress' : 'Up next') : '';
  const body = (
    <>
      <span className="episode-row__still">
        <Artwork image={episode.still} alt="" sizes="(min-width: 900px) 220px, 34vw" fallbackLabel={`Episode ${episode.episode}`} />
        {fraction > 0 && !finished && (
          <span className="progress-line" aria-hidden="true" style={{ '--progress': fraction.toFixed(4) } as CSSProperties}>
            <span className="progress-line__fill" />
          </span>
        )}
      </span>
      <span className="episode-row__text">
        <span className="episode-row__title">
          <span className="episode-row__num">{episode.episode}.</span> <span className="episode-row__name">{episode.name}</span>
        </span>
        <span className="episode-row__meta">
          {episode.available ? formatRuntime(episode.runtimeMinutes) : 'Not available yet'}
          {state && (
            <span className={`episode-row__state${finished ? '' : ' is-next'}`}>
              {finished && <Icon name="check" size={14} />} {state}
            </span>
          )}
        </span>
        <span className="episode-row__synopsis">{episode.synopsis}</span>
      </span>
    </>
  );
  return (
    <li className="episode-row-item">
      {episode.available ? (
        <Link
          to={watchPath(titleId, episode.id)}
          className={`episode-row${isTarget ? ' is-target' : ''}`}
          data-testid="episode-link"
          data-episode-id={episode.id}
          onPointerEnter={() => prefetchPlayback(titleId, episode.id)}
        >
          {body}
        </Link>
      ) : (
        <div className="episode-row is-unavailable" aria-disabled="true" data-testid="episode-unavailable" data-episode-id={episode.id}>
          {body}
        </div>
      )}
    </li>
  );
}

/**
 * The synopsis is clamped to four lines; "Read More" appears only when the clamp actually
 * hides text at the current width and font size (measured, not guessed from length).
 */
function Synopsis({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const measure = () => setTruncated(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    // Web fonts can change line breaks after the first measurement.
    void document.fonts?.ready.then(measure);
    return () => observer?.disconnect();
  }, [text, open]);
  const textId = useId();
  return (
    <div className="synopsis">
      <p ref={ref} id={textId} className={`synopsis__text${open ? '' : ' is-clamped'}`} data-testid="synopsis">
        {text}
      </p>
      {(truncated || open) && (
        <button
          type="button"
          className="link-button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={textId}
          data-testid="synopsis-toggle"
        >
          {open ? 'Show Less' : 'Read More'}
        </button>
      )}
    </div>
  );
}

function Episodes({ title, targetId }: { title: TitleDetail; targetId?: string }) {
  const [season, setSeason] = useState<number | undefined>(undefined);
  const seasonId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  useReveal(sectionRef);

  useEffect(() => {
    if (!title.seasons?.length) return;
    const latest = latestEpisode(title.id);
    const fromProgress = title.seasons.find((s) => s.episodes.some((e) => e.id === latest?.episodeId));
    setSeason((fromProgress ?? title.seasons[0]).season);
  }, [title]);

  const current = title.seasons?.find((s) => s.season === season) ?? title.seasons?.[0];
  if (!title.seasons || !current) return null;
  const list = current.episodes;
  return (
    <section ref={sectionRef} className="episodes" aria-labelledby="episodes-heading">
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
              <select id={seasonId} className="input" value={current.season} onChange={(event) => setSeason(Number(event.target.value))} data-testid="season-select">
                {title.seasons.map((s) => (
                  <option key={s.season} value={s.season}>
                    Season {s.season} ({s.episodes.length} episodes)
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="episodes__season">Season {current.season}</span>
          )}
        </div>
      </div>
      <ol className="episode-list" data-testid="episode-list">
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
  // Series size from the episode list on this page (the Owner preview includes drafts),
  // falling back to the summary counts.
  const listed = title.seasons ?? [];
  const listedEpisodes = listed.flatMap((s) => s.episodes);
  const series =
    title.kind === 'series'
      ? listed.length > 0
        ? seriesExtent(listed.length, listedEpisodes.length, listedEpisodes.filter((e) => e.available).length)
        : seriesExtent(title.seasonCount ?? 0, title.episodeCount ?? 0, title.playableEpisodeCount)
      : null;
  const facts = [
    title.kind === 'movie' ? 'Film' : 'Series',
    String(title.year),
    series ? series.extent : formatRuntime(title.runtimeMinutes ?? 0),
    title.maturityRating,
  ].filter(Boolean);
  const warm = () => {
    if (target.kind === 'unavailable') return;
    prefetchWatchChunk();
    prefetchPlayback(title.id, target.episode?.id);
  };

  return (
    <article className="title-page" data-testid="title-page">
      <PlaybackWarmup titleId={title.id} episodeId={target.episode?.id} enabled={target.kind !== 'unavailable'} />
      <div
        className="title-page__art"
        aria-hidden="true"
        style={title.backdrop && title.backdropFocus ? ({ '--focus-x': `${title.backdropFocus.x}%`, '--focus-y': `${title.backdropFocus.y}%` } as CSSProperties) : undefined}
      >
        <picture>
          {title.backdrop || title.poster ? (
            <img
              src={(title.backdrop ?? title.poster)!.src}
              srcSet={(title.backdrop ?? title.poster)!.srcSet || undefined}
              sizes="100vw"
              width={(title.backdrop ?? title.poster)!.width}
              height={(title.backdrop ?? title.poster)!.height}
              alt=""
              fetchPriority="high"
              decoding="async"
              className="title-page__art-image"
            />
          ) : (
            <span className="stage__blank" />
          )}
        </picture>
      </div>
      <div className="title-page__content">
        <div className="title-page__poster">
          <Artwork image={title.poster} alt={`${title.name} poster`} sizes={POSTER_SIZES} shape="poster" fallbackLabel={title.name} />
        </div>
        <div className="title-page__info">
          <p className="kicker">{title.kind === 'movie' ? 'Film' : 'Series'}</p>
          <h1 className="title-page__name">{title.name}</h1>
          <p className="title-page__facts" data-testid="title-facts">
            {facts.join(' · ')}
          </p>
          {series?.note && (
            <p className="title-page__availability" data-testid="title-availability">
              {series.note}
            </p>
          )}
          <div className="title-actions" data-testid="title-actions" data-bottom-dock>
            {target.kind === 'unavailable' ? (
              <button type="button" className="button button--large" disabled data-testid="play-button">
                {target.label}
              </button>
            ) : (
              <Link
                to={target.path}
                className="button button--play button--large"
                data-testid="play-button"
                data-kind={target.kind}
                onPointerEnter={warm}
                onFocus={warm}
              >
                <Icon name={target.kind === 'next' ? 'next' : 'play'} size={20} />
                <span className="button__label">{target.label}</span>
                {target.detail && <span className="button__detail" data-testid="play-detail">{target.detail}</span>}
              </Link>
            )}
          </div>
          <Synopsis text={title.synopsis} />
          {title.genres.length > 0 && (
            <ul className="genre-list" aria-label="Genres">
              {title.genres.map((g) => (
                <li key={g}>
                  <Link className="genre-link" to={`/browse?genre=${encodeURIComponent(g)}`}>
                    {g}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Episodes title={title} targetId={target.episode?.id} />
      {title.credits && <FilmCreditsSection credits={title.credits} />}
    </article>
  );
}

/** The film's own credits and licence, apart from the MILF Studios footer credits. */
function FilmCreditsSection({ credits }: { credits: FilmCredits }) {
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
  return (
    <section className="film-credits" aria-labelledby="film-credits-heading" data-testid="film-credits">
      <h2 id="film-credits-heading" className="film-credits__heading">
        {credits.heading ?? 'Film credits'}
      </h2>
      {credits.lines && credits.lines.length > 0 && (
        <ul className="film-credits__lines">
          {credits.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {credits.attribution && <p className="film-credits__attribution">{credits.attribution}</p>}
      {credits.license && (
        <p className="film-credits__meta">
          License: {link(credits.license.url, credits.license.name)}
          {credits.licenseInfoUrl && <> · {link(credits.licenseInfoUrl, 'License and attribution terms')}</>}
          {credits.source?.page && <> · Source: {link(credits.source.page, credits.source.name ?? 'Official download')}</>}
        </p>
      )}
      {credits.notes?.map((note) => (
        <p className="film-credits__note" key={note}>
          {note}
        </p>
      ))}
    </section>
  );
}

/** Once the page has settled, fetch what "Play" needs so the video starts sooner. */
function PlaybackWarmup({ titleId, episodeId, enabled }: { titleId: string; episodeId?: string; enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    const start = () => {
      prefetchWatchChunk();
      prefetchPlayback(titleId, episodeId);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(start, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(start, 400);
    return () => window.clearTimeout(id);
  }, [titleId, episodeId, enabled]);
  return null;
}
