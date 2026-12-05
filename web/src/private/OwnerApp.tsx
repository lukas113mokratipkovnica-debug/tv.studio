import { lazy, Suspense, useState } from 'react';
import { useSearchParams } from 'react-router';

import { Loading } from '../components/Status';
import { formatHours, formatInteger, formatTimestamp } from '../lib/format';
import { privateApi, type StatsRange } from './client';
import { describeCode, IncidentQueue } from './IncidentQueue';
import { LiveCard } from './LiveCard';
import { PanelShell } from './PanelShell';
import { Card, ConfirmDialog, Empty, formatBytes, formatUptime, InlineError, Stat, TimeAgo, usePoll } from './ui';
import { WatchTimeChart } from './WatchTimeChart';

const CatalogManager = lazy(() => import('./CatalogManager'));
const CatalogSync = lazy(() => import('./CatalogSync'));

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'reports', label: 'Reports' },
  { id: 'catalog', label: 'Catalog' },
  { id: 'sync', label: 'Catalog Sync' },
  { id: 'activity', label: 'Activity' },
] as const;
type Tab = (typeof TABS)[number]['id'];

function AccessCard() {
  const { data, error, refresh } = usePoll(() => privateApi.overview(), 30_000);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState('');
  const access = data?.access;
  return (
    <Card title="Private Access" testId="access-card">
      <InlineError error={error} onRetry={() => void refresh()} />
      {access && (
        <>
          <div className="stat-grid">
            <Stat label="Owner sessions" value={access.ownerSessions} testId="owner-sessions" />
            <Stat label="Moderator sessions" value={access.moderatorSessions} testId="moderator-sessions" />
          </div>
          <dl className="facts">
            <div>
              <dt>Owner password</dt>
              <dd>{access.ownerConfigured ? <>Set {formatTimestamp(access.ownerPasswordUpdatedAt)}</> : 'Not set'}</dd>
            </div>
            <div>
              <dt>Moderator password</dt>
              <dd>
                {access.moderatorConfigured ? <>Set {formatTimestamp(access.moderatorPasswordUpdatedAt)}</> : 'Not set (moderators cannot sign in)'}
              </dd>
            </div>
          </dl>
          <p className="muted small">
            Passwords are set and rotated on the server with the private console commands. Rotating a password ends every
            session of that role.
          </p>
          <div className="actions">
            <button
              type="button"
              className="button button--danger button--small"
              onClick={() => setConfirming(true)}
              disabled={access.moderatorSessions === 0}
              data-testid="revoke-moderators"
            >
              Revoke All Moderator Sessions
            </button>
          </div>
          {result && (
            <p className="muted small" role="status" data-testid="revoke-result">
              {result}
            </p>
          )}
        </>
      )}
      {confirming && access && (
        <ConfirmDialog
          title="Revoke all moderator sessions?"
          confirmLabel="Revoke Sessions"
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const r = await privateApi.revokeModerators();
            setResult(`${formatInteger(r.ended)} moderator session${r.ended === 1 ? '' : 's'} ended.`);
            await refresh();
          }}
        >
          <p>
            This signs out {formatInteger(access.moderatorSessions)} moderator session
            {access.moderatorSessions === 1 ? '' : 's'} immediately. Open moderator tabs lock on their next request. The
            moderator password does not change, so moderators can sign in again with it.
          </p>
        </ConfirmDialog>
      )}
    </Card>
  );
}

