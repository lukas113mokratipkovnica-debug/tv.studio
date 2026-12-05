import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { api, episodeCode, watchPath, type FocalPoint, type HomeData, type NewEpisode, type TitleSummary } from '../api';
import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { PosterCard } from '../components/PosterCard';
import { Row, RowItem } from '../components/Row';
import { ProgressLine, Stage } from '../components/Stage';
import { EmptyState, ErrorState } from '../components/Status';
import { formatClock, formatRuntime, LOCALE } from '../lib/format';
import { summaryTarget } from '../lib/playTarget';
import { prefetchPlayback, prefetchWatchChunk } from '../lib/prefetch';
import { continueWatching, removeProgress, subscribeProgress, type ProgressEntry } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

const addedOn = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric' });

function useContinueWatching(): ProgressEntry[] {
  const [entries, setEntries] = useState<ProgressEntry[]>(() => continueWatching());
  useEffect(() => subscribeProgress(() => setEntries(continueWatching())), []);
  return entries;
}

function warmUp(titleId: string, episodeId?: string) {
  prefetchWatchChunk();
  prefetchPlayback(titleId, episodeId);
}

/**
 * The hero's play action is the likeliest next step: once the page is idle, fetch the
 * player code (about 20 kB) and the playback details for it, so Play starts sooner even
 * on touch screens, which have no hover to warm it up. Never on a slow or data-saving
 * connection.
 */
function useIdleWarmUp(titleId: string, episodeId?: string) {
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || /2g/.test(connection?.effectiveType ?? '')) return;
    const run = () => warmUp(titleId, episodeId);
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(run, 1500);
    return () => window.clearTimeout(id);
  }, [titleId, episodeId]);
}

/** Returning viewers: the exact episode and position to pick up from. */
function watchedText(entry: ProgressEntry): string {
  return `${formatClock(entry.position)} of ${formatClock(entry.duration)} watched`;
}

function minutesLeft(entry: ProgressEntry): string {
  return `${Math.max(1, Math.round(Math.max(0, entry.duration - entry.position) / 60))} min left`;
}

function ResumeStage({ entry, focus }: { entry: ProgressEntry; focus?: FocalPoint | null }) {
  const path = watchPath(entry.titleId, entry.episodeId);
  useIdleWarmUp(entry.titleId, entry.episodeId);
  if (entry.upNext) {
    // The previous episode was finished: the next one starts with one action.
    return (
      <Stage
        testId="hero"
        variant="resume"
        landscape={entry.backdrop}
        portrait={null}
        focus={focus}
        kicker="Up next"
        heading={entry.titleName}
        lines={[entry.episodeLabel ?? 'Next episode', 'You finished the previous episode']}
        primary={
          <Link
            to={path}
            className="button button--play button--large"
            data-testid="watch-now"
            data-kind="next"
            onPointerEnter={() => warmUp(entry.titleId, entry.episodeId)}
            onFocus={() => warmUp(entry.titleId, entry.episodeId)}
          >
            <Icon name="play" size={20} />
            Play Next Episode
            {entry.episodeLabel && <span className="button__detail">{entry.episodeLabel.split(' ')[0]}</span>}
          </Link>
        }
        secondary={
          <Link to={`/title/${encodeURIComponent(entry.titleId)}`} className="button button--quiet button--large" data-testid="hero-details">
            Details
          </Link>
        }
      />
    );
  }
  return (
    <Stage
      testId="hero"
      variant="resume"
      landscape={entry.backdrop}
      portrait={null}
      focus={focus}
      kicker="Pick up where you left off"
      heading={entry.titleName}
      lines={[
        entry.episodeLabel ?? 'Film',
        `Stopped at ${formatClock(entry.position)} of ${formatClock(entry.duration)} · ${minutesLeft(entry)}`,
      ]}
      progress={{ fraction: entry.position / entry.duration, text: watchedText(entry) }}
      primary={
        <Link
          to={path}
          className="button button--play button--large"
          data-testid="watch-now"
          data-kind="resume"
          onPointerEnter={() => warmUp(entry.titleId, entry.episodeId)}
          onFocus={() => warmUp(entry.titleId, entry.episodeId)}
        >
          <Icon name="play" size={20} />
          Resume
          <span className="button__detail">{entry.episodeLabel ? `${entry.episodeLabel.split(' ')[0]} · ` : ''}{formatClock(entry.position)}</span>
        </Link>
      }
      secondary={
        <Link to={`/title/${encodeURIComponent(entry.titleId)}`} className="button button--quiet button--large" data-testid="hero-details">
          Details
        </Link>
      }
    />
  );
}

