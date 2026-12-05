import { useState, type CSSProperties, type ReactNode } from 'react';

import type { Artwork, FocalPoint } from '../api';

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
  /** Where the subject of the wide artwork sits; phones crop around it. */
  focus?: FocalPoint | null;
  /** 0-1: how much has been watched (resume stage), with a readable description. */
  progress?: { fraction: number; text: string };
  primary: ReactNode;
  secondary?: ReactNode;
  footer?: ReactNode;
}

const PORTRAIT_QUERY = '(max-width: 699px)';

/**
 * A precise playback progress line: the fill is scaled, not rounded to whole percents.
 */
export function ProgressLine({ fraction, text, className = '' }: { fraction: number; text: string; className?: string }) {
  const clamped = Math.min(1, Math.max(0, fraction));
  return (
    <span
      className={`progress-line ${className}`}
      role="progressbar"
      aria-label="Watched"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      aria-valuetext={text}
      style={{ '--progress': clamped.toFixed(4) } as CSSProperties}
      data-testid="progress-line"
    >
      <span className="progress-line__fill" />
    </span>
  );
}

/**
 * The home page's opening frame, composed like a film poster. On phones the artwork fills
 * the top of the screen, cropped around the title's focal point, and the title, a short
 * synopsis and the main action sit below it within thumb reach. On wider screens the
 * artwork runs edge to edge. Either way the text sits on a local dark gradient, so the
 * rest of the image keeps its color.
 */
export function Stage({ testId, variant, landscape, portrait, focus, kicker, heading, lines, synopsis, progress, primary, secondary, footer }: Props) {
  const [failed, setFailed] = useState(false);
  const wide = landscape ?? portrait;
  const tall = portrait ?? landscape;
  // The focal point positions the crop (CSS custom properties, set through the CSSOM).
  const focusStyle = focus ? ({ '--focus-x': `${focus.x}%`, '--focus-y': `${focus.y}%` } as CSSProperties) : undefined;
  return (
    <section className={`stage stage--${variant}`} aria-labelledby="stage-title" data-testid={testId}>
      <div className="stage__art" style={focusStyle}>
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
        {progress && <ProgressLine fraction={progress.fraction} text={progress.text} className="progress-line--stage" />}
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
