import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type Hls from 'hls.js';

import { episodeCode, watchPath, type MediaSource, type PlaybackInfo } from '../api';
import { Icon } from '../components/Icon';
import { formatClock } from '../lib/format';
import { afterIntro } from '../lib/intro';
import { isFinished, queueNextEpisode, resumePosition, saveProgress } from '../lib/progress';
import { HEARTBEAT_INTERVAL_MS, PlaybackReporter } from './analytics';

export type EngineOverride = 'native' | 'hls.js' | 'mp4' | null;
type Engine = 'native-hls' | 'hls.js' | 'mp4';
type Status = 'loading' | 'playing' | 'paused' | 'needs-gesture' | 'ended' | 'error';

const UP_NEXT_SECONDS = 10;
const SHOW_NEXT_BEFORE_END_SECONDS = 20;
/** Progress is written at most this often while playing, and at once on pause, seek and exit. */
const SAVE_EVERY_MS = 2_000;
/** After a dropped connection, playback retries by itself after these delays (seconds). */
const RECONNECT_DELAYS = [2, 4, 8, 15, 30];
/** Errors worth retrying by themselves: the network, not the file. */
const RECONNECTABLE = new Set(['stalled', 'media_network', 'media_source', 'media_aborted', 'hls_networkError']);
/** Playback that should be moving but has not advanced for this long is reported as stalled. */
export const DEFAULT_STALL_MS = 20_000;
const CAPTION_PREF_KEY = 'milf-studios:captions';

interface PlayerError {
  code: string;
  message: string;
}

// The browser reports MEDIA_ERR_SRC_NOT_SUPPORTED (4) both for unsupported formats and for
// sources that could not be fetched at all (404, DNS, blocked), so the message must not
// blame the format.
const MEDIA_ERRORS: Record<number, PlayerError> = {
  1: { code: 'media_aborted', message: 'Loading the video was interrupted.' },
  2: { code: 'media_network', message: 'The connection dropped while the video was loading.' },
  3: { code: 'media_decode', message: 'This video could not be decoded on this device.' },
  4: { code: 'media_source', message: 'The video source could not be loaded. It may be offline or unavailable right now.' },
};

const HLS_ERRORS: Record<string, string> = {
  networkError: 'The video stream could not be reached.',
  mediaError: 'The video stream could not be decoded.',
  muxError: 'The video stream is in an unexpected format.',
};

export function episodeLabel(info: Pick<PlaybackInfo, 'episode'>): string | undefined {
  return info.episode ? `${episodeCode(info.episode)} ${info.episode.name}` : undefined;
}

function sourceName(source: MediaSource, index: number): string {
  return `Source ${index + 1}${source.label ? ` · ${source.label}` : ''} (${source.type === 'hls' ? 'HLS' : 'MP4'})`;
}

function readCaptionPreference(): string | null {
  try {
    return window.localStorage.getItem(CAPTION_PREF_KEY);
  } catch {
    return null;
  }
}

function writeCaptionPreference(value: string): void {
  try {
    window.localStorage.setItem(CAPTION_PREF_KEY, value);
  } catch {
    // Preference only.
  }
}

