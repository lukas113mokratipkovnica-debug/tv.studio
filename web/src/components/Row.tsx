import { useRef, type KeyboardEvent, type ReactNode } from 'react';

interface Props {
  id: string;
  title: string;
  children: ReactNode;
}

/**
 * A horizontally scrolling row. Touch users swipe; keyboard users move between items
 * with the Left/Right arrow keys (Home/End jump to the ends); mouse users can also use
 * the arrow buttons.
 */
export function Row({ id, title, children }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const headingId = `row-${id}`;

  const focusable = () =>
    Array.from(trackRef.current?.querySelectorAll<HTMLElement>(':scope > * > a, :scope > a') ?? []);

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
    <section className="row" aria-labelledby={headingId} data-testid={`row-${id}`}>
      <div className="row__header">
        <h2 className="row__title" id={headingId}>
          {title}
        </h2>
        <div className="row__controls">
          <button type="button" className="icon-button" onClick={() => scrollBy(-1)} aria-label={`Scroll ${title} left`}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
              <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
          <button type="button" className="icon-button" onClick={() => scrollBy(1)} aria-label={`Scroll ${title} right`}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
              <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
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
