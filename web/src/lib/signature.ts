/**
 * Studio signature scheduler: occasionally types the two studio credits into a small
 * fixed lower-left signature (components/StudioSignature.tsx). One scheduler for the
 * whole app, created once in main.tsx; route changes never restart it.
 *
 * Cycle, counted in *eligible* browsing time only:
 *   wait 60-90 s (first) or 5-8 min (later, a new random delay each cycle)
 *   -> type "Developed by Lucas", pause, type "Special credits to MILF Community"
 *   -> hold the finished signature 2 min -> fade out over 400 ms -> next wait.
 *
 * Eligible means an ordinary public page is being viewed: the tab is visible and there
 * is no playback, fullscreen, intro, private panel, open dialog or active search. While
 * ineligible the signature is hidden and the clock stops; time is measured in small
 * clamped steps, so a long pause (a sleeping laptop, a throttled tab) never fires missed
 * cycles at once. With reduced motion the lines appear complete, without typing.
 */

export const SIGNATURE_LINES = ['Developed by Lucas', 'Special credits to MILF Community'] as const;

export const FIRST_DELAY_MS: readonly [number, number] = [60_000, 90_000];
export const NEXT_DELAY_MS: readonly [number, number] = [5 * 60_000, 8 * 60_000];
export const HOLD_MS = 120_000;
export const FADE_MS = 400;
export const CHAR_MS = 55;
export const LINE_PAUSE_MS = 650;
/** Longest step of eligible time counted per tick. */
const MAX_STEP_MS = 1_000;
const IDLE_TICK_MS = 500;
const TYPING_TICK_MS = 40;

export type SignaturePhase = 'waiting' | 'typing' | 'holding' | 'fading';

export interface SignatureState {
  phase: SignaturePhase;
  /** Whether the floating signature is drawn right now. */
  visible: boolean;
  /** Characters shown per line. */
  typed: [number, number];
  /** True while characters are still appearing (the soft cursor shows). */
  cursor: boolean;
  /** Eligible milliseconds left in the current phase (for tests and diagnostics). */
  remaining: number;
  /** Completed appearances since the page loaded. */
  cycle: number;
  /** Why the clock is paused, or '' while it runs. */
  blockedBy: string;
}

export interface SignatureEnvironment {
  now(): number;
  random(): number;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
  reducedMotion(): boolean;
  /** Returns a reason the signature may not run now, or '' when it may. */
  blocker(): string;
}

const typingDuration = () => SIGNATURE_LINES[0].length * CHAR_MS + LINE_PAUSE_MS + SIGNATURE_LINES[1].length * CHAR_MS;

export function typedAt(elapsed: number): [number, number] {
  const first = SIGNATURE_LINES[0].length;
  const a = Math.min(first, Math.floor(elapsed / CHAR_MS));
  const after = elapsed - first * CHAR_MS - LINE_PAUSE_MS;
  const b = after <= 0 ? 0 : Math.min(SIGNATURE_LINES[1].length, Math.floor(after / CHAR_MS));
  return [a, b];
}

const between = (random: () => number, [low, high]: readonly [number, number]) => Math.round(low + random() * (high - low));

export class SignatureScheduler {
  private env: SignatureEnvironment;
  private listeners = new Set<(state: SignatureState) => void>();
  private timer = 0;
  private last = 0;
  private phase: SignaturePhase = 'waiting';
  private remaining: number;
  private typingElapsed = 0;
  private cycle = 0;
  private blockedBy = '';
  private running = false;
  private snapshot: SignatureState;

  constructor(env: SignatureEnvironment) {
    this.env = env;
    this.remaining = between(env.random, FIRST_DELAY_MS);
    this.snapshot = this.compute();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = this.env.now();
    this.tick();
  }

  stop() {
    this.running = false;
    this.env.clearTimeout(this.timer);
  }

  /** Re-evaluate at once (route change, dialog, search, playback). */
  poke() {
    if (!this.running) return;
    this.env.clearTimeout(this.timer);
    this.tick();
  }