/** New viewers: one featured title and a way into the catalog. */
function FeatureStage({ title }: { title: TitleSummary }) {
  const target = summaryTarget(title);
  useIdleWarmUp(title.id, /[?&]episode=([^&]+)/.exec(target.path)?.[1]);
  const details = [
    String(title.year),
    title.kind === 'movie' ? formatRuntime(title.runtimeMinutes ?? 0) : title.seasonCount === 1 ? '1 season' : `${title.seasonCount ?? 0} seasons`,
    title.genres.slice(0, 2).join(', '),
    title.maturityRating,
  ].filter(Boolean);
  return (
    <Stage
      testId="hero"
      variant="feature"
      landscape={title.backdrop}
      // Posters usually carry their own title text, which would collide with the heading;
      // phones get a portrait crop of the backdrop instead (the poster only when there is none).
      portrait={title.backdrop ? null : title.poster}
      focus={title.backdrop ? title.backdropFocus : null}
      kicker={title.kind === 'movie' ? 'Featured film' : 'Featured series'}
      heading={title.name}
      lines={[details.join(' · ')]}
      synopsis={title.synopsis}
      primary={
        <Link
          to={target.path}
          className="button button--play button--large"
          data-testid="watch-now"
          data-kind={target.kind}
          onPointerEnter={() => warmUp(title.id)}
          onFocus={() => warmUp(title.id)}
        >
          <Icon name="play" size={20} />
          {target.label}
        </Link>
      }
      secondary={
        <Link to={`/title/${encodeURIComponent(title.id)}`} className="button button--quiet button--large" data-testid="hero-details">
          Details
        </Link>
      }
      footer={
        <p className="stage__browse" data-testid="browse-path">
          <span>Or browse</span> <Link to="/browse?type=movie">all films</Link> <span>and</span>{' '}
          <Link to="/browse?type=series">all series</Link>
        </p>
      }
    />
  );
}

