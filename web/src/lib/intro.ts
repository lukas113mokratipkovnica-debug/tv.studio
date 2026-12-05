/**
 * First-visit intro gate. This file is in the main bundle and stays small: it decides,
 * before React renders, whether the intro plays, and it owns everything that must never
 * fail: the page lock, the deadline, Skip and Escape, and the cleanup. The animated
 * scene (artwork, CSS) is a separate chunk that is requested only when the intro plays.
 *
 * Rules:
 *   - Plays once per browser profile: `milfStudios.introSeen` in localStorage (stable
 *     key; any stored value counts as seen). The flag is written before the overlay
 *     mounts, so a refresh, skip, navigation or closed tab all count as having seen it.
 *   - If localStorage cannot be read or written, the intro does not play.
 *   - Public pages only: /owner, /moderator and /admin never show it.
 *   - prefers-reduced-motion: a brief static wordmark, no throws or camera movement.
 *   - Deadline: 10 s (reduced motion: 2.6 s), measured from the start; a tab that comes
 *     back from the background after the deadline unlocks at once.
 */

export const INTRO_STORAGE_KEY = 'milfStudios.introSeen';
export const INTRO_DURATION_MS = 10_000;
export const INTRO_REDUCED_MS = 2_600;
/** Fade used when the viewer skips (opacity only). */
const LEAVE_MS = 200;

export interface IntroSceneOptions {
  reduced: boolean;
  /** performance.now() at the start of the timeline. */
  startedAt: number;
}

/** Contract of the lazily loaded scene module (web/src/intro/scene.ts). */
export interface IntroSceneModule {
  mountScene(container: HTMLElement, options: IntroSceneOptions): () => void;
}

type Phase = 'idle' | 'playing' | 'done';
let phase: Phase = 'idle';
let release: ((reason: string) => void) | null = null;
const waiting = new Set<() => void>();

const PRIVATE_PATH = /^\/(owner|moderator|admin)(\/|$)/;
const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function isIntroPlaying(): boolean {
  return phase === 'playing';
}

/** Runs `callback` once the intro is gone (immediately when it is not playing). */
export function afterIntro(callback: () => void): () => void {
  if (phase !== 'playing') {
    callback();
    return () => undefined;
  }
  waiting.add(callback);
  return () => waiting.delete(callback);
}

/** Ends the intro now (route change, failure). Safe to call at any time. */
export function endIntro(reason = 'external'): void {
  release?.(reason);
}

/** Returns true when the flag was absent and has now been stored. */
function claimFirstVisit(): boolean {
  try {
    const storage = window.localStorage;
    if (storage.getItem(INTRO_STORAGE_KEY) !== null) return false;
    storage.setItem(INTRO_STORAGE_KEY, new Date().toISOString());
    return storage.getItem(INTRO_STORAGE_KEY) !== null;
  } catch {
    return false; // Storage blocked or full: open the website normally.
  }
}

/**
 * Call once, before the app renders. Starts the intro on the first eligible public visit
 * and returns whether it started.
 */
export function startIntroIfEligible(
  loadScene: () => Promise<IntroSceneModule> = () => import('../intro/scene'),
): boolean {
  if (phase !== 'idle' || typeof window === 'undefined') return false;
  if (PRIVATE_PATH.test(window.location.pathname)) return false;
  if (!claimFirstVisit()) return false;
  play(loadScene);
  return true;
}

