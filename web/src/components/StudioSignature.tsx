import { useEffect, useState, type CSSProperties } from 'react';

import { SIGNATURE_LINES, type SignatureScheduler, type SignatureState } from '../lib/signature';

/**
 * The floating lower-left studio signature. Mounted once, beside the router, so route
 * changes never create a second copy. Decorative: hidden from assistive technology (the
 * footer holds the permanent, accessible credits) and transparent to pointer input.
 */
export function StudioSignature({ scheduler }: { scheduler: SignatureScheduler }) {
  const [state, setState] = useState<SignatureState>(scheduler.state);
  const [footerInView, setFooterInView] = useState(false);
  const [dock, setDock] = useState(0);

  useEffect(() => scheduler.subscribe(setState), [scheduler]);

  // While shown: step aside for the footer credits and for a fixed bottom action dock.
  const shown = state.visible || state.phase === 'fading';
  useEffect(() => {
    if (!shown) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const height = window.innerHeight;
      const credits = document.querySelectorAll('[data-testid="footer-developer"], [data-testid="footer-community"]');
      let inView = false;
      credits.forEach((node) => {
        const box = node.getBoundingClientRect();
        if (box.bottom > 0 && box.top < height && box.width > 0) inView = true;
      });
      setFooterInView(inView);
      let offset = 0;
      document.querySelectorAll<HTMLElement>('[data-bottom-dock]').forEach((node) => {
        if (getComputedStyle(node).position !== 'fixed') return;
        const box = node.getBoundingClientRect();
        if (box.height > 0 && box.top < height) offset = Math.max(offset, height - box.top);
      });
      setDock(Math.round(offset));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [shown]);

  const on = state.visible && !footerInView;
  const mode = on ? 'on' : state.phase === 'fading' ? 'fading' : 'off';
  return (
    <div
      className="studio-signature"
      aria-hidden="true"
      data-testid="studio-signature"
      data-state={mode}
      data-phase={state.phase}
      data-blocked={state.blockedBy || undefined}
      data-remaining={Math.round(state.remaining)}
      data-cycle={state.cycle}
      data-footer={footerInView || undefined}
      style={dock ? ({ '--signature-dock': `${dock}px` } as CSSProperties) : undefined}
    >
      {SIGNATURE_LINES.map((line, index) => {
        const count = state.typed[index];
        const typingThis = state.cursor && (index === 0 ? count < line.length : state.typed[0] === SIGNATURE_LINES[0].length);
        return (
          <p key={line} className={`studio-signature__line studio-signature__line--${index + 1}`}>
            <span className="studio-signature__text">{line.slice(0, count)}</span>
            {typingThis && <span className="studio-signature__cursor" />}
            {/* Reserves the finished width so the box never grows while typing. */}
            <span className="studio-signature__ghost">{line.slice(count)}</span>
          </p>
        );
      })}
    </div>
  );
}
