import { formatInteger } from '../lib/format';
import { privateApi } from './client';
import { Card, Empty, InlineError, Stat, TimeAgo, usePoll } from './ui';

/** Live viewers (sessions with a heartbeat in the last 45 seconds) and recent errors. */
export function LiveCard() {
  const { data, error, refresh } = usePoll(() => privateApi.live(), 10_000);
  const max = Math.max(1, ...(data?.byTitle.map((t) => t.viewers) ?? [0]));
  return (
    <Card
      title="Live now"
      testId="live-card"
      actions={data && <span className="muted small">Updated <TimeAgo ms={data.at} /></span>}
    >
      <InlineError error={error} onRetry={() => void refresh()} />
      <div className="stat-grid">
        <Stat label="Watching now" value={data?.watchingNow ?? '—'} unit={data ? (data.watchingNow === 1 ? 'viewer' : 'viewers') : undefined} testId="watching-now" />
        <Stat
          label="Playback errors, last hour"
          value={data?.errorsLastHour ?? '—'}
          tone={data && data.errorsLastHour > 0 ? 'warn' : undefined}
          testId="errors-last-hour"
        />
      </div>
      <h3 className="card__subtitle">Viewers by title</h3>
      {data && data.byTitle.length === 0 && <Empty>Nobody is watching right now.</Empty>}
      {data && data.byTitle.length > 0 && (
        <ul className="bar-list" aria-label="Viewers by title">
          {data.byTitle.map((t) => (
            <li key={t.titleName} className="bar-list__item">
              <span className="bar-list__label">{t.titleName}</span>
              <span className="bar-list__track" aria-hidden="true">
                <span className="bar-list__fill" style={{ width: `${(t.viewers / max) * 100}%` }} />
              </span>
              <span className="bar-list__value">{formatInteger(t.viewers)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
