import { useId, useState } from 'react';

import { Icon } from '../components/Icon';
import { formatInteger, formatTimestamp } from '../lib/format';
import { privateApi, type Incident, type IncidentStatus, type Role } from './client';
import { Card, Empty, InlineError, TimeAgo, usePoll } from './ui';

const CODE_LABELS: Record<string, string> = {
  media_network: 'Network error while loading video',
  media_source: 'Video source could not be loaded',
  media_unsupported: 'Video source could not be loaded',
  media_decode: 'Video could not be decoded',
  media_aborted: 'Loading was interrupted',
  media_unknown: 'Unknown media error',
  stalled: 'Playback stalled',
  no_source: 'No playable source',
  player_load_failed: 'Player failed to load',
  hls_unsupported: 'Streaming not supported by browser',
  hls_networkError: 'Stream network error',
  hls_mediaError: 'Stream media error',
  hls_muxError: 'Stream format error',
  hls_otherError: 'Stream error',
};

export function describeCode(code: string): string {
  return CODE_LABELS[code] ?? code.replace(/_/g, ' ');
}

const STATUS_LABEL: Record<IncidentStatus, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
};

const STATUS_ICON = { open: 'alert', acknowledged: 'clock', resolved: 'check' } as const;

export function StatusBadge({ status }: { status: IncidentStatus }) {
  return (
    <span className={`badge badge--${status}`}>
      <Icon name={STATUS_ICON[status]} size={14} />
      {STATUS_LABEL[status]}
    </span>
  );
}

type Filter = 'active' | IncidentStatus | 'all';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'active', label: 'Needs attention' },
  { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

function IncidentRow({ incident, role, onChanged }: { incident: Incident; role: Role; onChanged: (i: Incident) => void }) {
  const [note, setNote] = useState(incident.note);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const noteId = useId();

  const act = async (action: 'acknowledge' | 'resolve' | 'reopen' | 'note') => {
    setBusy(true);
    setError(undefined);
    try {
      const updated = await privateApi.updateIncident(incident.id, action, note.trim());
      onChanged(updated);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setBusy(false);
    }
  };

  const where = incident.episode
    ? `S${incident.episode.season}:E${incident.episode.episode} ${incident.episode.name}`
    : 'Movie';
  return (
    <li className={`incident incident--${incident.status}`} data-testid="incident" data-incident-id={incident.id} data-status={incident.status}>
      <div className="incident__main">
        <div className="incident__head">
          <StatusBadge status={incident.status} />
          <span className="incident__what">{describeCode(incident.code)}</span>
        </div>
        <p className="incident__title">
          <strong>{incident.titleName}</strong> <span className="muted">· {where}</span>
        </p>
        <dl className="incident__facts">
          <div>
            <dt>Began</dt>
            <dd>
              <TimeAgo ms={incident.firstSeenAt} />
            </dd>
          </div>
          <div>
            <dt>Last seen</dt>
            <dd>
              <TimeAgo ms={incident.lastSeenAt} />
            </dd>
          </div>
          <div>
            <dt>Reports</dt>
            <dd>{formatInteger(incident.occurrences)}</dd>
          </div>
          <div>
            <dt>Code</dt>
            <dd>
              <code>{incident.code}</code>
            </dd>
          </div>
        </dl>
        {incident.acknowledgedAt && (
          <p className="incident__trail">
            Acknowledged by {incident.acknowledgedBy} · {formatTimestamp(incident.acknowledgedAt)}
          </p>
        )}
        {incident.resolvedAt && (
          <p className="incident__trail">
            Resolved by {incident.resolvedBy} · {formatTimestamp(incident.resolvedAt)}
          </p>
        )}
        {role === 'owner' && incident.sampleMessage && (
          <p className="incident__trail">
            Viewer saw: “{incident.sampleMessage}”
          </p>
        )}
        {incident.note && !editing && (
          <blockquote className="incident__note" data-testid="incident-note">
            {incident.note}
            {incident.noteBy && <footer>— {incident.noteBy}</footer>}
          </blockquote>
        )}
        {editing && (
          <div className="field">
            <label className="field__label" htmlFor={noteId}>
              Internal note (visible to the owner and moderators)
            </label>
            <textarea
              id={noteId}
              className="input"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-testid="incident-note-input"
            />
            <span className="field__hint">{500 - note.length} characters left</span>
          </div>
        )}
        <InlineError error={error} />
      </div>
      <div className="incident__actions">
        {incident.status === 'open' && (
          <button type="button" className="button button--small button--primary" disabled={busy} onClick={() => act('acknowledge')} data-testid="incident-acknowledge">
            Acknowledge
          </button>
        )}
        {incident.status !== 'resolved' && (
          <button type="button" className="button button--small" disabled={busy} onClick={() => act('resolve')} data-testid="incident-resolve">
            Resolve
          </button>
        )}
        {incident.status === 'resolved' && (
          <button type="button" className="button button--small" disabled={busy} onClick={() => act('reopen')}>
            Reopen
          </button>
        )}
        {editing ? (
          <>
            <button type="button" className="button button--small button--primary" disabled={busy} onClick={() => act('note')} data-testid="incident-save-note">
              Save Note
            </button>
            <button type="button" className="button button--small button--ghost" onClick={() => { setEditing(false); setNote(incident.note); }}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="button button--small button--ghost" onClick={() => setEditing(true)} data-testid="incident-add-note">
            {incident.note ? 'Edit Note' : 'Add Note'}
          </button>
        )}
      </div>
    </li>
  );
}

export function IncidentQueue({ role, compact = false }: { role: Role; compact?: boolean }) {
  const [filter, setFilter] = useState<Filter>('active');
  const { data, error, loading, refresh, setData } = usePoll(() => privateApi.incidents(filter), 20_000, [filter]);

  const replace = (updated: Incident) => {
    setData((current) => current && { ...current, items: current.items.map((i) => (i.id === updated.id ? updated : i)) });
    void refresh();
  };

  const counts = data?.counts;
  return (
    <Card
      title="Playback reports"
      testId="incident-queue"
      actions={
        <button type="button" className="icon-button" onClick={() => void refresh()} aria-label="Refresh reports">
          <Icon name="refresh" size={18} />
        </button>
      }
    >
      <div className="segmented segmented--scroll" role="group" aria-label="Filter reports">
        {FILTERS.map((f) => {
          const count =
            f.value === 'active' ? (counts ? counts.open + counts.acknowledged : undefined) : f.value === 'all' ? undefined : counts?.[f.value];
          return (
            <button
              key={f.value}
              type="button"
              className={`segmented__option${filter === f.value ? ' is-selected' : ''}`}
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              data-testid={`incident-filter-${f.value}`}
            >
              {f.label}
              {count !== undefined && <span className="segmented__count">{formatInteger(count)}</span>}
            </button>
          );
        })}
      </div>
      <InlineError error={error} onRetry={() => void refresh()} />
      {loading && !data && <p className="muted">Loading reports…</p>}
      {data && data.items.length === 0 && (
        <Empty>{filter === 'active' ? 'No playback problems need attention.' : 'No reports in this view.'}</Empty>
      )}
      {data && data.items.length > 0 && (
        <ul className={`incident-list${compact ? ' incident-list--compact' : ''}`}>
          {data.items.map((incident) => (
            <IncidentRow key={`${incident.id}:${incident.status}:${incident.noteUpdatedAt ?? 0}`} incident={incident} role={role} onChanged={replace} />
          ))}
        </ul>
      )}
    </Card>
  );
}