function HealthCards() {
  const { data, error, refresh } = usePoll(() => privateApi.overview(), 30_000);
  return (
    <>
      <Card title="Catalog health" testId="catalog-health">
        <InlineError error={error} onRetry={() => void refresh()} />
        {data && (
          <>
            <div className="stat-grid stat-grid--4">
              <Stat label="Published" value={data.catalog.published} unit="titles" />
              <Stat label="Drafts" value={data.catalog.drafts} unit="titles" />
              <Stat label="Episodes" value={data.catalog.episodes} />
              <Stat label="Remote sources" value={data.catalog.remoteSources} />
            </div>
            <h3 className="card__subtitle">Needs attention</h3>
            {data.catalog.problems.length === 0 ? (
              <Empty>Every published title has artwork and a playable source.</Empty>
            ) : (
              <ul className="problem-list" data-testid="catalog-problems">
                {data.catalog.problems.map((p) => (
                  <li key={`${p.titleId}:${p.code}`}>
                    <strong>{p.titleName}</strong> <span className="muted">{p.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      <Card title="System health" testId="system-health">
        {data && (
          <dl className="facts facts--grid">
            <div>
              <dt>Environment</dt>
              <dd>{data.system.environment}</dd>
            </div>
            <div>
              <dt>Uptime</dt>
              <dd>{formatUptime(data.system.uptimeSeconds)}</dd>
            </div>
            <div>
              <dt>Database</dt>
              <dd>
                {formatBytes(data.system.databaseBytes)} (+{formatBytes(data.system.walBytes)} WAL)
              </dd>
            </div>
            <div>
              <dt>Free media storage</dt>
              <dd>{formatBytes(data.system.mediaFreeBytes)}</dd>
            </div>
            <div>
              <dt>Schema version</dt>
              <dd>{data.system.schemaVersion}</dd>
            </div>
            <div>
              <dt>Approved media origins</dt>
              <dd>{data.system.mediaAllowedOrigins.length ? data.system.mediaAllowedOrigins.join(', ') : 'None (library media only)'}</dd>
            </div>
          </dl>
        )}
      </Card>
    </>
  );
}

function Analytics() {
  const [range, setRange] = useState<StatsRange>('7d');
  const { data, error, refresh } = usePoll(() => privateApi.stats(range), 60_000, [range]);
  const rangeLabel = range === '24h' ? 'last 24 hours' : range === '7d' ? 'last 7 days' : 'last 30 days';
  return (
    <div className="panel-stack" data-testid="analytics">
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Time range">
          {(['24h', '7d', '30d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              className={`segmented__option${range === r ? ' is-selected' : ''}`}
              aria-pressed={range === r}
              onClick={() => setRange(r)}
              data-testid={`range-${r}`}
            >
              {r === '24h' ? '24 hours' : r === '7d' ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
        {data && (
          <span className="muted small">
            {formatTimestamp(data.from)} – {formatTimestamp(data.to)}
          </span>
        )}
      </div>
      <InlineError error={error} onRetry={() => void refresh()} />
      {data && (
        <>
          <div className="stat-grid stat-grid--4">
            <Stat label={`Watch time, ${rangeLabel}`} value={formatHours(data.hoursWatched)} unit="hours" testId="hours-watched" />
            <Stat label="Playback starts" value={data.playbackStarts} testId="playback-starts" />
            <Stat label="Playback errors" value={data.playbackErrors} tone={data.playbackErrors > 0 ? 'warn' : undefined} />
            <Stat label="Watching now" value={data.watchingNow} unit="viewers" />
          </div>
          <Card>
            <WatchTimeChart stats={data} />
          </Card>
          <Card title={`Top titles, ${rangeLabel}`}>
            {data.topTitles.length === 0 ? (
              <Empty>No watch time in this period yet.</Empty>
            ) : (
              <div className="table-wrap">
                <table className="data-table" data-testid="top-titles">
                  <thead>
                    <tr>
                      <th scope="col">Title</th>
                      <th scope="col">Type</th>
                      <th scope="col" className="num">Watch time (hours)</th>
                      <th scope="col" className="num">Starts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topTitles.map((t) => (
                      <tr key={t.titleId}>
                        <td>{t.name}</td>
                        <td>{t.kind === 'series' ? 'Series' : 'Film'}</td>
                        <td className="num">{formatHours(t.hoursWatched)}</td>
                        <td className="num">{formatInteger(t.playbackStarts)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

const ACTION_LABELS: Record<string, string> = {
  'session.signed_in': 'Signed in',
  'session.signed_out': 'Signed out',
  'sessions.revoked': 'Revoked sessions',
  'credential.rotated': 'Password set or rotated',
  'credential.disabled': 'Access disabled',
  'incident.acknowledged': 'Acknowledged report',
  'incident.resolved': 'Resolved report',
  'incident.reopened': 'Reopened report',
  'incident.note_updated': 'Updated report note',
  'title.created': 'Created title',
  'title.updated': 'Edited title',
  'title.published': 'Published title',
  'title.unpublished': 'Unpublished title',
  'title.deleted': 'Deleted title',
  'episode.created': 'Added episode',
  'episode.updated': 'Edited episode',
  'episode.deleted': 'Deleted episode',
  'source.added': 'Added video source',
  'source.updated': 'Edited video source',
  'source.removed': 'Removed video source',
  'caption.uploaded': 'Uploaded captions',
  'caption.removed': 'Removed captions',
  'artwork.uploaded': 'Uploaded artwork',
  'artwork.linked': 'Linked artwork URL',
  'artwork.removed': 'Removed artwork',
  'episode.published': 'Published episode',
  'episode.unpublished': 'Unpublished episode',
  'discovery.run_requested': 'Ran catalog check',
  'discovery.csv_imported': 'Imported catalog CSV',
  'discovery.source_changed': 'Changed catalog source',
  'discovery.schedule_paused': 'Paused daily catalog check',
  'discovery.schedule_resumed': 'Resumed daily catalog check',
  'discovery.edited': 'Edited candidate',
  'discovery.dismissed': 'Dismissed candidate',
  'discovery.restored': 'Restored candidate',
  'discovery.matched': 'Matched candidate',
  'discovery.drafted': 'Created draft from candidate',
  'discovery.published': 'Published candidate',
  'discovery.flagged': 'Flagged a mismatch',
  'discovery.flag_resolved': 'Resolved mismatch report',
  'publication.rights_confirmed': 'Confirmed streaming permission',
  'publication.rights_withdrawn': 'Withdrew streaming permission',
  'publication.playback_checked': 'Passed playback check',
};

function Activity() {
  const [role, setRole] = useState('');
  const { data, error, refresh } = usePoll(() => privateApi.audit(role || undefined), 30_000, [role]);
  return (
    <Card
      title="Activity"
      testId="activity"
      actions={
        <select className="input input--small" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by access level" data-testid="activity-role">
          <option value="">All access levels</option>
          <option value="owner">Owner</option>
          <option value="moderator">Moderator</option>
          <option value="console">Server console</option>
          <option value="system">Scheduler</option>
        </select>
      }
    >
      <p className="muted small">
        Entries show the access level and a session correlation ID. The moderator password is shared, so an ID identifies a
        session, never an individual person.
      </p>
      <InlineError error={error} onRetry={() => void refresh()} />
      {data && data.items.length === 0 && <Empty>No activity recorded yet.</Empty>}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table className="data-table" data-testid="activity-table">
            <thead>
              <tr>
                <th scope="col">When (UTC)</th>
                <th scope="col">Access level</th>
                <th scope="col">Session</th>
                <th scope="col">Action</th>
                <th scope="col">Target</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td>{formatTimestamp(e.at)}</td>
                  <td>{e.role === 'console' ? 'Server console' : e.role === 'system' ? 'Scheduler' : e.role === 'owner' ? 'Owner' : 'Moderator'}</td>
                  <td>
                    <code>{e.auditId}</code>
                  </td>
                  <td>{ACTION_LABELS[e.action] ?? e.action}</td>
                  <td>{e.target}</td>
                  <td>{e.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ReportsSummary() {
  const { data } = usePoll(() => privateApi.incidents('active'), 20_000);
  if (!data) return null;
  const top = data.items.slice(0, 3);
  return (
    <Card title="Reports needing attention" testId="reports-summary">
      <div className="stat-grid">
        <Stat label="Open" value={data.counts.open} tone={data.counts.open > 0 ? 'warn' : 'ok'} />
        <Stat label="Acknowledged" value={data.counts.acknowledged} />
      </div>
      {top.length === 0 ? (
        <Empty>No playback problems need attention.</Empty>
      ) : (
        <ul className="problem-list">
          {top.map((i) => (
            <li key={i.id}>
              <strong>{i.titleName}</strong> <span className="muted">{describeCode(i.code)} · began <TimeAgo ms={i.firstSeenAt} /></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function OwnerApp() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'overview') as Tab;
  return (
    <PanelShell role="owner" title="Owner Panel">
      {() => (
        <div data-testid="owner-panel">
          <nav className="panel-tabs" aria-label="Owner Panel sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`panel-tabs__tab${tab === t.id ? ' is-active' : ''}`}
                aria-current={tab === t.id ? 'page' : undefined}
                onClick={() => setParams(t.id === 'overview' ? {} : { tab: t.id })}
                data-testid={`owner-tab-${t.id}`}
              >
                {t.label}
              </button>
            ))}
          </nav>
          {tab === 'overview' && (
            <div className="panel-grid">
              <LiveCard />
              <ReportsSummary />
              <AccessCard />
              <HealthCards />
            </div>
          )}
          {tab === 'analytics' && <Analytics />}
          {tab === 'reports' && <IncidentQueue role="owner" />}
          {tab === 'catalog' && (
            <Suspense fallback={<Loading label="Loading catalog…" />}>
              <CatalogManager />
            </Suspense>
          )}
          {tab === 'sync' && (
            <Suspense fallback={<Loading label="Loading Catalog Sync…" />}>
              <CatalogSync />
            </Suspense>
          )}
          {tab === 'activity' && <Activity />}
        </div>
      )}
    </PanelShell>
  );
}
