// Catalog Sync pieces shared by the Owner Panel page and the moderator health card.
import { useState, type FormEvent } from 'react';

import { formatTimestamp } from '../lib/format';
import { privateApi, type SyncHealth, type SyncItem, type SyncRun } from './client';
import { Card, Empty, InlineError, Stat, TimeAgo, usePoll } from './ui';

// ---- Shared labels (owner and moderator views) ----------------------------------------------

export const ITEM_STATUS: Record<SyncItem['status'], string> = {
  baseline: 'Baseline',
  new: 'New',
  needs_review: 'Needs review',
  duplicate: 'Duplicate',
  in_catalog: 'Already in catalog',
  matched: 'Matched',
  drafted: 'Draft created',
  published: 'Published',
  dismissed: 'Dismissed',
};

export const RUN_STATUS: Record<SyncRun['status'], string> = {
  running: 'Running',
  baseline: 'Baseline set',
  succeeded: 'Succeeded',
  failed: 'Failed',
  interrupted: 'Interrupted',
  skipped: 'Skipped',
};

export const TRIGGER: Record<SyncRun['trigger'], string> = {
  schedule: 'Daily schedule',
  manual: 'Run now',
  csv: 'CSV import',
  console: 'Server console',
};

export function runTone(status: SyncRun['status']) {
  return status === 'failed' || status === 'interrupted' ? 'badge--open' : status === 'skipped' || status === 'running' ? 'badge--acknowledged' : 'badge--resolved';
}

export function itemLabel(item: SyncItem): string {
  if (item.kind === 'episode') {
    const code = item.season && item.episode ? `S${item.season}:E${item.episode}` : 'Episode';
    return `${item.seriesTitle || item.title} · ${code}${item.episodeTitle ? ` · ${item.episodeTitle}` : ''}`;
  }
  return `${item.title}${item.year ? ` (${item.year})` : ''}`;
}

export const KIND: Record<SyncItem['kind'], string> = { movie: 'Film', series: 'Series', episode: 'Episode' };

export function scheduleText(h: SyncHealth): string {
  const s = h.schedule;
  if (!s.enabled) return 'Disabled on the server (DISCOVERY_SCHEDULE_ENABLED=false)';
  if (s.paused) return `Paused (daily at ${s.time} ${s.timeZone})`;
  return `Daily at ${s.time} ${s.timeZone}${s.runnerActive ? '' : ' (scheduler not running in this server process)'}`;
}

/** One line per listing the last successful check read, plus what it did not cover. */
export function coverageText(run: SyncRun | null): string {
  const c = run?.coverage;
  if (!run) return 'No successful check yet';
  if (!c?.listings?.length) return `${run.itemsSeen.toLocaleString('en-US')} listing items`;
  const listings = c.listings.map((l) => `${l.listing}: ${l.titles.toLocaleString('en-US')} titles`).join('; ');
  const episodes =
    c.seriesOpened !== undefined
      ? `; ${c.seriesOpened} on-air series opened, ${c.episodesAired ?? 0} aired episodes read` +
        `${c.episodesUpcomingSkipped ? `, ${c.episodesUpcomingSkipped} upcoming skipped` : ''}`
      : '';
  return `${listings}${episodes}.`;
}

function sourceText(h: SyncHealth): string {
  if (!h.source.configured) return 'No listing source configured';
  if (h.source.kind === 'partner_feed') return `Partner feed${h.source.label ? `: ${h.source.label}` : ''}`;
  return h.source.label;
}

