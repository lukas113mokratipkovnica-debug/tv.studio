/**
 * Scroll reveal: incoming shelves start slightly soft and a few pixels low, then settle as
 * they cross a band about 2 cm above the bottom of the screen (64-80 CSS px).
 *
 * Rules (see CLAUDE.md, "Scroll reveal"):
 *   - One shared IntersectionObserver; no scroll listeners and no per-frame layout reads.
 *     Each block reads its position once, when it mounts.
 *   - Only blocks that start below the band are ever soft. Anything already above it
 *     (the hero, the first shelves, a restored scroll position, a direct link) is crisp.
 *   - The observer's root margin reaches far above the viewport, so a block that a fast
 *     scroll carried past the band counts as revealed at once: no rows are left behind.
 *   - Each block reveals once per page visit. Keyboard focus reveals it immediately.
 *   - prefers-reduced-motion: nothing is ever soft.
 * The visual states live in styles.css ([data-reveal]).
 */
import { useLayoutEffect, type RefObject } from 'react';

const SETTLE_MS = 700;

let observer: IntersectionObserver | null = null;
let bandPx = 72;
/** Blocks whose first observer report has not arrived yet. */
const firstReport = new WeakSet<Element>();

/** About 2 cm on a phone or a desktop monitor, never less than 64 or more than 80 px. */
function band(): number {
  return Math.round(Math.min(80, Math.max(64, window.innerHeight * 0.09)));
}

function settle(el: HTMLElement, animate: boolean) {
  observer?.unobserve(el);
  firstReport.delete(el);
  if (!animate) {
    delete el.dataset.reveal;
    return;
  }
  el.dataset.reveal = 'in';
  // Drop the transition (and its compositing hint) once it has played.
  window.setTimeout(() => {
    if (el.dataset.reveal === 'in') delete el.dataset.reveal;
  }, SETTLE_MS);
}

function getObserver(): IntersectionObserver {
  if (!observer) {
    bandPx = band();
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const first = firstReport.has(el);
          firstReport.delete(el);
          // The first report reflects where the block is now. If it is already above the
          // band (the page jumped there: scroll restoration, a fast fling), show it as is.
          if (entry.isIntersecting) settle(el, !first);
        }
      },
      // Everything above the band counts as revealed, however far up it is.
      { rootMargin: `100000px 0px -${bandPx}px 0px`, threshold: 0 },
    );
  }
  return observer;
}

function motionAllowed(): boolean {
  return (
    typeof window !== 'undefined' &&
    'IntersectionObserver' in window &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Marks `ref`'s element as a reveal block. Call it from blocks below the opening view. */
export function useReveal(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !motionAllowed()) return;
    const io = getObserver();
    // A direct link to something inside the block: it must be readable on arrival.
    const hash = window.location.hash.slice(1);
    if (hash && (el.id === hash || el.querySelector(`[id="${CSS.escape(hash)}"]`))) return;
    // One read when the block mounts (layout effects of a page run together).
    if (el.getBoundingClientRect().top < window.innerHeight - bandPx) return;
    el.dataset.reveal = 'pending';
    firstReport.add(el);
    io.observe(el);
    const onFocus = () => settle(el, false);
    el.addEventListener('focusin', onFocus);
    return () => {
      el.removeEventListener('focusin', onFocus);
      io.unobserve(el);
      firstReport.delete(el);
    };
  }, [ref]);
}