export function Player({
  info,
  engineOverride,
  stallMs = DEFAULT_STALL_MS,
}: {
  info: PlaybackInfo;
  engineOverride: EngineOverride;
  stallMs?: number;
}) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const reporterRef = useRef<PlaybackReporter | null>(null);
  const startedRef = useRef(false);
  const heartbeatRef = useRef<number | undefined>(undefined);
  const lastSaveRef = useRef(0);
  const positionRef = useRef(0);
  /** When playback last moved forward or the viewer sought: the time progress is stamped with. */
  const watchedAtRef = useRef(0);
  const lastTimeRef = useRef(0);
  const queuedNextRef = useRef(false);
  /** Played at least once on this page (survives Try Again). */
  const hasPlayedRef = useRef(false);
  const reconnectsRef = useRef(0);
  const failedSourcesRef = useRef(new Set<number>());

  // Sources in play order. ?engine=mp4 (testing) puts MP4 first.
  const sources = useMemo(() => {
    const list = [...info.sources];
    if (engineOverride === 'mp4') list.sort((a, b) => Number(b.type === 'mp4') - Number(a.type === 'mp4'));
    return list;
  }, [info.sources, engineOverride]);

  const [sourceIndex, setSourceIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [buffering, setBuffering] = useState(true);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);
  const [notice, setNotice] = useState('');
  const [resumedAt, setResumedAt] = useState(0);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(info.durationSeconds);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [captionIndex, setCaptionIndex] = useState<number>(() => {
    const pref = readCaptionPreference();
    if (pref === 'off') return -1;
    const byPref = pref ? info.captions.findIndex((c) => c.language === pref) : -1;
    if (byPref >= 0) return byPref;
    return info.captions.findIndex((c) => c.default);
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [menu, setMenu] = useState<'captions' | 'source' | null>(null);
  const [reconnectIn, setReconnectIn] = useState<number | 'offline' | null>(null);

  const titleId = info.titleId;
  const episodeId = info.episode?.id;
  const next = info.nextEpisode;
  const previous = info.previousEpisode;
  const source = sources[sourceIndex];

  const persist = useCallback(
    // `element`: the video captured by an effect. On unmount React clears videoRef before
    // effect cleanups run, so the save on leaving would otherwise find no video at all.
    (force = false, element?: HTMLVideoElement | null) => {
      const video = element ?? videoRef.current;
      // Nothing loaded (HAVE_NOTHING): the element was just reset, its 0:00 is not a position.
      if (!video || !startedRef.current || video.readyState === 0) return;
      const now = Date.now();
      if (!force && now - lastSaveRef.current < SAVE_EVERY_MS) return;
      lastSaveRef.current = now;
      const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : info.durationSeconds;
      const watchedAt = watchedAtRef.current || now;
      const entry = {
        titleId,
        episodeId,
        kind: info.kind,
        titleName: info.titleName,
        episodeLabel: episodeLabel(info),
        backdrop: info.backdrop,
        position: video.currentTime,
        duration: d,
      };
      // Stamped with when it was watched, so a late save (a paused tab closing) cannot
      // overwrite newer progress or rank above what was watched since.
      saveProgress(entry, watchedAt);
      // Into the end credits: the next episode moves to the front of Continue Watching,
      // but only when it can be played.
      if (next?.available !== false && next && !queuedNextRef.current && isFinished(entry)) {
        queuedNextRef.current = true;
        queueNextEpisode(
          {
            titleId,
            episodeId: next.id,
            kind: info.kind,
            titleName: info.titleName,
            episodeLabel: `${episodeCode(next)} ${next.name}`,
            backdrop: info.backdrop,
            duration: Math.max(1, info.durationSeconds),
          },
          watchedAt,
        );
      }
    },
    [info, titleId, episodeId, next],
  );

  const persistRef = useRef(persist);
  persistRef.current = persist;

  const stopHeartbeat = () => {
    window.clearInterval(heartbeatRef.current);
    heartbeatRef.current = undefined;
  };

  const fail = useCallback(
    (err: PlayerError) => {
      const video = videoRef.current;
      if (video && video.currentTime > 0) positionRef.current = video.currentTime;
      stopHeartbeat();
      reporterRef.current?.send('error', { errorCode: err.code, errorMessage: err.message });
      failedSourcesRef.current.add(sourceIndex);
      // Before anything has played, quietly move on to the next source the owner assigned.
      const fallback = sources.findIndex((_, i) => i > sourceIndex && !failedSourcesRef.current.has(i));
      if (!startedRef.current && fallback >= 0) {
        setNotice(`Source ${sourceIndex + 1} did not load, so we switched to Source ${fallback + 1}.`);
        setSourceIndex(fallback);
        return;
      }
      // Stop the engine so it cannot resume behind the error message; Try Again re-attaches.
      hlsRef.current?.stopLoad();
      video?.pause();
      setError(err);
      setStatus('error');
      setBuffering(false);
    },
    [sourceIndex, sources],
  );

  // Attach the current source. Runs again on Try Again and when the source changes.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let cancelIntroWait = () => {};
    // One playback per film or episode on this page: a retry or reconnect reuses its ID,
    // so the server counts one start and credits watch time from one clock.
    // This film or episode's own save; by cleanup time persistRef may already hold the next one's.
    const saveThis = persistRef.current;
    const same = reporterRef.current?.covers(titleId, episodeId) ?? false;
    const reporter = same ? reporterRef.current! : new PlaybackReporter(titleId, episodeId);
    reporterRef.current = reporter;
    if (!same) {
      // Another film or episode in the same player: its own clock and queue.
      queuedNextRef.current = false;
      watchedAtRef.current = 0;
      lastTimeRef.current = 0;
    }
    startedRef.current = false;
    setStatus('loading');
    setBuffering(true);
    setError(null);
    const fromProgress = positionRef.current === 0;
    const startAt = fromProgress ? resumePosition(titleId, episodeId) : positionRef.current;

    const onLoadedMetadata = () => {
      if (startAt > 0 && startAt < video.duration - 1) {
        video.currentTime = startAt;
        if (fromProgress && attempt === 0) setResumedAt(startAt);
      }
      // Autoplay waits for the first-visit intro to finish (immediate otherwise).
      cancelIntroWait = afterIntro(() => {
        if (cancelled) return;
        video.play().catch((err: unknown) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === 'NotAllowedError') {
            setStatus('needs-gesture');
            setBuffering(false);
          }
        });
      });
    };
    video.addEventListener('loadedmetadata', onLoadedMetadata);

    const attach = async () => {
      if (!source) return fail({ code: 'no_source', message: 'This title has no playable video yet.' });
      if (source.type === 'mp4') {
        setEngine('mp4');
        video.src = source.url;
        return;
      }
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
      if (engineOverride !== 'hls.js' && nativeHls) {
        setEngine('native-hls');
        video.src = source.url;
        return;
      }
      let HlsClass: typeof Hls;
      try {
        HlsClass = (await import('hls.js/light')).default;
      } catch {
        if (!cancelled) fail({ code: 'player_load_failed', message: 'The video player could not be loaded. Check your connection.' });
        return;
      }
      if (cancelled) return;
      if (!HlsClass.isSupported()) {
        return fail({ code: 'hls_unsupported', message: 'This browser cannot play streaming video.' });
      }
      const hls = new HlsClass({ enableWorker: true, capLevelToPlayerSize: true });
      hlsRef.current = hls;
      let recoveredMedia = false;
      hls.on(HlsClass.Events.ERROR, (_event, data) => {
        if (!data.fatal || cancelled) return;
        if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
          recoveredMedia = true;
          hls.recoverMediaError();
          return;
        }
        fail({ code: `hls_${data.type}`, message: HLS_ERRORS[data.type] ?? 'The video stream stopped unexpectedly.' });
      });
      setEngine('hls.js');
      hls.loadSource(source.url);
      hls.attachMedia(video);
    };
    void attach();

    return () => {
      cancelled = true;
      cancelIntroWait();
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      stopHeartbeat();
      if (startedRef.current && !video.paused && !video.ended) reporter.send('pause', {}, true);
      saveThis(true, video); // The last position, before the element is reset below.
      if (video.currentTime > 0) positionRef.current = video.currentTime;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, sourceIndex, titleId, episodeId, engineOverride]);

  // Media element events: analytics, progress and UI state.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onPlaying = () => {
      setBuffering(false);
      setStatus('playing');
      hasPlayedRef.current = true;
      reconnectsRef.current = 0;
      watchedAtRef.current = Date.now();
      const reporter = reporterRef.current;
      if (!reporter) return;
      if (!startedRef.current) {
        startedRef.current = true;
        reporter.send('start');
      } else {
        reporter.send('heartbeat');
      }
      if (heartbeatRef.current === undefined) {
        heartbeatRef.current = window.setInterval(() => {
          if (!video.paused && !video.ended) reporterRef.current?.send('heartbeat');
        }, HEARTBEAT_INTERVAL_MS);
      }
    };
    const onPause = () => {
      if (video.ended) return;
      setStatus((s) => (s === 'error' || s === 'loading' ? s : 'paused'));
      stopHeartbeat();
      if (startedRef.current) reporterRef.current?.send('pause');
      persist(true);
    };
    const onEnded = () => {
      stopHeartbeat();
      setStatus('ended');
      if (startedRef.current) reporterRef.current?.send('end');
      watchedAtRef.current = Date.now();
      persist(true); // Also queues the next episode in Continue Watching.
      if (next && next.available !== false) setCountdown(UP_NEXT_SECONDS);
    };
    const onTimeUpdate = () => {
      if (video.currentTime > 0) positionRef.current = video.currentTime;
      // Only real viewing moves the "watched at" stamp.
      if (!video.paused && !video.seeking && video.currentTime !== lastTimeRef.current) watchedAtRef.current = Date.now();
      lastTimeRef.current = video.currentTime;
      setTime(video.currentTime);
      persist(false);
    };
    const onSeeked = () => {
      // A completed seek is a deliberate choice, including Start Over at 0:00.
      if (!startedRef.current) return;
      watchedAtRef.current = Date.now();
      persist(true);
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') persist(true);
    };
    const onDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
    };
    const onProgress = () => {
      const b = video.buffered;
      setBufferedEnd(b.length ? b.end(b.length - 1) : 0);
    };
    const onVolume = () => {
      setMuted(video.muted);
      setVolume(video.volume);
    };
    const onWaiting = () => setBuffering(true);
    const onCanPlay = () => setBuffering(false);
    const onError = () => {
      if (hlsRef.current) return; // hls.js reports its own errors.
      const mediaError = video.error;
      if (!mediaError || !video.getAttribute('src')) return;
      fail(MEDIA_ERRORS[mediaError.code] ?? { code: 'media_unknown', message: 'The video could not be played.' });
    };
    const onPageHide = () => {
      persist(true);
      if (startedRef.current && !video.paused) reporterRef.current?.send('pause', {}, true);
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('seeked', onSeeked);
    document.addEventListener('visibilitychange', onHidden);
    video.addEventListener('durationchange', onDuration);
    video.addEventListener('loadedmetadata', onDuration);
    video.addEventListener('progress', onProgress);
    video.addEventListener('volumechange', onVolume);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onError);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      persist(true, video); // Usually already saved by the source cleanup above; harmless then.
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('seeked', onSeeked);
      document.removeEventListener('visibilitychange', onHidden);
      video.removeEventListener('durationchange', onDuration);
      video.removeEventListener('loadedmetadata', onDuration);
      video.removeEventListener('progress', onProgress);
      video.removeEventListener('volumechange', onVolume);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onError);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [fail, info, next, persist, titleId]);

  // Stall watchdog: if the video should be playing (not paused, not ended) but its time
  // has not moved for stallMs, report it instead of showing a frozen frame forever. This
  // catches media requests that hang or fail without a fatal error event.
  useEffect(() => {
    if (status === 'error' || status === 'ended' || status === 'needs-gesture') return;
    const video = videoRef.current;
    if (!video) return;
    let lastTime = video.currentTime;
    let still = 0;
    const tick = 1000;
    const timer = window.setInterval(() => {
      const waitingToPlay = !video.paused && !video.ended;
      if (!waitingToPlay || video.currentTime !== lastTime) {
        still = 0;
        lastTime = video.currentTime;
        return;
      }
      still += tick;
      if (still >= stallMs) {
        still = 0;
        fail({ code: 'stalled', message: 'The video stopped loading. Your connection or the video source may be unavailable.' });
      }
    }, tick);
    return () => window.clearInterval(timer);
  }, [status, stallMs, fail, sourceIndex, attempt]);

  // Reconnect by itself after a network failure during playback: at once when the browser
  // reports it is back online, otherwise after a few growing delays. Try Again stays
  // available throughout; a source that keeps failing ends at the error message.
  useEffect(() => {
    if (status !== 'error' || !error || !hasPlayedRef.current || !RECONNECTABLE.has(error.code)) {
      setReconnectIn(null);
      return;
    }
    const retry = () => {
      failedSourcesRef.current.clear();
      setAttempt((n) => n + 1);
    };
    const onOnline = () => retry();
    window.addEventListener('online', onOnline);
    if (!navigator.onLine) {
      setReconnectIn('offline');
      return () => window.removeEventListener('online', onOnline);
    }
    const delay = RECONNECT_DELAYS[reconnectsRef.current];
    if (delay === undefined) {
      setReconnectIn(null);
      return () => window.removeEventListener('online', onOnline);
    }
    reconnectsRef.current += 1;
    setReconnectIn(delay);
    const timer = window.setTimeout(retry, delay * 1000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [status, error]);

  const playNext = useCallback(() => {
    if (next) navigate(watchPath(titleId, next.id), { replace: true });
  }, [navigate, next, titleId]);

  // "Up next" countdown after an episode ends.
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      playNext();
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown, playNext]);

  // Hide transient notices after a few seconds.
  useEffect(() => {
    if (!resumedAt) return;
    const timer = window.setTimeout(() => setResumedAt(0), 6000);
    return () => window.clearTimeout(timer);
  }, [resumedAt]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 8000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Caption track selection (applies again when tracks are re-attached).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const apply = () => {
      Array.from(video.textTracks).forEach((track, i) => {
        if (track.kind === 'captions' || track.kind === 'subtitles') track.mode = i === captionIndex ? 'showing' : 'disabled';
      });
    };
    apply();
    video.textTracks.addEventListener('addtrack', apply);
    return () => video.textTracks.removeEventListener('addtrack', apply);
  }, [captionIndex, attempt, sourceIndex]);

  const chooseCaptions = (index: number) => {
    setCaptionIndex(index);
    writeCaptionPreference(index < 0 ? 'off' : info.captions[index].language);
    setMenu(null);
  };

  // Fullscreen state.
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!container || !video) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (container.requestFullscreen) {
      container.requestFullscreen().catch(() => video.webkitEnterFullscreen?.());
    } else {
      video.webkitEnterFullscreen?.(); // iPhone Safari: the system player takes over.
    }
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => setStatus('needs-gesture'));
    } else {
      video.pause();
    }
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.max(0, Math.min(end, seconds));
    setTime(video.currentTime);
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (video) video.muted = !video.muted;
  }, []);

  // Keyboard: Space/K play-pause, F fullscreen, C captions, M mute, arrows seek 10 s.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && target.closest('input, select, textarea, button, a, [role="menu"]')) return;
      const video = videoRef.current;
      if (!video) return;
      switch (event.key) {
        case ' ':
        case 'k':
          event.preventDefault();
          togglePlay();
          break;
        case 'f':
          event.preventDefault();
          toggleFullscreen();
          break;
        case 'm':
          toggleMute();
          break;
        case 'c':
          if (info.captions.length) chooseCaptions(captionIndex >= 0 ? -1 : Math.max(0, info.captions.findIndex((c) => c.default)));
          break;
        case 'ArrowRight':
          event.preventDefault();
          seekTo(video.currentTime + 10);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          seekTo(video.currentTime - 10);
          break;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toggleFullscreen, togglePlay, toggleMute, seekTo, captionIndex, info.captions]);

  // Controls fade while video plays and nothing moves; any pointer, touch or key brings them back.
  useEffect(() => {
    if (status !== 'playing' || menu) {
      setControlsVisible(true);
      return;
    }
    let timer = window.setTimeout(() => setControlsVisible(false), 3000);
    const wake = () => {
      setControlsVisible(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setControlsVisible(false), 3000);
    };
    const container = containerRef.current;
    container?.addEventListener('pointermove', wake);
    container?.addEventListener('focusin', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      container?.removeEventListener('pointermove', wake);
      container?.removeEventListener('focusin', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [status, menu]);

  // Mouse: click the picture to play/pause. Touch: tap shows or hides the controls.
  const onSurfacePointerUp = (event: PointerEvent) => {
    if (event.target !== event.currentTarget) return;
    if (menu) {
      setMenu(null);
      return;
    }
    if (event.pointerType === 'mouse') togglePlay();
    else setControlsVisible((v) => !v || status !== 'playing');
  };

  const label = episodeLabel(info);
  const backPath = `/title/${encodeURIComponent(titleId)}`;
  const nearEnd = !!next && next.available !== false && duration > 0 && duration - time <= SHOW_NEXT_BEFORE_END_SECONDS;
  const playing = status === 'playing';
  const showControls = controlsVisible || status !== 'playing';
  const progressPct = duration > 0 ? (time / duration) * 100 : 0;
  // Captions sit above the control bar while it is shown (it covers the bottom of the
  // picture, which on a phone is a large share of it), then return to their usual place.
  useEffect(() => {
    const video = videoRef.current;
    const container = containerRef.current;
    if (!video || !container) return;
    const place = () => {
      const bar = container.querySelector<HTMLElement>('.player__controls');
      const videoBox = video.getBoundingClientRect();
      let line: number | null = null;
      if (showControls && bar && videoBox.height > 0) {
        const covered = videoBox.bottom - bar.getBoundingClientRect().top + 6;
        if (covered > 0) line = Math.max(10, Math.min(95, ((videoBox.height - covered) / videoBox.height) * 100));
      }
      Array.from(video.textTracks).forEach((track) => {
        if (track.mode !== 'showing' || !track.cues) return;
        Array.from(track.cues).forEach((cue) => {
          if (!(cue instanceof VTTCue)) return;
          if (line === null) {
            cue.snapToLines = true;
            cue.line = 'auto';
          } else {
            cue.snapToLines = false;
            cue.lineAlign = 'end';
            cue.line = Math.round(line);
          }
        });
      });
    };
    place();
    const tracks = Array.from(video.textTracks);
    tracks.forEach((track) => track.addEventListener('cuechange', place));
    window.addEventListener('resize', place);
    return () => {
      tracks.forEach((track) => track.removeEventListener('cuechange', place));
      window.removeEventListener('resize', place);
    };
  }, [showControls, captionIndex, attempt, sourceIndex]);

  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      className={`player${showControls ? '' : ' player--idle'}`}
      data-testid="player"
      data-status={status}
      data-engine={engine ?? ''}
      data-source-index={sourceIndex}
    >
      <video
        ref={videoRef}
        className="player__video"
        playsInline
        preload="metadata"
        poster={info.backdrop?.src}
        data-testid="video"
        aria-label={label ? `${info.titleName}, ${label}` : info.titleName}
      >
        {info.captions.map((track) => (
          <track key={track.url} kind="captions" src={track.url} srcLang={track.language} label={track.label} />
        ))}
      </video>

      <div className="player__surface" onPointerUp={onSurfacePointerUp} aria-hidden="true" />

      <div className="player__top">
        <Link to={backPath} className="player__icon-button" aria-label={`Back to ${info.titleName}`} data-testid="player-back">
          <Icon name="back" size={22} />
        </Link>
        <div className="player__heading">
          <h1 className="player__title">{info.titleName}</h1>
          {label && (
            <p className="player__episode" data-testid="episode-label">
              {label}
            </p>
          )}
        </div>
      </div>

      {buffering && status !== 'error' && status !== 'needs-gesture' && status !== 'paused' && (
        <div className="player__center" aria-hidden="true">
          <span className="spinner spinner--large" />
        </div>
      )}

      {(status === 'needs-gesture' || status === 'paused') && (
        <div className="player__center">
          <button
            type="button"
            className="player__big-play"
            onClick={togglePlay}
            aria-label={status === 'paused' ? 'Resume' : 'Play'}
            data-testid="tap-to-play"
          >
            <Icon name="play" size={34} />
          </button>
        </div>
      )}

      {(resumedAt > 0 || notice) && status !== 'error' && (
        <div className="player__toast" role="status" data-testid={notice ? 'source-notice' : 'resume-notice'}>
          {notice || `Resumed at ${formatClock(resumedAt)}`}
          {!notice && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                seekTo(0);
                setResumedAt(0);
              }}
            >
              Start Over
            </button>
          )}
        </div>
      )}

      {nearEnd && status !== 'ended' && status !== 'error' && next && (
        <button type="button" className="button button--primary player__next" onClick={playNext} data-testid="next-episode">
          Next Episode
          <Icon name="next" size={18} />
        </button>
      )}

      <div className="player__controls" data-testid="player-controls">
        <div className="seek">
          <span className="seek__buffered" style={{ width: `${bufferedPct}%` }} aria-hidden="true" />
          <span className="seek__played" style={{ width: `${progressPct}%` }} aria-hidden="true" />
          <input
            className="seek__input"
            type="range"
            min={0}
            max={duration || 0}
            step={1}
            value={Math.min(time, duration || 0)}
            onChange={(e: ChangeEvent<HTMLInputElement>) => seekTo(Number(e.target.value))}
            aria-label="Seek"
            aria-valuetext={`${formatClock(time)} of ${formatClock(duration)}`}
            disabled={!duration || status === 'error'}
            data-testid="seek"
          />
        </div>
        <div className="player__bar">
          <button type="button" className="player__icon-button" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} data-testid="play-pause">
            <Icon name={playing ? 'pause' : 'play'} size={24} />
          </button>
          <button type="button" className="player__icon-button hide-narrow" onClick={() => seekTo(time - 10)} aria-label="Back 10 seconds">
            <Icon name="replay" size={22} />
          </button>
          <button type="button" className="player__icon-button hide-narrow" onClick={() => seekTo(time + 10)} aria-label="Forward 10 seconds">
            <Icon name="forward" size={22} />
          </button>
          <button type="button" className="player__icon-button hide-narrow" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} aria-pressed={muted}>
            <Icon name={muted || volume === 0 ? 'muted' : 'volume'} size={22} />
          </button>
          <input
            className="volume hide-narrow hide-touch"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const video = videoRef.current;
              if (!video) return;
              video.volume = Number(e.target.value);
              video.muted = video.volume === 0;
            }}
            aria-label="Volume"
          />
          <span className="player__time" data-testid="time">
            {formatClock(time)} <span className="muted">/ {formatClock(duration)}</span>
          </span>
          <span className="player__spacer" />
          {previous && (
            <Link to={watchPath(titleId, previous.id)} replace className="player__icon-button hide-narrow" aria-label={`Previous episode: ${episodeCode(previous)} ${previous.name}`} data-testid="previous-episode">
              <Icon name="previous" size={22} />
            </Link>
          )}
          {next && (
            <Link to={watchPath(titleId, next.id)} replace className="player__icon-button" aria-label={`Next episode: ${episodeCode(next)} ${next.name}`} data-testid="next-episode-control">
              <Icon name="next" size={22} />
            </Link>
          )}
          {info.captions.length > 0 && (
            <div className="player__menu-anchor">
              <button
                type="button"
                className={`player__icon-button${captionIndex >= 0 ? ' is-on' : ''}`}
                aria-label="Captions"
                aria-haspopup="menu"
                aria-expanded={menu === 'captions'}
                onClick={() => setMenu((m) => (m === 'captions' ? null : 'captions'))}
                data-testid="captions-toggle"
                data-captions={captionIndex >= 0 ? info.captions[captionIndex].language : 'off'}
              >
                <Icon name="captions" size={22} />
              </button>
              {menu === 'captions' && (
                <ul className="player__menu" role="menu" aria-label="Captions">
                  <li role="none">
                    <button type="button" role="menuitemradio" aria-checked={captionIndex < 0} onClick={() => chooseCaptions(-1)}>
                      Off
                    </button>
                  </li>
                  {info.captions.map((c, i) => (
                    <li role="none" key={c.url}>
                      <button type="button" role="menuitemradio" aria-checked={captionIndex === i} onClick={() => chooseCaptions(i)} data-testid={`captions-${c.language}`}>
                        {c.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {sources.length > 1 && (
            <div className="player__menu-anchor">
              <button
                type="button"
                className="player__icon-button"
                aria-label="Video source"
                aria-haspopup="menu"
                aria-expanded={menu === 'source'}
                onClick={() => setMenu((m) => (m === 'source' ? null : 'source'))}
                data-testid="source-toggle"
              >
                <Icon name="settings" size={22} />
              </button>
              {menu === 'source' && (
                <ul className="player__menu" role="menu" aria-label="Video source">
                  {sources.map((s, i) => (
                    <li role="none" key={s.id}>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={sourceIndex === i}
                        onClick={() => {
                          setMenu(null);
                          failedSourcesRef.current.delete(i);
                          if (i !== sourceIndex) setSourceIndex(i);
                        }}
                        data-testid={`source-option-${i}`}
                      >
                        {sourceName(s, i)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <button type="button" className="player__icon-button" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'} data-testid="fullscreen-toggle">
            <Icon name={isFullscreen ? 'exitFullscreen' : 'fullscreen'} size={22} />
          </button>
        </div>
      </div>

      {status === 'ended' && next && next.available === false && (
        <div className="player__overlay" role="status" data-testid="up-next-unavailable">
          <p className="eyebrow">Up next</p>
          <p className="player__overlay-title">
            {episodeCode(next)} {next.name}
          </p>
          <p>This episode is not available to watch yet.</p>
          <div className="actions">
            <Link to={backPath} className="button button--primary">
              Back to Episodes
            </Link>
          </div>
        </div>
      )}

      {status === 'ended' && next && countdown !== null && (
        <div className="player__overlay" role="dialog" aria-label="Up next" data-testid="up-next">
          <p className="eyebrow">Up next</p>
          <p className="player__overlay-title">
            {episodeCode(next)} {next.name}
          </p>
          <p>Starting in {countdown} seconds.</p>
          <div className="actions">
            <button type="button" className="button button--primary" onClick={playNext} data-testid="play-next-now">
              <Icon name="play" size={18} /> Play Next Episode
            </button>
            <button type="button" className="button button--ghost" onClick={() => setCountdown(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {status === 'error' && error && (
        <div className="player__overlay" role="alert" data-testid="player-error" data-code={error.code}>
          <Icon name="alert" size={30} className="player__overlay-icon" />
          <p className="player__overlay-title">{reconnectIn === null ? 'This video can’t play right now' : 'Connection lost'}</p>
          <p>
            {reconnectIn === 'offline'
              ? 'You are offline. Playback continues from the same moment when the connection returns.'
              : reconnectIn !== null
                ? `Trying again in ${reconnectIn} s from the same moment. You can also try now.`
                : error.message}
          </p>
          <p className="status__code">Code: {error.code}</p>
          <div className="actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => {
                failedSourcesRef.current.clear();
                setAttempt((n) => n + 1);
              }}
              data-testid="try-again"
            >
              <Icon name="refresh" size={18} /> Try Again
            </button>
            {sources.length > 1 && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  const nextIndex = (sourceIndex + 1) % sources.length;
                  failedSourcesRef.current.clear();
                  setSourceIndex(nextIndex);
                  setAttempt((n) => n + 1);
                }}
                data-testid="try-other-source"
              >
                Try Source {((sourceIndex + 1) % sources.length) + 1}
              </button>
            )}
            <Link to={backPath} className="button button--ghost">
              Back to Details
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
