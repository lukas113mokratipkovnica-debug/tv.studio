import { Link } from 'react-router';

import type { TitleSummary } from '../api';
import { Artwork } from './Artwork';

export const POSTER_SIZES = '(min-width: 1200px) 200px, (min-width: 768px) 180px, (min-width: 480px) 30vw, 42vw';

export function PosterCard({ title, priority = false }: { title: TitleSummary; priority?: boolean }) {
  const meta =
    title.kind === 'movie'
      ? `${title.year} · Movie · ${title.maturityRating}`
      : `${title.year} · ${title.seasonCount === 1 ? '1 season' : `${title.seasonCount ?? 0} seasons`} · ${title.maturityRating}`;
  return (
    <Link to={`/title/${encodeURIComponent(title.id)}`} className="poster-card" data-testid="poster-card" data-title-id={title.id}>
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
      </span>
      <span className="poster-card__name">{title.name}</span>
      <span className="poster-card__meta">{meta}</span>
    </Link>
  );
}
