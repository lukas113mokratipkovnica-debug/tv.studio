import { Link, useParams, useSearchParams } from 'react-router';

import { api, ApiError, episodeCode, watchPath, type PlaybackInfo } from '../api';
import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { formatRuntime } from '../lib/format';
import { takePlayback } from '../lib/prefetch';
import { getProgress, isFinished } from '../lib/progress';
import { useAsync, useDocumentTitle } from '../lib/useAsync';
import { DEFAULT_STALL_MS, episodeLabel, Player, type EngineOverride } from '../player/Player';

function parseEngine(value: string | null): EngineOverride {
  return value === 'native' || value === 'hls.js' || value === 'mp4' ? value : null;
}

function parseStall(value: string | null): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 2000 && n <= 120_000 ? n : DEFAULT_STALL_MS;
}

/** Below the video: what is playing, previous/next, and the season's episodes (series). */
function WatchDetails({ info }: { info: PlaybackInfo }) {
  const title = useAsync(() => (info.kind === 'series' ? api.title(info.titleId) : Promise.resolve(null)), [info.titleId, info.kind]);
  const season = title.data?.seasons?.find((s) => s.season === info.episode?.season);
  return (
    <section className="watch__details">
      <div className="watch__heading">
        <div>
          <p className="eyebrow">{info.kind === 'series' ? 'Now playing' : 'Movie'}</p>
          <h2 className="watch__title">{info.titleName}</h2>
          {info.episode && <p className="watch__episode">{episodeLabel(info)}</p>}
        </div>
        <div className="actions">
          {info.previousEpisode && (
            <Link className="button button--ghost" to={watchPath(info.titleId, info.previousEpisode.id)} replace data-testid="watch-previous">
              <Icon name="previous" size={18} /> Previous
            </Link>
          )}
          {info.nextEpisode && (
            <Link className="button button--primary" to={watchPath(info.titleId, info.nextEpisode.id)} replace data-testid="watch-next">
              Next: {episodeCode(info.nextEpisode)} <Icon name="next" size={18} />
            </Link>
          )}
          <Link className="button button--ghost" to={`/title/${encodeURIComponent(info.titleId)}`}>
            Details
          </Link>
        </div>
      </div>
      {season && (
        <div className="watch__episodes">
          <h3 className="section-title">Season {season.season}</h3>
          <ol className="mini-episodes" data-testid="watch-episode-list">
            {season.episodes.map((e) => {
              const current = e.id === info.episode?.id;
              const progress = getProgress(info.titleId, e.id);
              return (
                <li key={e.id}>
                  <Link
                    to={watchPath(info.titleId, e.id)}
                    replace
                    className={`mini-episode${current ? ' is-current' : ''}${e.available ? '' : ' is-unavailable'}`}
                    aria-current={current ? 'true' : undefined}
                    data-testid="watch-episode-link"
                  >
                    <span className="mini-episode__thumb">
                      <Artwork image={e.still} alt="" sizes="160px" fallbackLabel={`Episode ${e.episode}`} />
                    </span>
                    <span className="mini-episode__text">
                      <span className="mini-episode__code">Episode {e.episode}</span>
                      <span className="mini-episode__name">{e.name}</span>
                      <span className="muted small">
                        {current ? 'Playing now' : progress && isFinished(progress) ? 'Watched' : e.available ? formatRuntime(e.runtimeMinutes) : 'Not available yet'}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

export default function WatchPage() {
  const { titleId = '' } = useParams();
  const [params] = useSearchParams();
  const episodeId = params.get('episode') ?? undefined;
  // Testing aids: ?engine=native|hls.js|mp4 forces a playback path; ?stall=ms shortens the stall watchdog.
  const engine = parseEngine(params.get('engine'));
  const stallMs = parseStall(params.get('stall'));
  const { data, error, loading, reload } = useAsync(
    () => takePlayback(titleId, episodeId) ?? api.playback(titleId, episodeId),
    [titleId, episodeId],
  );
  useDocumentTitle(data ? [data.titleName, episodeLabel(data)].filter(Boolean).join(' · ') : 'Watch');

  if (loading && !data) {
    return (
      <div className="watch">
        <div className="watch__stage watch__stage--placeholder">
          <Loading label="Preparing your video…" />
        </div>
      </div>
    );
  }
  if (error) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <div className="page">
          <EmptyState title="This video is not available.">
            <p className="muted">It may have been removed or is not published yet.</p>
            <div className="actions">
              <Link to="/" className="button button--primary">
                Go Home
              </Link>
              <Link to="/search" className="button button--ghost">
                Search
              </Link>
            </div>
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="page">
        <ErrorState message={error.message} code={error instanceof ApiError ? error.code : undefined} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;
  return (
    <div className="watch">
      <div className="watch__stage">
        <Player key={`${data.titleId}/${data.episode?.id ?? ''}`} info={data} engineOverride={engine} stallMs={stallMs} />
      </div>
      <WatchDetails info={data} />
    </div>
  );
}
