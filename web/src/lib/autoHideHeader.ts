/**
 * Floating header visibility. The header is shown on entry and near the top of the page,
 * hides after a deliberate downward scroll and comes back promptly on an upward one.
 *
 *   - Direction thresholds: hide after 28 px of continuous downward travel, show after
 *     10 px upward, so small corrections never make it flicker.
 *   - iOS rubber-banding (scroll positions below 0 or past the end) is ignored.
 *   - One passive scroll listener, coalesced to one update per frame. It reads only
 *     window.scrollY; the page height is cached and refreshed when the page resizes.
 *   - It only toggles `data-hidden`; CSS moves the header with transform and opacity and
 *     keeps it visible while search is open or focus is inside it (:focus-within).
 */
import { useEffect, type RefObject } from 'react';

const HIDE_AFTER = 28;
const SHOW_AFTER = 10;
/** Always visible this close to the top. */
const TOP_ZONE = 64;

export function useAutoHideHeader(ref: RefObject<HTMLElement | null>, resetKey: string): void {
  useEffect(() => {
    const header = ref.current;
    if (!header) return;
    const root = document.documentElement;
    let maxY = Math.max(0, root.scrollHeight - window.innerHeight);
    let lastY = clamp(window.scrollY);
    let travel = 0;
    let hidden = false;
    let frame = 0;

    function clamp(y: number) {
      return Math.min(Math.max(y, 0), maxY);
    }
    const setHidden = (next: boolean) => {
      if (next === hidden) return;
      hidden = next;
      header.toggleAttribute('data-hidden', next);
    };
    const update = () => {
      frame = 0;
      const y = clamp(window.scrollY);
      const dy = y - lastY;
      lastY = y;
      if (y <= TOP_ZONE) {
        travel = 0;
        setHidden(false);
        return;
      }
      if (dy === 0) return;
      // Restart the count whenever the direction changes.
      if (dy > 0 !== travel > 0) travel = 0;
      travel += dy;
      if (travel >= HIDE_AFTER) setHidden(true);
      else if (travel <= -SHOW_AFTER) setHidden(false);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    const measure = () => {
      maxY = Math.max(0, root.scrollHeight - window.innerHeight);
    };
    const resize = new ResizeObserver(measure);
    resize.observe(document.body);
    window.addEventListener('resize', measure, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    setHidden(false);
    return () => {
      window.cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', onScroll);
      header.removeAttribute('data-hidden');
    };
  }, [ref, resetKey]);
}