/** At-a-glance health, shared by the owner page and the moderator card. */
export function SyncGlance({ health }: { health: SyncHealth }) {
  const last = health.lastSuccessfulRun;
  const failed = health.lastRun && (health.lastRun.status === 'failed' || health.lastRun.status === 'interrupted') ? health.lastRun : null;
  return (
    <>
      <div className="stat-grid stat-grid--4" data-testid="sync-glance">
        <Stat
          label="Last successful check"
          value={health.lastSuccessAt ? formatTimestamp(health.lastSuccessAt) : 'Never'}
          testId="sync-last-success"
        />
        <Stat
          label="Next scheduled check"
          value={health.schedule.nextRunAt ? formatTimestamp(health.schedule.nextRunAt) : health.schedule.paused ? 'Paused' : 'Not scheduled'}
          testId="sync-next-run"
        />
        <Stat label="Movies discovered" value={health.totals.moviesDiscovered} testId="sync-movies-discovered" />
        <Stat label="Series discovered" value={health.totals.seriesDiscovered} testId="sync-series-discovered" />
        <Stat
          label="Episodes added"
          value={health.totals.episodesAdded}
          unit={`of ${health.totals.episodesDiscovered.toLocaleString('en-US')} discovered`}
          testId="sync-episodes-added"
        />
        <Stat label="Titles published" value={health.totals.titlesPublished} testId="sync-published" />
        <Stat
          label="Awaiting review"
          value={health.pending.awaitingReview}
          tone={health.pending.awaitingReview > 0 ? 'warn' : 'ok'}
          testId="sync-awaiting-review"
        />
        <Stat
          label="Errors"
          value={health.totals.failedSinceLastSuccess}
          unit="since last success"
          tone={health.totals.failedSinceLastSuccess > 0 ? 'warn' : 'ok'}
          testId="sync-errors"
        />
      </div>
      <dl className="facts facts--grid">
        <div>
          <dt>Schedule</dt>
          <dd data-testid="sync-schedule">{scheduleText(health)}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd data-testid="sync-source">{sourceText(health)}</dd>
        </div>
        <div>
          <dt>CineJoy</dt>
          <dd data-testid="cinejoy-status">{health.cinejoy.label}</dd>
        </div>
        <div>
          <dt>Last run</dt>
          <dd>
            {health.lastRun ? (
              <>
                <span className={`badge ${runTone(health.lastRun.status)}`}>{RUN_STATUS[health.lastRun.status]}</span>{' '}
                <TimeAgo ms={health.lastRun.startedAt} />
              </>
            ) : (
              'No runs yet'
            )}
          </dd>
        </div>
        <div className="facts__wide">
          <dt>Source coverage (last successful check)</dt>
          <dd data-testid="sync-coverage">
            {coverageText(last)}
            {last?.coverage?.notCovered && <span className="muted small"> Not covered: {last.coverage.notCovered}</span>}
          </dd>
        </div>
        {failed && (
          <div className="facts__wide">
            <dt>Last error</dt>
            <dd data-testid="sync-last-error">
              {failed.errorMessage || failed.errorCode}{' '}
              <span className="muted small">
                ({formatTimestamp(failed.startedAt)}; the last successful check above is still current)
              </span>
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}


/**
 * Moderator view: read-only sync health and the candidates that need attention, with a
 * way to report a mismatch. Settings, runs, approval and publishing are owner-only and
 * refused by the server for moderators.
 */
export function SyncHealthCard() {
  const { data: health, error, refresh } = usePoll(() => privateApi.syncHealth(), 60_000);
  const items = usePoll(() => privateApi.syncItems('attention'), 60_000);
  const [flagging, setFlagging] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState('');
  const [flagError, setFlagError] = useState<Error>();

  const submit = async (event: FormEvent, itemId: number) => {
    event.preventDefault();
    setFlagError(undefined);
    try {
      await privateApi.flagSyncItem(itemId, note.trim());
      setSent('Thanks. The owner sees your report on this candidate.');
      setFlagging(null);
      setNote('');
      await items.refresh();
    } catch (err) {
      setFlagError(err instanceof Error ? err : new Error(String(err)));
    }
  };

  return (
    <Card title="Catalog Sync health" testId="moderator-sync">
      <InlineError error={error} onRetry={() => void refresh()} />
      {health && <SyncGlance health={health} />}
      <h3 className="card__subtitle">Needs attention</h3>
      {items.data && items.data.items.length === 0 && <Empty>No candidates need attention.</Empty>}
      {items.data && items.data.items.length > 0 && (
        <ul className="problem-list" data-testid="moderator-sync-items">
          {items.data.items.slice(0, 12).map((item) => (
            <li key={item.id} data-testid="moderator-sync-item">
              <strong>{itemLabel(item)}</strong>{' '}
              <span className="muted small">
                {ITEM_STATUS[item.status]} · first seen {formatTimestamp(item.firstSeenAt)}
                {item.flagCount > 0 ? ` · ${item.flagCount} report(s)` : ''}
              </span>
              {flagging === item.id ? (
                <form className="inline-form" onSubmit={(e) => void submit(e, item.id)}>
                  <div className="field">
                    <label className="field__label" htmlFor={`flag-${item.id}`}>
                      What does not match?
                    </label>
                    <input
                      id={`flag-${item.id}`}
                      className="input"
                      maxLength={500}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      required
                      data-testid="flag-note"
                    />
                  </div>
                  <button type="submit" className="button button--small button--primary" disabled={!note.trim()} data-testid="flag-submit">
                    Send Report
                  </button>
                  <button type="button" className="button button--small button--ghost" onClick={() => setFlagging(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <button type="button" className="link-button" onClick={() => setFlagging(item.id)} data-testid="flag-mismatch">
                  Flag a mismatch
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <InlineError error={flagError} />
      {sent && (
        <p className="notice" role="status" data-testid="flag-sent">
          {sent}
        </p>
      )}
    </Card>
  );
}
