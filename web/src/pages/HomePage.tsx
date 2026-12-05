import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { api, watchPath, type TitleSummary } from '../api';
import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { PosterCard } from '../components/PosterCard';
import { Row, RowItem } from '../components/Row';
import { EmptyState, ErrorState } from '../components/Status';
import { formatClock, formatRuntime } from '../lib/format';
import { summaryTarget } from '../lib/playTarget';
import { continueWatching, removeProgress, subscribeProgress, type ProgressEntry } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

function useProgressVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeProgress(() => setVersion((v) => v + 1)), []);
  return version;
}

function Hero({ title }: { title: TitleSummary }) {
  useProgressVersion();
  const target = summaryTarget(title);
  const details = [
    String(title.year),
    title.kind === 'movie' ? formatRuntime(title.runtimeMinutes ?? 0) : `${title.seasonCount === 1 ? '1 season' : `${title.seasonCount ?? 0} seasons`}`,
    title.genres.slice(0, 3).join(' · '),
  ].filter(Boolean);
  return (
    <section className="hero" aria-labelledby="hero-title" data-testid="hero">
      <div className="hero__media">
        <Artwork image={title.backdrop} alt="" sizes="100vw" className="hero__image" shape="landscape" priority />
      </div>
      <div className="hero__content">
        <p className="eyebrow">Featured {title.kind === 'movie' ? 'movie' : 'series'}</p>
        <h1 className="hero__title" id="hero-title">
          {title.name}
        </h1>
        <p className="meta-row">
          <span className="rating-badge">{title.maturityRating}</span>
          {details.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </p>
        <p className="hero__synopsis">{title.synopsis}</p>
        <div className="actions">
          <Link to={target.path} className="button button--primary button--large" data-testid="watch-now">
            <Icon name="play" size={20} />
            {target.label}
            {target.detail && <span className="button__detail">{target.detail}</span>}
          </Link>
          <Link to={`/title/${encodeURIComponent(title.id)}`} className="button button--ghost button--large" data-testid="hero-details">
            <Icon name="info" size={20} />
            Details
          </Link>
        </div>
      </div>
    </section>
  );
}

function ResumeCard({ entry }: { entry: ProgressEntry }) {
  const percent = Math.min(100, Math.max(2, Math.round((entry.position / entry.duration) * 100)));
  const left = Math.max(0, entry.duration - entry.position);
  return (
    <div className="resume-card" data-testid="continue-card" data-title-id={entry.titleId}>
      <Link to={watchPath(entry.titleId, entry.episodeId)} className="resume-card__link" aria-label={`Resume ${entry.titleName}${entry.episodeLabel ? `, ${entry.episodeLabel}` : ''} at ${formatClock(entry.position)}`}>
        <span className="resume-card__frame">
          <Artwork image={entry.backdrop} alt="" sizes="(min-width: 768px) 320px, 72vw" className="resume-card__image" fallbackLabel={entry.titleName} />
          <span className="resume-card__scrim" aria-hidden="true" />
          <span className="resume-card__play" aria-hidden="true">
            <Icon name="play" size={22} />
          </span>
          <span className="progress-bar" role="progressbar" aria-label="Watched" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span className="progress-bar__fill" style={{ width: `${percent}%` }} />
          </span>
        </span>
        <span className="resume-card__text">
          <span className="resume-card__name">{entry.titleName}</span>
          <span className="resume-card__meta">
            {entry.episodeLabel ? `${entry.episodeLabel} · ` : ''}
            {entry.position < 5 ? 'Up next' : `${Math.max(1, Math.round(left / 60))} min left`}
          </span>
        </span>
      </Link>
      <button
        type="button"
        className="resume-card__remove"
        aria-label={`Remove ${entry.titleName} from Continue Watching`}
        onClick={() => removeProgress(entry.titleId, entry.episodeId)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function ContinueWatchingRow() {
  const [entries, setEntries] = useState<ProgressEntry[]>(() => continueWatching());
  useEffect(() => subscribeProgress(() => setEntries(continueWatching())), []);
  if (entries.length === 0) return null;
  return (
    <Row id="continue-watching" title="Continue Watching" variant="landscape">
      {entries.map((entry) => (
        <RowItem key={`${entry.titleId}:${entry.episodeId ?? ''}`}>
          <ResumeCard entry={entry} />
        </RowItem>
      ))}
    </Row>
  );
}

function HomeSkeleton() {
  return (
    <div className="home" aria-busy="true" role="status" aria-label="Loading movies and TV shows">
      <div className="hero hero--skeleton" />
      <div className="home__rows">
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

export default function HomePage() {
  useDocumentTitle(undefined);
  const { data, error, loading, reload } = useAsync(() => api.home(), []);

  if (loading && !data) return <HomeSkeleton />;
  if (error && !data) return <div className="page"><ErrorState message={error.message} onRetry={reload} /></div>;
  if (!data) return null;

  const hasTitles = data.rows.some((row) => row.titles.length > 0);
  return (
    <div className="home">
      {data.featured && <Hero title={data.featured} />}
      <div className={`home__rows${data.featured ? '' : ' home__rows--no-hero'}`}>
        <ContinueWatchingRow />
        {data.rows
          .filter((row) => row.titles.length > 0)
          .map((row) => (
            <Row
              key={row.id}
              id={row.id}
              title={row.name}
              action={
                <Link className="row__see-all" to={`/browse?type=${row.id === 'movies' ? 'movie' : 'series'}`}>
                  See All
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
