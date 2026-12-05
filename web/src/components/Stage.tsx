import { useState, type ReactNode } from 'react';

import type { Artwork } from '../api';

interface Props {
  testId: string;
  variant: 'feature' | 'resume';
  /** Wide artwork for tablets and desktops. */
  landscape: Artwork | null;
  /** Tall artwork for phones (art-directed crop); falls back to the wide image. */
  portrait: Artwork | null;
  kicker: string;
  heading: string;
  lines: string[];
  synopsis?: string;
  /** 0-100: how much has been watched (resume stage). */
  progress?: number;
  primary: ReactNode;
  secondary?: ReactNode;
  footer?: ReactNode;
}

const PORTRAIT_QUERY = '(max-width: 699px)';

/**
 * The home page's opening image. On phones it is a tall crop of the artwork, focused on
 * the subject, with the main action at the bottom within thumb reach; on wider
 * screens the backdrop runs edge to edge with the text set against its darkest side.
 */
export function Stage({ testId, variant, landscape, portrait, kicker, heading, lines, synopsis, progress, primary, secondary, footer }: Props) {
  const [failed, setFailed] = useState(false);
  const wide = landscape ?? portrait;
  const tall = portrait ?? landscape;
  return (
    <section className={`stage stage--${variant}`} aria-labelledby="stage-title" data-testid={testId}>
      <div className="stage__art">
        {wide && !failed ? (
          <picture>
            {tall && tall !== wide && <source media={PORTRAIT_QUERY} srcSet={tall.srcSet || tall.src} sizes="100vw" />}
            <img
              src={wide.src}
              srcSet={wide.srcSet || undefined}
              sizes="100vw"
              width={wide.width}
              height={wide.height}
              alt=""
              fetchPriority="high"
              decoding="async"
              className={`stage__image${tall && tall !== wide ? ' stage__image--art-directed' : ''}`}
              onError={() => setFailed(true)}
            />
          </picture>
        ) : (
          <span className="stage__blank" />
        )}
      </div>
      <div className="stage__copy">
        <p className="kicker">{kicker}</p>
        <h1 className="stage__title" id="stage-title">
          {heading}
        </h1>
        {lines.map((line) => (
          <p key={line} className="stage__line">
            {line}
          </p>
        ))}
        {progress !== undefined && (
          <span className="progress-line progress-line--stage" role="progressbar" aria-label="Watched" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <span className="progress-line__fill" style={{ width: `${progress}%` }} />
          </span>
        )}
        {synopsis && <p className="stage__synopsis">{synopsis}</p>}
        <div className="stage__actions">
          {primary}
          {secondary}
        </div>
        {footer}
      </div>
    </section>
  );
}