function ResumeCard({ entry }: { entry: ProgressEntry }) {
  return (
    <div className="still-card still-card--resume" data-testid="continue-card" data-title-id={entry.titleId}>
      <Link
        to={watchPath(entry.titleId, entry.episodeId)}
        className="still-card__link"
        data-row-item=""
        aria-label={
          entry.upNext
            ? `Play next episode of ${entry.titleName}${entry.episodeLabel ? `, ${entry.episodeLabel}` : ''}`
            : `Resume ${entry.titleName}${entry.episodeLabel ? `, ${entry.episodeLabel}` : ''} at ${formatClock(entry.position)}`
        }
        onPointerEnter={() => warmUp(entry.titleId, entry.episodeId)}
        onFocus={() => warmUp(entry.titleId, entry.episodeId)}
      >
        <span className="still-card__frame">
          <Artwork image={entry.backdrop} alt="" sizes="(min-width: 768px) 320px, 72vw" fallbackLabel={entry.titleName} />
          {!entry.upNext && <ProgressLine fraction={entry.position / entry.duration} text={watchedText(entry)} />}
        </span>
        <span className="still-card__kicker">{entry.upNext ? 'Up next' : entry.episodeLabel ? entry.episodeLabel.split(' ')[0] : 'Film'}</span>
        <span className="still-card__name">{entry.titleName}</span>
        {entry.episodeLabel && <span className="still-card__episode">{entry.episodeLabel.split(' ').slice(1).join(' ')}</span>}
        <span className="still-card__meta">
          {entry.upNext ? `${entry.episodeLabel?.split(' ')[0] ?? 'Next episode'} · Not started` : `${formatClock(entry.position)} · ${minutesLeft(entry)}`}
        </span>
      </Link>
      <button
        type="button"
        className="still-card__remove"
        aria-label={`Remove ${entry.titleName} from Continue Watching`}
        onClick={() => removeProgress(entry.titleId, entry.episodeId)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function EpisodeCard({ episode }: { episode: NewEpisode }) {
  return (
    <div className="still-card" data-testid="new-episode-card" data-episode-id={episode.id}>
      <Link
        to={watchPath(episode.titleId, episode.id)}
        className="still-card__link"
        data-row-item=""
        aria-label={`Play ${episode.titleName}, ${episodeCode(episode)} ${episode.name}`}
        onPointerEnter={() => warmUp(episode.titleId, episode.id)}
        onFocus={() => warmUp(episode.titleId, episode.id)}
      >
        <span className="still-card__frame">
          <Artwork image={episode.still} alt="" sizes="(min-width: 768px) 320px, 72vw" fallbackLabel={episode.titleName} />
        </span>
        <span className="still-card__kicker">{episode.titleName}</span>
        <span className="still-card__name">
          {episodeCode(episode)} · {episode.name}
        </span>
        <span className="still-card__meta">
          Added {addedOn.format(episode.publishedAt)} · {formatRuntime(episode.runtimeMinutes)}
        </span>
      </Link>
    </div>
  );
}

function HomeSkeleton({ resume }: { resume?: ProgressEntry }) {
  return (
    <div className="home">
      {resume ? <ResumeStage entry={resume} /> : <div className="stage stage--skeleton" aria-hidden="true" />}
      <div className="home__shelves" aria-busy="true" role="status" aria-label="Loading films and series">
        {[0, 1].map((r) => (
          <div key={r} className="row row--poster">
            <div className="skeleton skeleton--heading" />
            <div className="row__track">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="row__item">
                  <div className="skeleton skeleton--poster" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The focal point of a title's backdrop, when the home data includes the title. */
function focusFor(data: HomeData, titleId: string): FocalPoint | null {
  const all = [data.featured, ...data.recentlyAdded, ...data.rows.flatMap((row) => row.titles)];
  return all.find((title) => title?.id === titleId)?.backdropFocus ?? null;
}

export default function HomePage() {
  useDocumentTitle(undefined);
  const { data, error, loading, reload } = useAsync(() => api.home(), []);
  const resume = useContinueWatching();

  const [current, ...earlier] = resume;
  // A returning viewer's hero comes from this device alone: it shows (and its Resume works)
  // at once, without waiting for the catalog.
  if (loading && !data) return <HomeSkeleton resume={current} />;
  if (error && !data) {
    return (
      <div className="home">
        {current && <ResumeStage entry={current} />}
        <div className="page"><ErrorState message={error.message} onRetry={reload} /></div>
      </div>
    );
  }
  if (!data) return null;

  const hasTitles = data.rows.some((row) => row.titles.length > 0);
  return (
    <div className="home">
      {current ? <ResumeStage entry={current} focus={focusFor(data, current.titleId)} /> : data.featured && <FeatureStage title={data.featured} />}
      <div className={`home__shelves${current || data.featured ? '' : ' home__shelves--bare'}`}>
        {earlier.length > 0 && (
          <Row id="continue-watching" title="Continue Watching" variant="landscape">
            {earlier.map((entry) => (
              <RowItem key={`${entry.titleId}:${entry.episodeId ?? ''}`}>
                <ResumeCard entry={entry} />
              </RowItem>
            ))}
          </Row>
        )}
        {data.recentlyAdded.length > 0 && (
          <Row id="recently-added" title="Recently Added" kicker="New in the library">
            {data.recentlyAdded.map((title, index) => (
              <RowItem key={title.id}>
                <PosterCard title={title} priority={index < 2 && !current && !data.featured} />
              </RowItem>
            ))}
          </Row>
        )}
        {data.newEpisodes.length > 0 && (
          <Row id="new-episodes" title="New Episodes" kicker="Just released" variant="landscape">
            {data.newEpisodes.map((episode) => (
              <RowItem key={episode.id}>
                <EpisodeCard episode={episode} />
              </RowItem>
            ))}
          </Row>
        )}
        {data.rows
          .filter((row) => row.titles.length > 0)
          .map((row) => (
            <Row
              key={row.id}
              id={row.id}
              title={row.name}
              kicker="The collection"
              action={
                <Link className="row__see-all" to={`/browse?type=${row.id === 'films' ? 'movie' : 'series'}`}>
                  See all {row.name.toLowerCase()}
                </Link>
              }
            >
              {row.titles.map((title) => (
                <RowItem key={title.id}>
                  <PosterCard title={title} />
                </RowItem>
              ))}
            </Row>
          ))}
        {!hasTitles && (
          <EmptyState title="The library is empty.">
            <p className="muted">Nothing has been published yet. Check back soon.</p>
          </EmptyState>
        )}
      </div>
    </div>
  );
}
