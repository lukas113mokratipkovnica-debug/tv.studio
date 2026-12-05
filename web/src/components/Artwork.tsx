import type { Artwork as ArtworkData } from '../api';

interface Props {
  image: ArtworkData;
  alt: string;
  sizes: string;
  className?: string;
  /** The featured image loads first; everything else is lazy-loaded. */
  priority?: boolean;
}

export function Artwork({ image, alt, sizes, className, priority = false }: Props) {
  return (
    <img
      className={className}
      src={image.src}
      srcSet={image.srcSet}
      sizes={sizes}
      width={image.width}
      height={image.height}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : 'auto'}
    />
  );
}