function play(loadScene: () => Promise<IntroSceneModule>) {
  phase = 'playing';
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const duration = reduced ? INTRO_REDUCED_MS : INTRO_DURATION_MS;
  const startedAt = performance.now();
  const html = document.documentElement;
  const appRoot = document.getElementById('root');
  const scroll = { x: window.scrollX, y: window.scrollY };
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let unmountScene: (() => void) | null = null;

  // ---- Overlay: the single frosted-glass layer, the stage, and Skip ---------------
  const overlay = document.createElement('div');
  overlay.className = `intro${reduced ? ' intro--reduced' : ''}`;
  overlay.setAttribute('data-testid', 'intro');
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', 'MILF Studios intro');
  const glass = document.createElement('div');
  glass.className = 'intro__glass';
  glass.setAttribute('aria-hidden', 'true');
  const stage = document.createElement('div');
  stage.className = 'intro__stage';
  stage.setAttribute('aria-hidden', 'true');
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.className = 'intro__skip';
  skip.textContent = 'Skip intro';
  skip.setAttribute('data-testid', 'intro-skip');
  overlay.append(glass, stage, skip);

  // ---- Lock: no scrolling, pointer input, focus or autoplay underneath ------------
  const block = (event: Event) => {
    if (event.cancelable) event.preventDefault();
  };
  const keepScroll = () => {
    if (window.scrollX !== scroll.x || window.scrollY !== scroll.y) window.scrollTo(scroll.x, scroll.y);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish('escape');
      return;
    }
    // The Skip button is the only control; Enter/Space on it must still work.
    if (event.target === skip && (event.key === 'Enter' || event.key === ' ')) return;
    if (SCROLL_KEYS.has(event.key)) event.preventDefault();
  };
  const holdMedia = (event: Event) => {
    const media = event.target;
    if (media instanceof HTMLMediaElement && !overlay.contains(media)) media.pause();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && performance.now() - startedAt >= duration) finish('deadline');
  };
  const onPopState = () => finish('navigation');

  html.classList.add('intro-active');
  if (appRoot) appRoot.inert = true;
  document.body.append(overlay);
  window.addEventListener('wheel', block, { passive: false, capture: true });
  window.addEventListener('touchmove', block, { passive: false, capture: true });
  window.addEventListener('keydown', onKey, { capture: true });
  window.addEventListener('scroll', keepScroll, { passive: true });
  window.addEventListener('popstate', onPopState);
  document.addEventListener('play', holdMedia, true);
  document.addEventListener('visibilitychange', onVisible);
  skip.addEventListener('click', () => finish('skip'));
  const deadline = window.setTimeout(() => finish('deadline'), duration);

  function finish(reason: string) {
    if (phase !== 'playing') return;
    phase = 'done';
    release = null;
    window.clearTimeout(deadline);
    window.removeEventListener('wheel', block, { capture: true });
    window.removeEventListener('touchmove', block, { capture: true });
    window.removeEventListener('keydown', onKey, { capture: true });
    window.removeEventListener('scroll', keepScroll);
    window.removeEventListener('popstate', onPopState);
    document.removeEventListener('play', holdMedia, true);
    document.removeEventListener('visibilitychange', onVisible);
    const hadFocus = overlay.contains(document.activeElement);

    // Give the page back first, then let the glass go.
    if (appRoot) appRoot.inert = false;
    html.classList.remove('intro-active');
    if (reason !== 'navigation') keepScroll();
    if (hadFocus) {
      if (previousFocus && previousFocus.isConnected && previousFocus !== document.body) previousFocus.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur?.();
    }
    const remove = () => {
      try {
        unmountScene?.();
      } catch {
        // The scene is decorative; its cleanup must not block the page.
      }
      overlay.remove();
    };
    // At the natural deadline the scene has already faded to nothing.
    if (reason === 'deadline') {
      remove();
    } else {
      overlay.classList.add('intro--leaving');
      window.setTimeout(remove, LEAVE_MS + 40);
    }
    html.dataset.introEnded = reason;
    for (const callback of [...waiting]) {
      waiting.delete(callback);
      try {
        callback();
      } catch {
        // Each waiter handles its own errors.
      }
    }
  }
  release = finish;

  loadScene()
    .then((module) => {
      if (phase !== 'playing') return;
      unmountScene = module.mountScene(stage, { reduced, startedAt });
      overlay.classList.add('intro--ready');
    })
    .catch(() => finish('failure'));
}
