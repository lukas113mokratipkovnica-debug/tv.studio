import { useState } from 'react';

import type { Artwork as ArtworkData } from '../api';

interface Props {
  image: ArtworkData | null;
  alt: string;
  sizes: string;
  className?: string;
  /** Shown in the placeholder when there is no artwork or it fails to load. */
  fallbackLabel?: string;
  /** Poster (2:3) or landscape (16:9) placeholder. */
  shape?: 'poster' | 'landscape';
  /** The featured image loads first; everything else is lazy-loaded. */
  priority?: boolean;
}

/**
 * Artwork with reserved dimensions (no layout shift), lazy loading and a designed
 * placeholder when the title has no artwork or the image cannot be loaded.
 */
export function Artwork({ image, alt, sizes, className, fallbackLabel, shape = 'landscape', priority = false }: Props) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!image || failed === image.src) {
    return (
      <span className={`artwork-fallback artwork-fallback--${shape} ${className ?? ''}`} role={alt ? 'img' : undefined} aria-label={alt || undefined} data-testid="artwork-fallback">
        {fallbackLabel && <span className="artwork-fallback__label" aria-hidden="true">{fallbackLabel}</span>}
      </span>
    );
  }
  return (
    <img
      className={className}
      src={image.src}
      srcSet={image.srcSet || undefined}
      sizes={image.srcSet ? sizes : undefined}
      width={image.width}
      height={image.height}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : 'auto'}
      onError={() => setFailed(image.src)}
    />
  );
}
