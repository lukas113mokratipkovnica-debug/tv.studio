import { Link } from 'react-router';

import type { TitleSummary } from '../api';
import { summaryTarget } from '../lib/playTarget';
import { prefetchPlayback, prefetchWatchChunk } from '../lib/prefetch';
import { Artwork } from './Artwork';
import { Icon } from './Icon';

export const POSTER_SIZES = '(min-width: 1200px) 200px, (min-width: 768px) 180px, (min-width: 480px) 30vw, 42vw';

/** Catalog-only: listed, but nothing can be played yet (`available` is false). */
export function isCatalogOnly(title: Pick<TitleSummary, 'available'>): boolean {
  return title.available === false;
}

export function titleMeta(title: TitleSummary): string {
  if (title.kind === 'movie') return `Film · ${title.year}`;
  // No episode list yet: say "Series" rather than "0 seasons".
  const seasons = title.seasonCount ?? 0;
  return seasons > 0 ? `Series · ${seasons === 1 ? '1 season' : `${seasons} seasons`}` : `Series · ${title.year}`;
}

/**
 * A portrait poster. The poster opens the title page; a separate play action starts (or
 * resumes) it directly. With a mouse, hovering or focusing the poster reveals its title
 * and the play action over the artwork; on touch screens both stay visible without hover
 * (the title below the poster, a small play button on its corner).
 */
export function PosterCard({ title, priority = false }: { title: TitleSummary; priority?: boolean }) {
  const target = summaryTarget(title);
  const catalogOnly = isCatalogOnly(title);
  const warm = () => {
    prefetchWatchChunk();
    prefetchPlayback(title.id);
  };
  return (
    <div className={`poster-card${catalogOnly ? ' poster-card--soon' : ''}`} data-available={catalogOnly ? 'false' : 'true'}>
      <Link
        to={`/title/${encodeURIComponent(title.id)}`}
        className="poster-card__link"
        data-testid="poster-card"
        data-title-id={title.id}
        data-row-item=""
      >
        <span className="poster-card__frame">
          <Artwork
            image={title.poster}
            alt=""
            sizes={POSTER_SIZES}
            className="poster-card__image"
            shape="poster"
            fallbackLabel={title.name}
            priority={priority}
          />
          {catalogOnly && (
            <span className="poster-card__badge" data-testid="not-available-badge">
              Coming soon
            </span>
          )}
          <span className="poster-card__veil" aria-hidden="true">
            <span className="poster-card__veil-name">{title.name}</span>
            <span className="poster-card__veil-meta">{titleMeta(title)}</span>
          </span>
        </span>
        <span className="poster-card__name">{title.name}</span>
        <span className="poster-card__meta">{titleMeta(title)}</span>
      </Link>
      {/* Catalog-only titles have no play action: the badge says so before any click. */}
      {!catalogOnly && (
        <Link
          to={target.path}
          className="poster-card__play"
          aria-label={`${target.label}: ${title.name}`}
          onPointerEnter={warm}
          onFocus={warm}
          data-testid="poster-play"
          data-kind={target.kind}
        >
          <Icon name={target.kind === 'next' ? 'next' : 'play'} size={16} />
          <span className="poster-card__play-label">{target.kind === 'resume' ? 'Resume' : 'Play'}</span>
        </Link>
      )}
    </div>
  );
}
