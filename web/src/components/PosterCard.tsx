import { Link } from 'react-router';

import type { TitleSummary } from '../api';
import { Artwork } from './Artwork';

export const POSTER_SIZES = '(min-width: 1200px) 200px, (min-width: 768px) 180px, (min-width: 480px) 30vw, 40vw';

export function PosterCard({ title }: { title: TitleSummary }) {
  const meta =
    title.kind === 'movie'
      ? `${title.year} · Movie`
      : `${title.year} · ${title.seasonCount === 1 ? '1 season' : `${title.seasonCount ?? 0} seasons`}`;
  return (
    <Link to={`/title/${title.id}`} className="poster-card" data-testid="poster-card" data-title-id={title.id}>
      <span className="poster-card__frame">
        <Artwork image={title.poster} alt="" sizes={POSTER_SIZES} className="poster-card__image" />
      </span>
      <span className="poster-card__name">{title.name}</span>
      <span className="poster-card__meta">{meta}</span>
    </Link>
  );
}
