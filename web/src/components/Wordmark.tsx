import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { Link } from 'react-router';

import { openPrivateAccess } from '../lib/privateAccess';

/** Two touch taps closer together than this (ms) count as a double-tap. */
const DOUBLE_TAP_MS = 400;
/** Maximum distance (px) between the two taps of a double-tap. */
const DOUBLE_TAP_SLOP = 24;

/**
 * "MILF Studios" rendered as one continuous wordmark. Only the F is interactive: a
 * double-click (mouse), a double-tap (touch or pen), or Enter/Space while it has
 * keyboard focus opens the Private Access dialog. A single click or tap does nothing.
 * M, I, L and "Studios" are an ordinary link to the home page.
 */
export function Wordmark() {
  const lastPointerType = useRef<string>('mouse');
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);

  const openAccess = () => openPrivateAccess();

  const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    lastPointerType.current = event.pointerType;
  };

  const onPointerUp = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.pointerType === 'mouse') return;
    // Touch pointers are captured by the element they started on, so make sure the
    // finger was lifted over the F itself.
    const rect = event.currentTarget.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) {
      lastTap.current = null;
      return;
    }
    const now = event.timeStamp;
    const previous = lastTap.current;
    if (
      previous &&
      now - previous.time <= DOUBLE_TAP_MS &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= DOUBLE_TAP_SLOP
    ) {
      lastTap.current = null;
      event.preventDefault();
      openAccess();
      return;
    }
    lastTap.current = { time: now, x: event.clientX, y: event.clientY };
  };

  const onDoubleClick = (event: MouseEvent<HTMLSpanElement>) => {
    event.preventDefault();
    // Touch double-taps are handled in onPointerUp; ignore emulated dblclick events.
    if (lastPointerType.current !== 'mouse') return;
    openAccess();
  };

  const onClick = (event: MouseEvent<HTMLSpanElement>) => {
    // A single click or tap on F intentionally does nothing.
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openAccess();
    }
  };

  return (
    <span className="wordmark" data-testid="wordmark">
      <Link to="/" className="wordmark__part" aria-label="MILF Studios home" data-testid="wordmark-mil">
        <span aria-hidden="true">MIL</span>
      </Link>
      <span
        className="wordmark__f"
        role="button"
        tabIndex={0}
        aria-label="F"
        data-testid="wordmark-f"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        F
      </span>
      <Link to="/" className="wordmark__part" tabIndex={-1} aria-hidden="true" data-testid="wordmark-studios">
        {' '}
        Studios
      </Link>
    </span>
  );
}
