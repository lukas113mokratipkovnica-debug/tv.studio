import { useRef, type KeyboardEvent, type ReactNode } from 'react';

import { useReveal } from '../lib/reveal';
import { Icon } from './Icon';

interface Props {
  id: string;
  title: string;
  children: ReactNode;
  variant?: 'poster' | 'landscape';
  action?: ReactNode;
  /** Small label above the shelf title. */
  kicker?: string;
}

/**
 * A horizontally scrolling row. Touch users swipe; keyboard users move between items
 * with the Left/Right arrow keys (Home/End jump to the ends); mouse users can also use
 * the arrow buttons.
 */
export function Row({ id, title, children, variant = 'poster', action, kicker }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const headingId = `row-${id}`;
  // Shelves below the opening view settle into place as they cross the reveal band.
  useReveal(sectionRef);

  // Each item marks its main link with data-row-item; arrow keys move between those.
  const focusable = () => Array.from(trackRef.current?.querySelectorAll<HTMLElement>('[data-row-item]') ?? []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = focusable();
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = Math.min(items.length - 1, index + 1);
    else if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
    items[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const scrollBy = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollBy({ left: direction * track.clientWidth * 0.85, behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <section ref={sectionRef} className={`row row--${variant}`} aria-labelledby={headingId} data-testid={`row-${id}`}>
      <div className="row__header">
        <div className="row__heading">
          {kicker && <p className="kicker">{kicker}</p>}
          <h2 className="row__title" id={headingId}>
            {title}
          </h2>
        </div>
        <div className="row__controls">
          {action}
          <button type="button" className="icon-button" onClick={() => scrollBy(-1)} aria-label={`Scroll ${title} left`}>
            <Icon name="chevronLeft" size={20} />
          </button>
          <button type="button" className="icon-button" onClick={() => scrollBy(1)} aria-label={`Scroll ${title} right`}>
            <Icon name="chevronRight" size={20} />
          </button>
        </div>
      </div>
      <div className="row__track" ref={trackRef} onKeyDown={onKeyDown} role="list">
        {children}
      </div>
    </section>
  );
}

export function RowItem({ children }: { children: ReactNode }) {
  return (
    <div className="row__item" role="listitem">
      {children}
    </div>
  );
}
