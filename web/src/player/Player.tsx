import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type Hls from 'hls.js';

import type { PlaybackInfo } from '../api';
import { formatClock } from '../lib/format';
import { resumePosition, saveProgress } from '../lib/progress';
import { HEARTBEAT_INTERVAL_MS, PlaybackReporter } from './analytics';

export type EngineOverride = 'native' | 'hls.js' | 'mp4' | null;
type Engine = 'native-hls' | 'hls.js' | 'mp4';
type Status = 'loading' | 'playing' | 'paused' | 'needs-gesture' | 'ended' | 'error';

const UP_NEXT_SECONDS = 10;
const SHOW_NEXT_BEFORE_END_SECONDS = 20;
const SAVE_EVERY_MS = 5_000;

const MEDIA_ERRORS: Record<number, { code: string; message: string }> = {
  1: { code: 'media_aborted', message: 'Playback was interrupted.' },
  2: { code: 'media_network', message: 'A network problem stopped the video.' },
  3: { code: 'media_decode', message: 'This video could not be decoded on this device.' },
  4: { code: 'media_unsupported', message: 'This video format is not supported by your browser.' },
};

export function episodeLabel(info: PlaybackInfo): string | undefined {
  return info.episode ? `S${info.episode.season}:E${info.episode.episode} ${info.episode.name}` : undefined;
}

function watchPath(titleId: string, episodeId?: string) {
  return episodeId ? `/watch/${titleId}?episode=${encodeURIComponent(episodeId)}` : `/watch/${titleId}`;
}

