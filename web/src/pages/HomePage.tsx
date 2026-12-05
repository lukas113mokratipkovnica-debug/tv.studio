import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { api, type TitleSummary } from '../api';
import { Artwork } from '../components/Artwork';
import { PosterCard } from '../components/PosterCard';
import { Row, RowItem } from '../components/Row';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { formatRuntime } from '../lib/format';
import { continueWatching, subscribeProgress, type ProgressEntry } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

function watchPath(entry: { titleId: string; episodeId?: string }): string {
  return entry.episodeId
    ? `/watch/${entry.titleId}?episode=${encodeURIComponent(entry.episodeId)}`
    : `/watch/${entry.titleId}`;
}

function Hero({ title }: { title: TitleSummary }) {
  const details = [
    String(title.year),
    title.maturityRating,
    title.kind === 'movie' ? formatRuntime(title.runtimeMinutes ?? 0) : `${title.episodeCount ?? 0} episodes`,
    title.genres.join(' · '),
  ].filter(Boolean);
  return (
    <section className="hero" aria-labelledby="hero-title" data-testid="hero">
      <div className="hero__media">
        <Artwork image={title.backdrop} alt="" sizes="100vw" className="hero__image" priority />
      </div>
      <div className="hero__content">
        <p className="hero__eyebrow">Featured {title.kind === 'movie' ? 'movie' : 'series'}</p>
        <h1 className="hero__title" id="hero-title">
          {title.name}
        </h1>
        <p className="hero__meta">{details.join('  •  ')}</p>
        <p className="hero__synopsis">{title.synopsis}</p>
        <div className="hero__actions">
          <Link to={`/watch/${title.id}`} className="button button--primary button--large" data-testid="watch-now">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
              <path d="M8 5v14l11-7z" fill="currentColor" />
            </svg>
            Watch Now
          </Link>
          <Link to={`/title/${title.id}`} className="button button--ghost button--large">
            More Info
          </Link>
        </div>
      </div>
    </section>
  );
}

function ContinueWatchingRow() {
  const [entries, setEntries] = useState<ProgressEntry[]>(() => continueWatching());
  useEffect(() => subscribeProgress(() => setEntries(continueWatching())), []);
  if (entries.length === 0) return null;
  return (
    <Row id="continue-watching" title="Continue Watching">
      {entries.map((entry) => {
        const percent = Math.min(100, Math.round((entry.position / entry.duration) * 100));
        return (
          <RowItem key={`${entry.titleId}:${entry.episodeId ?? ''}`}>
            <Link to={watchPath(entry)} className="resume-card" data-testid="continue-card" data-title-id={entry.titleId}>
              <span className="resume-card__frame">
                <Artwork image={entry.backdrop} alt="" sizes="(min-width: 768px) 320px, 70vw" className="resume-card__image" />
                <span className="resume-card__play" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="28" height="28">
                    <path d="M8 5v14l11-7z" fill="currentColor" />
                  </svg>
                </span>
                <span
                  className="progress-bar"
                  role="progressbar"
                  aria-label="Watched"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <span className="progress-bar__fill" style={{ width: `${percent}%` }} />
                </span>
              </span>
              <span className="resume-card__name">{entry.titleName}</span>
              {entry.episodeLabel && <span className="resume-card__meta">{entry.episodeLabel}</span>}
            </Link>
          </RowItem>
        );
      })}
    </Row>
  );
}

export default function HomePage() {
  useDocumentTitle(undefined);
  const { data, error, loading, reload } = useAsync(() => api.home(), []);

  if (loading && !data) return <Loading label="Loading movies and TV shows…" />;
  if (error && !data) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return null;

  const hasTitles = data.rows.some((row) => row.titles.length > 0);
  return (
    <div className="home">
      {data.featured && <Hero title={data.featured} />}
      <div className="home__rows">
        <ContinueWatchingRow />
        {data.rows
          .filter((row) => row.titles.length > 0)
          .map((row) => (
            <Row key={row.id} id={row.id} title={row.name}>
              {row.titles.map((title) => (
                <RowItem key={title.id}>
                  <PosterCard title={title} />
                </RowItem>
              ))}
            </Row>
          ))}
        {!hasTitles && (
          <EmptyState title="The library is empty.">
            <p>Run the bootstrap script to add the demo titles, or import your first movie.</p>
          </EmptyState>
        )}
      </div>
    </div>
  );
}
