import { Link, useParams, useSearchParams } from 'react-router';

import { api, ApiError } from '../api';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { useAsync, useDocumentTitle } from '../lib/useAsync';
import { episodeLabel, Player, type EngineOverride } from '../player/Player';

function parseEngine(value: string | null): EngineOverride {
  return value === 'native' || value === 'hls.js' || value === 'mp4' ? value : null;
}

export default function WatchPage() {
  const { titleId = '' } = useParams();
  const [params] = useSearchParams();
  const episodeId = params.get('episode') ?? undefined;
  // Optional ?engine=native|hls.js|mp4 forces a playback path (used for testing).
  const engine = parseEngine(params.get('engine'));
  const { data, error, loading, reload } = useAsync(() => api.playback(titleId, episodeId), [titleId, episodeId]);
  useDocumentTitle(data ? [data.titleName, episodeLabel(data)].filter(Boolean).join(' · ') : 'Watch');

  if (loading && !data) return <Loading label="Preparing your video…" />;
  if (error) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <EmptyState title="This video is not available.">
          <Link to="/" className="button button--ghost">
            Go to the home page
          </Link>
        </EmptyState>
      );
    }
    return <ErrorState message={error.message} onRetry={reload} />;
  }
  if (!data) return null;
  return (
    <div className="watch">
      <Player key={`${data.titleId}/${data.episode?.id ?? ''}`} info={data} engineOverride={engine} />
    </div>
  );
}