export function Player({ info, engineOverride }: { info: PlaybackInfo; engineOverride: EngineOverride }) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const reporterRef = useRef<PlaybackReporter | null>(null);
  const startedRef = useRef(false);
  const heartbeatRef = useRef<number | undefined>(undefined);
  const lastSaveRef = useRef(0);
  const positionRef = useRef(0);

  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [buffering, setBuffering] = useState(true);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [resumedAt, setResumedAt] = useState(0);
  const [nearEnd, setNearEnd] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [idle, setIdle] = useState(false);

  const titleId = info.titleId;
  const episodeId = info.episode?.id;
  const next = info.nextEpisode;
  const hlsSource = info.sources.find((s) => s.type === 'hls');
  const mp4Source = info.sources.find((s) => s.type === 'mp4');

  const persist = useCallback(
    (force = false) => {
      const video = videoRef.current;
      if (!video || !startedRef.current) return;
      const now = Date.now();
      if (!force && now - lastSaveRef.current < SAVE_EVERY_MS) return;
      lastSaveRef.current = now;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : info.durationSeconds;
      saveProgress({
        titleId,
        episodeId,
        kind: info.kind,
        titleName: info.titleName,
        episodeLabel: episodeLabel(info),
        backdrop: info.backdrop,
        position: video.currentTime,
        duration,
      });
    },
    [info, titleId, episodeId],
  );

  const stopHeartbeat = () => {
    window.clearInterval(heartbeatRef.current);
    heartbeatRef.current = undefined;
  };

  const fail = useCallback((code: string, message: string) => {
    const video = videoRef.current;
    if (video) positionRef.current = video.currentTime || positionRef.current;
    stopHeartbeat();
    setError({ code, message });
    setStatus('error');
    reporterRef.current?.send('error', { errorCode: code, errorMessage: message });
  }, []);

  // Attach the media source. Runs again (with a fresh playback session) on Try Again.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    const reporter = new PlaybackReporter(titleId, episodeId);
    reporterRef.current = reporter;
    startedRef.current = false;
    setStatus('loading');
    setBuffering(true);
    setError(null);
    const startAt = attempt === 0 ? resumePosition(titleId, episodeId) : positionRef.current;

    const onLoadedMetadata = () => {
      if (startAt > 0 && startAt < video.duration - 1) {
        video.currentTime = startAt;
        if (attempt === 0) setResumedAt(startAt);
      }
      video.play().catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === 'NotAllowedError') setStatus('needs-gesture');
      });
    };
    video.addEventListener('loadedmetadata', onLoadedMetadata);

    const attach = async () => {
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
      if (engineOverride === 'mp4' || !hlsSource) {
        if (!mp4Source) return fail('no_source', 'This title has no playable video yet.');
        setEngine('mp4');
        video.src = mp4Source.url;
        return;
      }
      if (engineOverride !== 'hls.js' && nativeHls) {
        setEngine('native-hls');
        video.src = hlsSource.url;
        return;
      }
      let HlsClass: typeof Hls;
      try {
        HlsClass = (await import('hls.js/light')).default;
      } catch {
        if (cancelled) return;
        if (mp4Source) {
          setEngine('mp4');
          video.src = mp4Source.url;
          return;
        }
        return fail('player_load_failed', 'The video player could not be loaded.');
      }
      if (cancelled) return;
      if (!HlsClass.isSupported()) {
        if (mp4Source) {
          setEngine('mp4');
          video.src = mp4Source.url;
          return;
        }
        return fail('hls_unsupported', 'This browser cannot play streaming video.');
      }
      const hls = new HlsClass({ enableWorker: true, capLevelToPlayerSize: true });
      hlsRef.current = hls;
      hls.on(HlsClass.Events.ERROR, (_event, data) => {
        if (data.fatal) fail(`hls_${data.type}`, 'The video stream stopped unexpectedly.');
      });
      setEngine('hls.js');
      hls.loadSource(hlsSource.url);
      hls.attachMedia(video);
    };
    void attach();

    return () => {
      cancelled = true;
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      stopHeartbeat();
      if (startedRef.current && !video.paused && !video.ended) {
        reporter.send('pause', {}, true);
      }
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, titleId, episodeId, engineOverride]);

  // Media element events: analytics, progress, and UI state.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onPlaying = () => {
      setBuffering(false);
      setStatus('playing');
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
      setStatus((s) => (s === 'error' ? s : 'paused'));
      stopHeartbeat();
      if (startedRef.current) reporterRef.current?.send('pause');
      persist(true);
    };
    const onEnded = () => {
      stopHeartbeat();
      setStatus('ended');
      if (startedRef.current) reporterRef.current?.send('end');
      persist(true);
      if (next) {
        // Put the next episode at the front of Continue Watching.
        saveProgress({
          titleId,
          episodeId: next.id,
          kind: info.kind,
          titleName: info.titleName,
          episodeLabel: `S${next.season}:E${next.episode} ${next.name}`,
          backdrop: info.backdrop,
          position: 0,
          duration: Math.max(1, info.durationSeconds),
        });
        setCountdown(UP_NEXT_SECONDS);
      }
    };
    const onTimeUpdate = () => {
      positionRef.current = video.currentTime;
      persist(false);
      const duration = video.duration;
      setNearEnd(!!next && Number.isFinite(duration) && duration - video.currentTime <= SHOW_NEXT_BEFORE_END_SECONDS);
    };
    const onWaiting = () => setBuffering(true);
    const onCanPlay = () => setBuffering(false);
    const onError = () => {
      if (hlsRef.current) return; // hls.js reports its own errors.
      const mediaError = video.error;
      if (!mediaError || !video.getAttribute('src')) return;
      const known = MEDIA_ERRORS[mediaError.code] ?? { code: 'media_unknown', message: 'The video could not be played.' };
      fail(known.code, known.message);
    };
    const onPageHide = () => {
      persist(true);
      if (startedRef.current && !video.paused) reporterRef.current?.send('pause', {}, true);
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onError);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      persist(true);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onError);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [fail, info, next, persist, titleId]);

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

  // Hide the resume notice after a few seconds.
  useEffect(() => {
    if (!resumedAt) return;
    const timer = window.setTimeout(() => setResumedAt(0), 6000);
    return () => window.clearTimeout(timer);
  }, [resumedAt]);

  // Caption visibility.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const apply = () => {
      for (const track of Array.from(video.textTracks)) {
        if (track.kind === 'captions' || track.kind === 'subtitles') track.mode = captionsOn ? 'showing' : 'hidden';
      }
    };
    apply();
    video.textTracks.addEventListener('addtrack', apply);
    return () => video.textTracks.removeEventListener('addtrack', apply);
  }, [captionsOn, attempt]);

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
      video.webkitEnterFullscreen?.(); // iPhone Safari.
    }
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) void video.play().catch(() => setStatus('needs-gesture'));
    else video.pause();
  }, []);

  // Keyboard shortcuts: Space/K play-pause, F fullscreen, C captions, arrows seek 10 s.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && (target.closest('input, select, textarea, button, a') || target === videoRef.current)) return;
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
        case 'c':
          setCaptionsOn((on) => !on);
          break;
        case 'ArrowRight':
          event.preventDefault();
          video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          video.currentTime = Math.max(0, video.currentTime - 10);
          break;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleFullscreen, togglePlay]);

  // Fade the overlay while video plays and the pointer is still.
  useEffect(() => {
    if (status !== 'playing') {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), 3000);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 3000);
    };
    const container = containerRef.current;
    container?.addEventListener('pointermove', wake);
    container?.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      container?.removeEventListener('pointermove', wake);
      container?.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [status]);

  const label = episodeLabel(info);
  const backPath = `/title/${titleId}`;

  return (
    <div
      ref={containerRef}
      className={`player${idle ? ' player--idle' : ''}`}
      data-testid="player"
      data-status={status}
      data-engine={engine ?? ''}
    >
      <video
        ref={videoRef}
        className="player__video"
        controls
        playsInline
        preload="metadata"
        poster={info.backdrop.src}
        data-testid="video"
        aria-label={label ? `${info.titleName}, ${label}` : info.titleName}
      >
        {info.captions.map((track) => (
          <track
            key={track.url}
            kind="captions"
            src={track.url}
            srcLang={track.language}
            label={track.label}
            default={track.default}
          />
        ))}
      </video>

      <div className="player__top">
        <Link to={backPath} className="button button--ghost button--small player__back" aria-label="Back to title details">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
            <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          Back
        </Link>
        <div className="player__heading">
          <h1 className="player__title">{info.titleName}</h1>
          {label && (
            <p className="player__episode" data-testid="episode-label">
              {label}
            </p>
          )}
        </div>
        <div className="player__tools">
          {info.captions.length > 0 && (
            <button
              type="button"
              className="button button--ghost button--small"
              aria-pressed={captionsOn}
              onClick={() => setCaptionsOn((on) => !on)}
              data-testid="captions-toggle"
            >
              {captionsOn ? 'Captions On' : 'Captions Off'}
            </button>
          )}
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={toggleFullscreen}
            data-testid="fullscreen-toggle"
          >
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>
        </div>
      </div>

      {buffering && status !== 'error' && status !== 'needs-gesture' && (
        <div className="player__center" aria-hidden="true">
          <span className="spinner spinner--large" />
        </div>
      )}

      {status === 'needs-gesture' && (
        <div className="player__center">
          <button
            type="button"
            className="button button--primary button--large"
            onClick={togglePlay}
            data-testid="tap-to-play"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22">
              <path d="M8 5v14l11-7z" fill="currentColor" />
            </svg>
            Play
          </button>
        </div>
      )}

      {resumedAt > 0 && status !== 'error' && (
        <div className="player__toast" role="status" data-testid="resume-notice">
          Resumed at {formatClock(resumedAt)}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              if (videoRef.current) videoRef.current.currentTime = 0;
              setResumedAt(0);
            }}
          >
            Start over
          </button>
        </div>
      )}

      {next && nearEnd && status !== 'ended' && status !== 'error' && (
        <button
          type="button"
          className="button button--primary player__next"
          onClick={playNext}
          data-testid="next-episode"
        >
          Next Episode
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
            <path d="M6 5v14l9-7zM16 5h2v14h-2z" fill="currentColor" />
          </svg>
        </button>
      )}

      {status === 'ended' && next && countdown !== null && (
        <div className="player__overlay" role="dialog" aria-label="Up next" data-testid="up-next">
          <p className="player__overlay-eyebrow">Up next</p>
          <p className="player__overlay-title">
            S{next.season}:E{next.episode} {next.name}
          </p>
          <p>Starting in {countdown} seconds.</p>
          <div className="hero__actions">
            <button type="button" className="button button--primary" onClick={playNext} data-testid="play-next-now">
              Play Next Episode
            </button>
            <button type="button" className="button button--ghost" onClick={() => setCountdown(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {status === 'error' && error && (
        <div className="player__overlay" role="alert" data-testid="player-error">
          <p className="player__overlay-title">Something went wrong</p>
          <p>{error.message}</p>
          <div className="hero__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => setAttempt((n) => n + 1)}
              data-testid="try-again"
            >
              Try Again
            </button>
            <Link to={backPath} className="button button--ghost">
              Back to details
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
