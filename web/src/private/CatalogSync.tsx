import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { Icon } from '../components/Icon';
import { formatInteger, formatTimestamp } from '../lib/format';
import { SourcesEditor } from './CatalogManager';
import {
  privateApi,
  type ArtworkKind,
  type ArtworkSummary,
  type OwnerSource,
  type Readiness,
  type SyncHealth,
  type SyncRun,
} from './client';
import { ITEM_STATUS, itemLabel, KIND, RUN_STATUS, runTone, SyncGlance, TRIGGER } from './syncShared';
import { Card, Empty, InlineError, usePoll } from './ui';

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState('');
  const run = useCallback(async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      const message = await fn();
      if (message) setNotice(message);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, notice, run };
}

function Notice({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="notice" role="status">
      <Icon name="check" size={16} /> {text}
    </p>
  );
}

function runSummary(run: SyncRun): string {
  if (run.status === 'failed' || run.status === 'interrupted' || run.status === 'skipped') return run.errorMessage;
  const parts = [
    `${formatInteger(run.itemsSeen)} listed`,
    `${formatInteger(run.newMovies)} new movies`,
    `${formatInteger(run.newSeries)} new series`,
    `${formatInteger(run.newEpisodes)} new episodes`,
    `${formatInteger(run.duplicatesSkipped)} duplicates skipped`,
    `${formatInteger(run.needsReview)} need review`,
    `${formatInteger(run.unchanged)} already known`,
  ];
  return (run.status === 'baseline' ? 'Baseline recorded (nothing is flagged as new on the first check). ' : '') + parts.join(', ') + '.';
}

// ---- Owner: overview, source settings and runs -----------------------------------------------

function Overview({ health, onChanged }: { health: SyncHealth; onChanged: () => Promise<void> }) {
  const action = useAction();
  const paused = health.schedule.paused;
  return (
    <Card
      title="Catalog Sync"
      testId="sync-overview"
      actions={
        <>
          <button
            type="button"
            className="button button--small"
            disabled={action.busy || !health.schedule.enabled}
            data-testid="sync-pause"
            onClick={() =>
              action.run(async () => {
                await privateApi.syncSettings({ schedulePaused: !paused });
                await onChanged();
                return paused ? 'Daily check resumed.' : 'Daily check paused. Run now still works.';
              })
            }
          >
            {paused ? 'Resume Schedule' : 'Pause Schedule'}
          </button>
          <button
            type="button"
            className="button button--primary button--small"
            disabled={action.busy || health.running}
            data-testid="sync-run-now"
            onClick={() =>
              action.run(async () => {
                const { run } = await privateApi.syncRun();
                await onChanged();
                return `Run #${run.id}: ${RUN_STATUS[run.status]}. ${runSummary(run)}`;
              })
            }
          >
            <Icon name="refresh" size={16} /> {action.busy ? 'Checking…' : 'Run Now'}
          </button>
        </>
      }
    >
      <p className="muted small">
        Discovery only proposes candidates. Nothing is published until you attach an approved playback source, confirm you
        may stream it, and preview it successfully. Times are UTC.
      </p>
      <SyncGlance health={health} />
      <InlineError error={action.error} />
      <Notice text={action.notice} />
    </Card>
  );
}