  subscribe(listener: (state: SignatureState) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  get state(): SignatureState {
    return this.snapshot;
  }

  private tick = () => {
    const now = this.env.now();
    const step = Math.min(MAX_STEP_MS, Math.max(0, now - this.last));
    this.last = now;
    this.blockedBy = this.env.blocker();
    if (!this.blockedBy) this.advance(step);
    else if (this.phase === 'typing') this.typingElapsed = 0; // Retype after a pause.
    else if (this.phase === 'fading') this.nextWait(); // Hidden anyway: finish the fade.
    this.publish();
    if (this.running) {
      const fast = this.phase === 'typing' && !this.blockedBy;
      this.timer = this.env.setTimeout(this.tick, fast ? TYPING_TICK_MS : IDLE_TICK_MS);
    }
  };

  private advance(step: number) {
    let left = step;
    // A step may cross a phase boundary; carry the rest into the next phase.
    for (let guard = 0; guard < 4 && left > 0; guard += 1) {
      if (this.phase === 'typing') {
        const total = this.env.reducedMotion() ? 0 : typingDuration();
        const use = Math.min(left, Math.max(0, total - this.typingElapsed));
        this.typingElapsed += use;
        left -= use;
        if (this.typingElapsed >= total) {
          this.phase = 'holding';
          this.remaining = HOLD_MS;
          continue;
        }
        return;
      }
      const use = Math.min(left, this.remaining);
      this.remaining -= use;
      left -= use;
      if (this.remaining > 0) return;
      if (this.phase === 'waiting') {
        this.phase = 'typing';
        this.typingElapsed = 0;
        if (this.env.reducedMotion()) {
          this.phase = 'holding';
          this.remaining = HOLD_MS;
        }
        // Start the appearance on its own tick so the first frame shows no characters.
        return;
      } else if (this.phase === 'holding') {
        this.phase = 'fading';
        this.remaining = FADE_MS;
      } else if (this.phase === 'fading') {
        this.nextWait();
        return; // Never start a new wait with time carried over from the last cycle.
      }
    }
  }

  private nextWait() {
    this.cycle += 1;
    this.phase = 'waiting';
    this.remaining = between(this.env.random, NEXT_DELAY_MS);
    this.typingElapsed = 0;
  }

  private compute(): SignatureState {
    const full: [number, number] = [SIGNATURE_LINES[0].length, SIGNATURE_LINES[1].length];
    const typing = this.phase === 'typing';
    const typed = typing ? typedAt(this.typingElapsed) : this.phase === 'waiting' ? ([0, 0] as [number, number]) : full;
    return {
      phase: this.phase,
      visible: !this.blockedBy && this.phase !== 'waiting' && this.phase !== 'fading',
      typed,
      cursor: typing && !this.blockedBy,
      remaining: typing ? Math.max(0, typingDuration() - this.typingElapsed) : this.remaining,
      cycle: this.cycle,
      blockedBy: this.blockedBy,
    };
  }

  private publish() {
    const next = this.compute();
    const prev = this.snapshot;
    this.snapshot = next;
    const changed =
      next.phase !== prev.phase ||
      next.visible !== prev.visible ||
      next.typed[0] !== prev.typed[0] ||
      next.typed[1] !== prev.typed[1] ||
      next.cursor !== prev.cursor ||
      next.blockedBy !== prev.blockedBy ||
      next.cycle !== prev.cycle ||
      Math.floor(next.remaining / 1000) !== Math.floor(prev.remaining / 1000);
    if (changed) for (const listener of this.listeners) listener(next);
  }
}

// ---- Browser environment ------------------------------------------------------------

const PRIVATE_PATH = /^\/(owner|moderator|admin)(\/|$)/;
const PLAYER_PATH = /^\/watch\//;

let playing = 0;
let scheduler: SignatureScheduler | null = null;

/** Creates the app's one scheduler (idempotent) and starts it. */
export function startSignature(isIntroPlaying: () => boolean): SignatureScheduler {
  if (scheduler) return scheduler;
  const media = new Set<HTMLMediaElement>();
  const onPlay = (event: Event) => {
    if (event.target instanceof HTMLMediaElement) media.add(event.target);
    playing = media.size;
    scheduler?.poke();
  };
  const onStop = (event: Event) => {
    if (event.target instanceof HTMLMediaElement) media.delete(event.target);
    playing = media.size;
    scheduler?.poke();
  };
  document.addEventListener('play', onPlay, true);
  document.addEventListener('playing', onPlay, true);
  document.addEventListener('pause', onStop, true);
  document.addEventListener('ended', onStop, true);
  document.addEventListener('emptied', onStop, true);

  const blocker = (): string => {
    if (document.visibilityState !== 'visible') return 'hidden-tab';
    if (isIntroPlaying()) return 'intro';
    const path = window.location.pathname;
    if (PRIVATE_PATH.test(path)) return 'private';
    if (PLAYER_PATH.test(path)) return 'player';
    for (const m of media) if (!m.isConnected) media.delete(m);
    playing = media.size;
    if (playing > 0) return 'playback';
    if (document.fullscreenElement) return 'fullscreen';
    if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return 'dialog';
    if (document.querySelector('.masthead.is-searching')) return 'search';
    return '';
  };

  scheduler = new SignatureScheduler({
    now: () => performance.now(),
    random: Math.random,
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    reducedMotion: () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    blocker,
  });
  const poke = () => scheduler?.poke();
  document.addEventListener('visibilitychange', poke);
  document.addEventListener('fullscreenchange', poke);
  scheduler.start();
  return scheduler;
}

export function signatureScheduler(): SignatureScheduler | null {
  return scheduler;
}
