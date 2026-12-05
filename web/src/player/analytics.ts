// Sends anonymous playback events. The server derives watch time from the timing of
// these events, so the client only reports what happened, never durations.
import { newPlaybackId, viewerId } from '../lib/progress';

export type PlaybackEventType = 'start' | 'heartbeat' | 'pause' | 'end' | 'error';

export const HEARTBEAT_INTERVAL_MS = 15_000;

export class PlaybackReporter {
  readonly playbackId = newPlaybackId();
  private readonly viewer = viewerId();

  constructor(
    readonly titleId: string,
    readonly episodeId: string | undefined,
  ) {}

  /** Same film or episode: Try Again and reconnects keep one playback (one start). */
  covers(titleId: string, episodeId: string | undefined): boolean {
    return this.titleId === titleId && this.episodeId === episodeId;
  }

  send(type: PlaybackEventType, extra: { errorCode?: string; errorMessage?: string } = {}, useBeacon = false): void {
    const body = JSON.stringify({
      type,
      playbackId: this.playbackId,
      viewerId: this.viewer,
      titleId: this.titleId,
      episodeId: this.episodeId,
      ...extra,
    });
    if (useBeacon && typeof navigator.sendBeacon === 'function') {
      const sent = navigator.sendBeacon('/api/playback/events', new Blob([body], { type: 'application/json' }));
      if (sent) return;
    }
    void fetch('/api/playback/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => {
      // Analytics must never interrupt playback.
    });
  }
}