function SourceCard({ health, onChanged, onImported }: { health: SyncHealth; onChanged: () => Promise<void>; onImported: () => void }) {
  const [url, setUrl] = useState(health.source.feedUrl ?? '');
  const [label, setLabel] = useState(health.source.label);
  const [file, setFile] = useState<File | null>(null);
  const [imported, setImported] = useState<SyncRun | null>(null);
  const settings = useAction();
  const csv = useAction();
  const fileRef = useRef<HTMLInputElement>(null);

  const save = (event: FormEvent) => {
    event.preventDefault();
    void settings.run(async () => {
      await privateApi.syncSettings({ feedUrl: url.trim(), feedLabel: label.trim() });
      await onChanged();
      return url.trim() ? 'Feed saved. The first successful check records a baseline.' : 'Feed removed.';
    });
  };

  const upload = (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    void csv.run(async () => {
      const { run } = await privateApi.syncImport(file);
      setImported(run);
      await onChanged();
      onImported();
      if (fileRef.current) fileRef.current.value = '';
      setFile(null);
      return `Imported: ${runSummary(run)}`;
    });
  };

  return (
    <Card title="Sources" testId="sync-sources">
      <div className="callout" data-testid="cinejoy-card">
        <h3 className="card__subtitle">
          CineJoy <span className={`badge ${health.cinejoy.status === 'connected' ? 'badge--resolved' : 'badge--acknowledged'}`}>{health.cinejoy.label}</span>
        </h3>
        <p className="small">{health.cinejoy.summary}</p>
        <p className="muted small">{health.cinejoy.fields}</p>
        <p className="muted small">
          Checked {health.cinejoy.checkedOn}. {health.cinejoy.alternative}
        </p>
      </div>

      <h3 className="card__subtitle">Partner feed</h3>
      <form className="inline-form" onSubmit={save}>
        <div className="field">
          <label className="field__label" htmlFor="sync-feed-url">
            Feed URL (HTTPS, JSON)
          </label>
          <input
            id="sync-feed-url"
            className="input"
            type="url"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://partner.example/catalog/feed.json"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            data-testid="sync-feed-url"
          />
          <span className="field__hint">
            Only a listing you are permitted to read. Put an access token in DISCOVERY_FEED_TOKEN on the server, never in the
            URL. Token on the server: {health.source.tokenConfigured ? 'set' : 'not set'}.
          </span>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="sync-feed-label">
            Source name
          </label>
          <input id="sync-feed-label" className="input" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Partner catalog" />
        </div>
        <button type="submit" className="button button--primary" disabled={settings.busy} data-testid="sync-feed-save">
          Save Feed
        </button>
      </form>
      <InlineError error={settings.error} />
      <Notice text={settings.notice} />

      <h3 className="card__subtitle">Manual CSV import</h3>
      <p className="muted small">
        Columns: <code>type,title,year,series_title,season,episode,episode_title,source_url,release_date,id</code>. Rows go
        through the same matching and review as the feed; importing the same file again adds nothing.
      </p>
      <form className="inline-form" onSubmit={upload}>
        <div className="field">
          <label className="field__label" htmlFor="sync-csv-file">
            CSV file (up to 2 MiB)
          </label>
          <input
            id="sync-csv-file"
            ref={fileRef}
            className="input"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            data-testid="sync-csv-file"
          />
        </div>
        <button type="submit" className="button button--primary" disabled={!file || csv.busy} data-testid="sync-csv-import">
          Import CSV
        </button>
      </form>
      <InlineError error={csv.error} />
      <Notice text={csv.notice} />
      {imported?.skippedRows && imported.skippedRows.length > 0 && (
        <ul className="effect-list small">
          {imported.skippedRows.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RunsCard({ runs }: { runs: SyncRun[] }) {
  return (
    <Card title="Recent runs" testId="sync-runs">
      {runs.length === 0 ? (
        <Empty>No checks have run yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data-table data-table--dense" data-testid="sync-runs-table">
            <thead>
              <tr>
                <th scope="col">Started (UTC)</th>
                <th scope="col">Trigger</th>
                <th scope="col">Result</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} data-testid="sync-run-row">
                  <td>{formatTimestamp(r.startedAt)}</td>
                  <td>{TRIGGER[r.trigger]}</td>
                  <td>
                    <span className={`badge ${runTone(r.status)}`}>{RUN_STATUS[r.status]}</span>
                  </td>
                  <td className="small">{runSummary(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ---- Owner: candidates ----------------------------------------------------------------------

const FILTERS = [
  { id: 'attention', label: 'Needs attention' },
  { id: 'drafted', label: 'Drafts' },
  { id: 'published', label: 'Published' },
  { id: 'duplicate', label: 'Duplicates' },
  { id: 'baseline', label: 'Baseline' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: '', label: 'All' },
] as const;

function CandidateList({ version, onOpen }: { version: number; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<string>('attention');
  const [search, setSearch] = useState('');
  const { data, error, refresh } = usePoll(() => privateApi.syncItems(filter, search), 30_000, [filter, search, version]);
  return (
    <Card title="Candidates" testId="sync-candidates">
      <div className="toolbar">
        <div className="segmented segmented--scroll" role="group" aria-label="Show candidates">
          {FILTERS.map((f) => (
            <button
              key={f.id || 'all'}
              type="button"
              className={`segmented__option${filter === f.id ? ' is-selected' : ''}`}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              data-testid={`sync-filter-${f.id || 'all'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          className="input input--small"
          type="search"
          placeholder="Search candidates"
          aria-label="Search candidates"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <InlineError error={error} onRetry={() => void refresh()} />
      {data && data.items.length === 0 && <Empty>Nothing here.</Empty>}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table className="data-table data-table--dense" data-testid="sync-items">
            <thead>
              <tr>
                <th scope="col">Candidate</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                <th scope="col">First seen (UTC)</th>
                <th scope="col">
                  <span className="visually-hidden">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.id} data-testid="sync-item" data-item-id={item.id}>
                  <td>
                    <strong>{itemLabel(item)}</strong>
                    {item.reviewReason && <div className="muted small">{item.reviewReason}</div>}
                    {item.flagCount > 0 && <div className="small warn-text">{item.flagCount} open mismatch report(s)</div>}
                  </td>
                  <td>{KIND[item.kind]}</td>
                  <td>
                    <span className="badge">{ITEM_STATUS[item.status]}</span>
                  </td>
                  <td>{formatTimestamp(item.firstSeenAt)}</td>
                  <td>
                    <button type="button" className="button button--small" onClick={() => onOpen(item.id)} data-testid="sync-item-open">
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.total > data.items.length && <p className="muted small">Showing {data.items.length} of {formatInteger(data.total)}.</p>}
        </div>
      )}
    </Card>
  );
}

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className={`check${ok ? ' is-ok' : ''}`}>
      <Icon name={ok ? 'check' : 'clock'} size={16} /> {children}
    </li>
  );
}

function ReadinessList({ readiness }: { readiness: Readiness }) {
  return (
    <ul className="checklist" data-testid="readiness">
      <Check ok={readiness.hasSource}>Approved playback source attached</Check>
      <Check ok={readiness.rightsConfirmed}>
        Streaming permission confirmed{readiness.rightsConfirmed && readiness.rightsNote ? ` (${readiness.rightsNote})` : ''}
      </Check>
      <Check ok={readiness.playbackChecked}>
        Playback check passed{readiness.playbackCheckedAt ? ` ${formatTimestamp(readiness.playbackCheckedAt)}` : ''}
      </Check>
    </ul>
  );
}

/**
 * Owner preview of a draft: plays the first approved source and records the playback
 * check once the video is actually advancing.
 */
function PreviewCheck({ titleId, episodeId, onChecked }: { titleId: string; episodeId?: string; onChecked: () => Promise<void> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'checked' | 'failed'>('idle');
  const [message, setMessage] = useState('');
  const [sourceId, setSourceId] = useState<number | null>(null);
  const reported = useRef(false);

  useEffect(() => () => videoRef.current?.pause(), []);

  const start = async () => {
    reported.current = false;
    setState('loading');
    setMessage('');
    try {
      const info = await privateApi.preview(titleId, episodeId);
      const source = info.sources[0];
      if (!source) throw new Error('Add an approved playback source first.');
      setSourceId(source.id);
      const video = videoRef.current!;
      if (source.type === 'hls' && video.canPlayType('application/vnd.apple.mpegurl') === '') {
        const Hls = (await import('hls.js/light')).default;
        if (!Hls.isSupported()) throw new Error('This browser cannot play HLS.');
        const hls = new Hls();
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.fatal) {
            setState('failed');
            setMessage(`The stream could not be played (${data.details}).`);
          }
        });
        hls.loadSource(source.url);
        hls.attachMedia(video);
      } else {
        video.src = source.url;
      }
      video.muted = true;
      await video.play();
    } catch (err) {
      setState('failed');
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const onTime = async () => {
    const video = videoRef.current;
    if (!video || reported.current || sourceId === null) return;
    if (state !== 'playing' && !video.paused) setState('playing');
    if (video.currentTime < 1.5) return;
    reported.current = true;
    try {
      await privateApi.playbackCheck({ titleId, episodeId, sourceId });
      setState('checked');
      setMessage(`Playback check passed at ${video.currentTime.toFixed(1)} s.`);
      await onChecked();
    } catch (err) {
      reported.current = false;
      setState('failed');
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="preview-check" data-testid="preview-check" data-state={state}>
      <video
        ref={videoRef}
        className="preview-check__video"
        playsInline
        controls
        muted
        onTimeUpdate={() => void onTime()}
        onError={() => {
          setState('failed');
          setMessage('The video could not be played. Check the source URL and its origin.');
        }}
        data-testid="preview-video"
      />
      <div className="actions">
        <button type="button" className="button button--primary button--small" onClick={() => void start()} disabled={state === 'loading'} data-testid="preview-start">
          <Icon name="play" size={16} /> {state === 'checked' ? 'Preview Again' : 'Preview and Check'}
        </button>
        {message && (
          <span className={`small ${state === 'failed' ? 'warn-text' : 'muted'}`} role="status" data-testid="preview-message">
            {message}
          </span>
        )}
      </div>
    </div>
  );
}

function CandidateDetail({ itemId, onClose, onChanged }: { itemId: number; onClose: () => void; onChanged: () => void }) {
  const { data: item, error, refresh } = usePoll(() => privateApi.syncItem(itemId), 0, [itemId]);
  const [titles, setTitles] = useState<{ id: string; name: string; kind: string; year: number }[]>([]);
  const [matchId, setMatchId] = useState('');
  const [edit, setEdit] = useState({ title: '', year: '', ownerNote: '' });
  const [rightsNote, setRightsNote] = useState('');
  const [rightsOk, setRightsOk] = useState(false);
  const [sources, setSources] = useState<OwnerSource[]>([]);
  const [origins, setOrigins] = useState<string[]>([]);
  const action = useAction();

  useEffect(() => {
    if (!item) return;
    setEdit({ title: item.title, year: item.year ? String(item.year) : '', ownerNote: item.ownerNote ?? '' });
    setRightsNote(item.readiness?.rightsNote ?? '');
    setRightsOk(item.readiness?.rightsConfirmed ?? false);
  }, [item]);

  useEffect(() => {
    void privateApi.titles().then((r) => {
      setTitles(r.items.map((t) => ({ id: t.id, name: t.name, kind: t.kind, year: t.year })));
      setOrigins(r.mediaAllowedOrigins);
    });
  }, []);

  const loadSources = useCallback(async () => {
    if (!item?.draftTitleId) return;
    const t = await privateApi.title(item.draftTitleId);
    if (item.draftEpisodeId) {
      const ep = (t.seasons ?? []).flatMap((s) => s.episodes).find((e) => e.id === item.draftEpisodeId);
      setSources(ep?.sources ?? []);
    } else {
      setSources(t.sources ?? []);
    }
  }, [item?.draftTitleId, item?.draftEpisodeId]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const changed = useCallback(async () => {
    await refresh();
    await loadSources();
    onChanged();
  }, [refresh, loadSources, onChanged]);

  if (error && !item) return <InlineError error={error} onRetry={() => void refresh()} />;
  if (!item) return <p className="muted">Loading candidate…</p>;

  const drafted = item.status === 'drafted' || item.status === 'published';
  const matchKind = item.kind === 'episode' ? 'series' : item.kind;
  const matchable = titles.filter((t) => t.kind === matchKind);
  const target = item.draftTitleId ? { titleId: item.draftTitleId, episodeId: item.draftEpisodeId ?? undefined } : null;
  const seriesIsDraft = item.kind === 'episode' && item.seriesStatus === 'draft';

  return (
    <div className="panel-stack" data-testid="candidate-detail">
      <div className="toolbar">
        <button type="button" className="button button--ghost button--small" onClick={onClose}>
          <Icon name="back" size={16} /> All candidates
        </button>
        <h2 className="toolbar__title">{itemLabel(item)}</h2>
        <span className="badge" data-testid="candidate-status">
          {ITEM_STATUS[item.status]}
        </span>
      </div>
      <InlineError error={action.error} />
      <Notice text={action.notice} />

      <Card title="Listing">
        <dl className="facts facts--grid">
          <div>
            <dt>Type</dt>
            <dd>{KIND[item.kind]}</dd>
          </div>
          {item.kind === 'episode' && (
            <div>
              <dt>Series / season / episode</dt>
              <dd>
                {item.seriesTitle} · Season {item.season}, Episode {item.episode}
                {item.episodeTitle ? ` · ${item.episodeTitle}` : ''}
              </dd>
            </div>
          )}
          <div>
            <dt>Release date (as listed)</dt>
            <dd>{item.releaseDate || '—'}</dd>
          </div>
          <div>
            <dt>First seen / last seen (UTC)</dt>
            <dd>
              {formatTimestamp(item.firstSeenAt)} / {formatTimestamp(item.lastSeenAt)}
            </dd>
          </div>
          <div>
            <dt>Source page</dt>
            <dd className="cell-url">
              {item.sourceUrl ? (
                <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">
                  {item.sourceUrl}
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div>
            <dt>Channel</dt>
            <dd>{item.channel === 'csv' ? 'CSV import' : 'Daily listing check (feed or collector)'}</dd>
          </div>
        </dl>
        {item.reviewReason && <p className="callout small">{item.reviewReason}</p>}
        {item.flags.length > 0 && (
          <>
            <h3 className="card__subtitle">Mismatch reports</h3>
            <ul className="problem-list">
              {item.flags.map((f) => (
                <li key={f.id}>
                  <strong>{f.role === 'moderator' ? 'Moderator' : 'Owner'}</strong> <code>{f.auditId}</code> · {f.note}{' '}
                  <span className="muted small">{formatTimestamp(f.createdAt)}</span>{' '}
                  {f.resolvedAt ? (
                    <span className="badge badge--resolved">Resolved</span>
                  ) : (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        action.run(async () => {
                          await privateApi.resolveSyncFlag(f.id);
                          await changed();
                          return 'Report resolved.';
                        })
                      }
                    >
                      Mark resolved
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      {!drafted && (
        <Card title="Review">
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                const body: Record<string, unknown> = { ownerNote: edit.ownerNote };
                if (edit.title !== item.title) body.title = edit.title;
                const year = edit.year ? Number(edit.year) : null;
                if (year !== item.year) body.year = year;
                await privateApi.updateSyncItem(item.id, body);
                await changed();
                return 'Saved. Later checks will not overwrite fields you edited.';
              });
            }}
          >
            <div className="field">
              <label className="field__label" htmlFor="cand-title">
                {item.kind === 'episode' ? 'Series title' : 'Title'}
              </label>
              <input id="cand-title" className="input" value={edit.title} maxLength={200} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="cand-year">
                Year
              </label>
              <input id="cand-year" className="input" inputMode="numeric" value={edit.year} onChange={(e) => setEdit({ ...edit, year: e.target.value.replace(/\D/g, '').slice(0, 4) })} data-testid="candidate-year" />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="cand-note">
                Note
              </label>
              <input id="cand-note" className="input" value={edit.ownerNote} maxLength={500} onChange={(e) => setEdit({ ...edit, ownerNote: e.target.value })} />
            </div>
            <button type="submit" className="button" disabled={action.busy}>
              Save
            </button>
          </form>

          <h3 className="card__subtitle">Match to an existing title</h3>
          {item.suggestions.length > 0 && (
            <div className="actions">
              {item.suggestions
                .filter((s) => s.kind === matchKind)
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="button button--small"
                    onClick={() =>
                      action.run(async () => {
                        await privateApi.matchSyncItem(item.id, s.id);
                        await changed();
                        return `Matched to ${s.name}.`;
                      })
                    }
                    data-testid="candidate-suggestion"
                  >
                    {s.name}
                    {s.year ? ` (${s.year})` : ''}
                  </button>
                ))}
            </div>
          )}
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!matchId) return;
              void action.run(async () => {
                await privateApi.matchSyncItem(item.id, matchId);
                await changed();
                return item.kind === 'episode' ? 'Series set. Create the episode draft next.' : 'Matched. Nothing new to publish.';
              });
            }}
          >
            <div className="field">
              <label className="field__label" htmlFor="cand-match">
                {item.kind === 'episode' ? 'Series in the catalog' : 'Catalog title'}
              </label>
              <select id="cand-match" className="input" value={matchId} onChange={(e) => setMatchId(e.target.value)} data-testid="candidate-match-select">
                <option value="">Choose…</option>
                {matchable.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.year})
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="button" disabled={!matchId || action.busy} data-testid="candidate-match">
              Match
            </button>
          </form>

          <div className="actions">
            <button
              type="button"
              className="button button--primary"
              disabled={action.busy || item.status === 'matched' || item.status === 'in_catalog'}
              onClick={() =>
                action.run(async () => {
                  await privateApi.draftSyncItem(item.id);
                  await changed();
                  return 'Draft created in the catalog. It stays hidden until you publish it.';
                })
              }
              data-testid="candidate-draft"
            >
              Create Draft
            </button>
            {item.status === 'dismissed' ? (
              <button
                type="button"
                className="button"
                onClick={() =>
                  action.run(async () => {
                    await privateApi.updateSyncItem(item.id, { status: 'new' });
                    await changed();
                    return 'Restored.';
                  })
                }
              >
                Restore
              </button>
            ) : (
              <button
                type="button"
                className="button button--danger-text"
                onClick={() =>
                  action.run(async () => {
                    await privateApi.updateSyncItem(item.id, { status: 'dismissed' });
                    await changed();
                    return 'Dismissed.';
                  })
                }
                data-testid="candidate-dismiss"
              >
                Dismiss
              </button>
            )}
          </div>
        </Card>
      )}

      {drafted && target && item.readiness && (
        <Card title="Publish" testId="candidate-publish-card">
          <p className="muted small">
            Draft <code>{target.titleId}</code>
            {target.episodeId ? (
              <>
                {' '}
                / <code>{target.episodeId}</code>
              </>
            ) : null}
            . All three checks are required. A title found by discovery alone stays in review.
          </p>
          <ReadinessList readiness={item.readiness} />
          {seriesIsDraft && item.seriesReadiness && !item.seriesReadiness.rightsConfirmed && (
            <p className="callout small">The series itself is still a draft; it is published together with this episode.</p>
          )}

          <h3 className="card__subtitle">1. Attach an authorized source</h3>
          <SourcesEditor titleId={target.titleId} episodeId={target.episodeId} sources={sources} allowedOrigins={origins} onChanged={changed} />

          <h3 className="card__subtitle">2. Confirm streaming permission</h3>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                await privateApi.confirmRights({ ...target, confirmed: rightsOk, note: rightsNote.trim(), includeSeries: seriesIsDraft });
                await changed();
                return rightsOk ? 'Permission recorded.' : 'Permission withdrawn.';
              });
            }}
          >
            <label className="check-field">
              <input type="checkbox" checked={rightsOk} onChange={(e) => setRightsOk(e.target.checked)} data-testid="rights-confirm" />
              <span>I have permission to stream this {item.kind === 'movie' ? 'film' : item.kind === 'series' ? 'series' : 'episode'} on MILF Studios.</span>
            </label>
            <div className="field">
              <label className="field__label" htmlFor="rights-note">
                Licence or agreement reference
              </label>
              <input id="rights-note" className="input" maxLength={300} value={rightsNote} onChange={(e) => setRightsNote(e.target.value)} placeholder="Agreement WO-2026-14" data-testid="rights-note" />
            </div>
            <button type="submit" className="button" disabled={action.busy} data-testid="rights-save">
              Save Permission
            </button>
          </form>

          <h3 className="card__subtitle">3. Preview</h3>
          <PreviewCheck titleId={target.titleId} episodeId={target.episodeId} onChecked={changed} />

          <div className="actions">
            <button
              type="button"
              className="button button--primary"
              disabled={action.busy || !item.readiness.ready || item.status === 'published'}
              onClick={() =>
                action.run(async () => {
                  await privateApi.publishSyncItem(item.id);
                  await changed();
                  return 'Published. It now appears on the site.';
                })
              }
              data-testid="candidate-publish"
            >
              {item.status === 'published' ? 'Published' : 'Publish'}
            </button>
            {!item.readiness.ready && <span className="muted small">{item.readiness.missing.join(' ')}</span>}
          </div>
        </Card>
      )}
    </div>
  );
}

export default function CatalogSync() {
  const { data: health, error, refresh } = usePoll(() => privateApi.syncHealth(), 30_000);
  const [open, setOpen] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const changed = useCallback(async () => {
    await refresh();
    bump();
  }, [refresh, bump]);

  if (error && !health) return <InlineError error={error} onRetry={() => void refresh()} />;
  if (!health) return <p className="muted">Loading Catalog Sync…</p>;
  if (open !== null) {
    return (
      <CandidateDetail
        itemId={open}
        onClose={() => setOpen(null)}
        onChanged={() => {
          void refresh();
          bump();
        }}
      />
    );
  }
  return (
    <div className="panel-stack" data-testid="catalog-sync">
      <Overview health={health} onChanged={changed} />
      <CandidateList version={version} onOpen={setOpen} />
      <div className="panel-grid">
        <SourceCard health={health} onChanged={changed} onImported={bump} />
        <RunsCard runs={health.recentRuns} />
      </div>
      {health.artwork && <ArtworkCard summary={health.artwork} />}
    </div>
  );
}

// ---- Artwork ------------------------------------------------------------------------------

const ARTWORK_KIND: Record<ArtworkKind, string> = { poster: 'Posters', backdrop: 'Backdrops', episode_still: 'Episode stills' };

function ArtworkCard({ summary }: { summary: ArtworkSummary }) {
  const kinds: ArtworkKind[] = ['poster', 'backdrop', 'episode_still'];
  return (
    <Card title="Artwork" testId="sync-artwork">
      <p className="muted small">
        Provider: {summary.provider === 'tmdb' ? 'TMDB (by stable ID; the token stays on the server)' : 'none configured: titles without owner artwork show the branded placeholder'}.
        Placeholders are counted apart from imported artwork.
      </p>
      <div className="table-wrap">
      <table className="data-table data-table--dense">
        <thead>
          <tr>
            <th scope="col">Placement</th>
            <th scope="col">From provider</th>
            <th scope="col">Owner</th>
            <th scope="col">Placeholder</th>
            <th scope="col">Review</th>
            <th scope="col">Failed</th>
            <th scope="col">Locked</th>
          </tr>
        </thead>
        <tbody>
          {kinds.map((k) => (
            <tr key={k} data-testid={`artwork-row-${k}`}>
              <th scope="row">{ARTWORK_KIND[k]}</th>
              <td>{formatInteger(summary.byKind[k].provider)}</td>
              <td>{formatInteger(summary.byKind[k].owner)}</td>
              <td>{formatInteger(summary.byKind[k].placeholder)}</td>
              <td>{formatInteger(summary.byKind[k].review)}</td>
              <td>{formatInteger(summary.byKind[k].failed)}</td>
              <td>{formatInteger(summary.byKind[k].locked)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {summary.uncheckedTitles > 0 && <p className="small">{formatInteger(summary.uncheckedTitles)} titles not checked yet.</p>}
      {summary.attention.length > 0 && (
        <>
          <p className="editor-block__title">Needs attention</p>
          <ul className="artwork-attention" data-testid="artwork-attention">
            {summary.attention.map((a) => (
              <li key={`${a.titleId}:${a.episodeId}:${a.kind}`} className="small">
                <a href={`/owner?tab=catalog&title=${encodeURIComponent(a.titleId)}`}>{a.name}</a> · {a.kind.replace('_', ' ')} · {a.status}: {a.detail}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
