import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';

import { Artwork } from '../components/Artwork';
import { Icon } from '../components/Icon';
import { formatInteger, formatTimestamp } from '../lib/format';
import { privateApi, type ArtworkKind, type ArtworkRecord, type DeletePreview, type OwnerCaption, type OwnerEpisode, type OwnerSource, type OwnerTitle } from './client';
import { Card, ConfirmDialog, Empty, InlineError, usePoll } from './ui';

const RATINGS = ['G', 'PG', 'PG-13', 'R', 'NC-17', 'NR', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'];

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState('');
  const run = useCallback(async (fn: () => Promise<unknown>, success = '') => {
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await fn();
      setNotice(success);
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

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint && <span className="field__hint">{hint}</span>}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="notice" role="status">
      <Icon name="check" size={16} /> {text}
    </p>
  );
}

// ---- Sources ---------------------------------------------------------------------------

export function SourcesEditor({
  titleId,
  episodeId,
  sources,
  allowedOrigins,
  onChanged,
}: {
  titleId: string;
  episodeId?: string;
  sources: OwnerSource[];
  allowedOrigins: string[];
  onChanged: () => Promise<void>;
}) {
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [removing, setRemoving] = useState<OwnerSource | null>(null);
  const action = useAction();

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await action.run(async () => {
      await privateApi.addSource({ titleId, episodeId, url: url.trim(), label: label.trim() || undefined });
      await onChanged();
    }, 'Source added. It plays first because it has the lowest position.');
    if (ok) {
      setUrl('');
      setLabel('');
    }
  };

  return (
    <div className="editor-block" data-testid="sources-editor">
      <h4 className="editor-block__title">Video sources</h4>
      <p className="muted small">The player tries sources in position order and offers the others as alternatives.</p>
      {sources.length === 0 ? (
        <Empty>No video source yet. Viewers see “not available yet”.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data-table data-table--dense">
            <thead>
              <tr>
                <th scope="col" className="num">Position</th>
                <th scope="col">Type</th>
                <th scope="col">Origin</th>
                <th scope="col">Label</th>
                <th scope="col">URL</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.id} data-testid="source-row">
                  <td className="num">{s.position}</td>
                  <td>{s.type === 'hls' ? 'HLS' : 'MP4'}</td>
                  <td>{s.origin === 'remote' ? 'Remote' : 'Library'}</td>
                  <td>{s.label || '—'}</td>
                  <td className="cell-url" title={s.origin === 'remote' ? 'Remote URL (shown truncated)' : s.url}>
                    {s.origin === 'remote' ? new URL(s.url).origin + '/…' : s.url}
                  </td>
                  <td>
                    <button type="button" className="icon-button" aria-label={`Remove ${s.type.toUpperCase()} source at position ${s.position}`} onClick={() => setRemoving(s)}>
                      <Icon name="trash" size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="inline-form" onSubmit={add}>
        <Field
          label="Direct HTTPS media URL"
          hint={
            allowedOrigins.length
              ? `HLS playlist (.m3u8) or MP4 from an approved origin: ${allowedOrigins.join(', ')}. Signed and encoded CDN links are kept exactly as entered.`
              : 'No remote origins are approved. Set MEDIA_ALLOWED_ORIGINS on the server to allow direct HTTPS URLs.'
          }
        >
          {(id) => (
            <input
              id={id}
              className="input"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://cdn.example.com/video/master.m3u8"
              maxLength={8192}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
              data-testid="source-url"
            />
          )}
        </Field>
        <Field label="Label (optional)">
          {(id) => <input id={id} className="input" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Main CDN" />}
        </Field>
        <button type="submit" className="button button--primary" disabled={action.busy || !url} data-testid="source-add">
          <Icon name="plus" size={16} /> Add Source
        </button>
      </form>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
      {removing && (
        <ConfirmDialog
          title="Remove this video source?"
          confirmLabel="Remove Source"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await privateApi.deleteSource(removing.id);
            await onChanged();
          }}
        >
          <p>
            The {removing.type.toUpperCase()} source at position {removing.position}
            {removing.origin === 'library' ? ' stops being offered; the file stays in the media library.' : ' is removed from this title.'}{' '}
            {sources.length === 1 ? 'It is the only source, so viewers will see “not available yet”.' : ''}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---- Captions --------------------------------------------------------------------------

function CaptionsEditor({
  titleId,
  episodeId,
  captions,
  onChanged,
}: {
  titleId: string;
  episodeId?: string;
  captions: OwnerCaption[];
  onChanged: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [language, setLanguage] = useState('en-US');
  const [label, setLabel] = useState('English');
  const [makeDefault, setMakeDefault] = useState(false);
  const [inputKey, setInputKey] = useState(0);
  const [removing, setRemoving] = useState<OwnerCaption | null>(null);
  const action = useAction();

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    const ok = await action.run(async () => {
      await privateApi.uploadCaption(titleId, file, { episode: episodeId, language, label, default: makeDefault });
      await onChanged();
    }, 'Captions uploaded.');
    if (ok) {
      setFile(null);
      setInputKey((k) => k + 1);
    }
  };

  return (
    <div className="editor-block" data-testid="captions-editor">
      <h4 className="editor-block__title">Captions</h4>
      {captions.length === 0 ? (
        <Empty>No captions.</Empty>
      ) : (
        <ul className="chip-list">
          {captions.map((c) => (
            <li key={c.id} className="chip">
              {c.label} <span className="muted">({c.language})</span>
              {c.default && <span className="chip__tag">Default</span>}
              <button type="button" className="chip__remove" aria-label={`Remove ${c.label} captions`} onClick={() => setRemoving(c)}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline-form" onSubmit={upload}>
        <Field label="Caption file" hint="WebVTT (.vtt) or SubRip (.srt, converted to WebVTT), UTF-8, up to 2 MB.">
          {(id) => (
            <input
              key={inputKey}
              id={id}
              className="input"
              type="file"
              accept=".vtt,.srt,text/vtt"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              data-testid="caption-file"
            />
          )}
        </Field>
        <Field label="Language tag">
          {(id) => <input id={id} className="input input--short" value={language} maxLength={20} onChange={(e) => setLanguage(e.target.value)} />}
        </Field>
        <Field label="Label">
          {(id) => <input id={id} className="input input--short" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> Default track
        </label>
        <button type="submit" className="button button--primary" disabled={action.busy || !file} data-testid="caption-upload">
          Upload
        </button>
      </form>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.label} captions?`}
          confirmLabel="Remove Captions"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await privateApi.deleteCaption(removing.id);
            await onChanged();
          }}
        >
          <p>
            Viewers will no longer see the {removing.label} ({removing.language}) track.
            {removing.origin === 'upload' ? ' The uploaded file is deleted.' : ' The library file stays on disk.'}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---- Artwork ---------------------------------------------------------------------------

function ArtworkEditor({ title, onChanged }: { title: OwnerTitle; onChanged: () => Promise<void> }) {
  const action = useAction();
  const [urls, setUrls] = useState({ poster: title.artwork.posterUrl, backdrop: title.artwork.backdropUrl });

  const slot = (kind: 'poster' | 'backdrop') => {
    const image = kind === 'poster' ? title.poster : title.backdrop;
    const mode = kind === 'poster' ? title.artwork.posterMode : title.artwork.backdropMode;
    return (
      <div className={`artwork-slot artwork-slot--${kind}`} key={kind}>
        <div className="artwork-slot__preview">
          <Artwork image={image} alt={`${kind === 'poster' ? 'Poster' : 'Backdrop'} preview`} sizes="240px" shape={kind === 'poster' ? 'poster' : 'landscape'} fallbackLabel="No artwork" />
        </div>
        <div className="artwork-slot__controls">
          <p className="editor-block__title">
            {kind === 'poster' ? 'Poster (2:3)' : 'Backdrop (16:9)'} <span className="muted small">· {mode === 'library' ? 'Uploaded' : mode === 'remote' ? 'Remote URL' : 'None'}</span>
          </p>
          <Field label="Upload JPEG or PNG" hint="Up to 10 MB. Resized to web sizes on the server.">
            {(id) => (
              <input
                id={id}
                className="input"
                type="file"
                accept="image/jpeg,image/png"
                data-testid={`${kind}-file`}
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  await action.run(async () => {
                    await privateApi.uploadArtwork(title.id, kind, file);
                    await onChanged();
                  }, `${kind === 'poster' ? 'Poster' : 'Backdrop'} updated.`);
                }}
              />
            )}
          </Field>
          <form
            className="inline-form"
            onSubmit={async (e) => {
              e.preventDefault();
              await action.run(async () => {
                await privateApi.setArtwork(title.id, kind, 'remote', urls[kind].trim());
                await onChanged();
              }, 'Artwork URL saved.');
            }}
          >
            <Field label="Or an HTTPS image URL from an approved origin">
              {(id) => (
                <input
                  id={id}
                  className="input"
                  type="url"
                  value={urls[kind]}
                  onChange={(e) => setUrls((u) => ({ ...u, [kind]: e.target.value }))}
                  maxLength={2048}
                />
              )}
            </Field>
            <button type="submit" className="button" disabled={action.busy || !urls[kind]}>
              Use URL
            </button>
            {mode !== 'none' && (
              <button
                type="button"
                className="button button--ghost"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await privateApi.setArtwork(title.id, kind, 'none');
                    await onChanged();
                  }, 'Artwork removed. Viewers see the placeholder.')
                }
              >
                Remove
              </button>
            )}
          </form>
        </div>
      </div>
    );
  };

  return (
    <Card title="Artwork" testId="artwork-editor">
      <div className="artwork-grid">{(['poster', 'backdrop'] as const).map(slot)}</div>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
    </Card>
  );
}

// ---- Source page, match and artwork provenance ------------------------------------------

const ARTWORK_STATUS: Record<ArtworkRecord['status'], string> = {
  provider: 'Imported from provider',
  owner: 'Owner artwork',
  placeholder: 'Placeholder',
  review: 'Needs review',
  failed: 'Download failed',
};

const REUSE: Record<ArtworkRecord['reuseStatus'], string> = {
  licensed: 'Licensed (provider terms)',
  owner_supplied: 'Owner supplied',
  not_authorized: 'No authorized source',
};

const KIND_LABEL: Record<ArtworkKind, string> = { poster: 'Poster', backdrop: 'Backdrop', episode_still: 'Episode still' };

function SourceArtworkCard({ title, onChanged }: { title: OwnerTitle; onChanged: () => Promise<void> }) {
  const action = useAction();
  const [key, setKey] = useState(title.externalKey ?? '');
  const [page, setPage] = useState(title.sourcePageUrl ?? '');
  const [suggestions, setSuggestions] = useState<{ externalKey: string; name: string; year: number | null }[] | null>(null);
  const records = title.artworkRecords ?? [];
  const titleLevel = records.filter((r) => r.episodeId === '');
  const stills = records.filter((r) => r.episodeId !== '');
  const row = (kind: ArtworkKind) => titleLevel.find((r) => r.kind === kind);

  const lock = (record: { kind: ArtworkKind; episodeId: string }, locked: boolean) =>
    action.run(async () => {
      await privateApi.setArtworkLock(title.id, record.kind, locked, record.episodeId);
      await onChanged();
    }, locked ? 'Locked: syncs keep this artwork.' : 'Unlocked: the next sync may update it.');

  return (
    <Card title="Source and artwork" testId="source-artwork">
      <dl className="facts facts--grid">
        <div className="facts__wide">
          <dt>Source page</dt>
          <dd data-testid="source-page-url">
            {title.sourcePageUrl ? (
              <a href={title.sourcePageUrl} target="_blank" rel="noopener noreferrer nofollow">
                {title.sourcePageUrl}
              </a>
            ) : (
              <span className="muted">None recorded</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Stable ID</dt>
          <dd data-testid="external-key">{title.externalKey || <span className="muted">Not matched</span>}</dd>
        </div>
        <div>
          <dt>Playback</dt>
          <dd className="muted small">Separate: see Sources. The source page is never played.</dd>
        </div>
      </dl>

      <div className="artwork-provenance" data-testid="artwork-provenance">
        {(['poster', 'backdrop'] as const).map((kind) => {
          const r = row(kind);
          const image = kind === 'poster' ? title.poster : title.backdrop;
          return (
            <div className={`provenance provenance--${kind}`} key={kind} data-testid={`provenance-${kind}`}>
              <div className="provenance__preview">
                <Artwork image={image} alt={`${KIND_LABEL[kind]} preview`} sizes="160px" shape={kind === 'poster' ? 'poster' : 'landscape'} fallbackLabel="Placeholder" />
              </div>
              <div className="provenance__text">
                <p className="editor-block__title">
                  {KIND_LABEL[kind]}{' '}
                  <span className={`badge badge--${r?.status === 'provider' || r?.status === 'owner' ? 'resolved' : r ? 'open' : 'acknowledged'}`} data-testid={`artwork-status-${kind}`}>
                    {r ? ARTWORK_STATUS[r.status] : 'Not checked'}
                  </span>
                  {r?.locked && (
                    <span className="badge badge--acknowledged" data-testid={`artwork-locked-${kind}`}>
                      Locked
                    </span>
                  )}
                </p>
                {r && (
                  <p className="muted small">
                    {r.provider || 'No provider'} · {REUSE[r.reuseStatus]}
                    {r.width && r.height ? ` · ${r.width}×${r.height}` : ''}
                    {r.contentHash ? ` · #${r.contentHash}` : ''}
                  </p>
                )}
                {r?.detail && <p className="small">{r.detail}</p>}
                {r?.attribution && <p className="muted small">{r.attribution}</p>}
                <button
                  type="button"
                  className="button button--ghost button--small"
                  disabled={action.busy}
                  data-testid={`artwork-lock-${kind}`}
                  onClick={() => lock({ kind, episodeId: '' }, !r?.locked)}
                >
                  {r?.locked ? 'Unlock' : 'Lock this choice'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {stills.length > 0 && (
        <p className="muted small" data-testid="still-summary">
          Episode stills: {stills.filter((s) => s.status === 'provider').length} from provider,{' '}
          {stills.filter((s) => s.status === 'owner').length} owner, {stills.filter((s) => !['provider', 'owner'].includes(s.status)).length} placeholder or to review.
        </p>
      )}

      <form
        className="inline-form"
        onSubmit={async (e) => {
          e.preventDefault();
          await action.run(async () => {
            await privateApi.setLinks(title.id, { externalKey: key.trim(), sourcePageUrl: page.trim() });
            await onChanged();
          }, 'Match saved. Refresh artwork to apply it.');
        }}
      >
        <Field label="Correct the match (stable ID)" hint={`tmdb:${title.kind === 'movie' ? 'movie' : 'series'}:<id> from themoviedb.org`}>
          {(id) => <input id={id} className="input" value={key} onChange={(e) => setKey(e.target.value)} maxLength={40} data-testid="external-key-input" />}
        </Field>
        <Field label="Source page (https)">
          {(id) => <input id={id} className="input" type="url" value={page} onChange={(e) => setPage(e.target.value)} maxLength={2048} />}
        </Field>
        <button type="submit" className="button" disabled={action.busy}>
          Save match
        </button>
      </form>
      <div className="button-row">
        <button
          type="button"
          className="button"
          disabled={action.busy}
          data-testid="artwork-refresh"
          onClick={() =>
            action.run(async () => {
              const report = await privateApi.refreshArtwork(title.id);
              await onChanged();
              if (report.notes.length) throw new Error(report.notes.map((n) => n.detail).join(' '));
            }, 'Artwork refreshed. Owner and locked artwork were kept.')
          }
        >
          Refresh artwork
        </button>
        {!title.externalKey && (
          <button
            type="button"
            className="button button--ghost"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                setSuggestions((await privateApi.artworkSuggestions(title.id)).suggestions);
              })
            }
          >
            Find possible matches
          </button>
        )}
      </div>
      {suggestions && (
        <ul className="suggestions" data-testid="match-suggestions">
          {suggestions.length === 0 && <li className="muted small">No TMDB records with this name. Keep the owner artwork, or enter an ID.</li>}
          {suggestions.map((s) => (
            <li key={s.externalKey}>
              <button type="button" className="button button--ghost button--small" onClick={() => setKey(s.externalKey)}>
                Use
              </button>{' '}
              {s.name} {s.year ? `(${s.year})` : ''} <span className="muted small">{s.externalKey}</span>
            </li>
          ))}
        </ul>
      )}
      <InlineError error={action.error} />
      <Notice text={action.notice} />
    </Card>
  );
}

// ---- Details ---------------------------------------------------------------------------

function DetailsEditor({ title, onChanged }: { title: OwnerTitle; onChanged: () => Promise<void> }) {
  const [form, setForm] = useState({
    name: title.name,
    synopsis: title.synopsis,
    year: String(title.year),
    maturityRating: title.maturityRating,
    runtimeMinutes: String(title.runtimeMinutes ?? ''),
    genres: title.genres.join(', '),
    featured: title.featured,
  });
  const action = useAction();
  const set = (key: keyof typeof form) => (value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body: Record<string, unknown> = {
      name: form.name.trim(),
      synopsis: form.synopsis.trim(),
      year: Number(form.year),
      maturityRating: form.maturityRating,
      featured: form.featured,
      genres: form.genres
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean),
    };
    if (title.kind === 'movie' && form.runtimeMinutes) body.runtimeMinutes = Number(form.runtimeMinutes);
    await action.run(async () => {
      await privateApi.updateTitle(title.id, body);
      await onChanged();
    }, 'Details saved.');
  };

  return (
    <Card title="Details" testId="details-editor">
      <form className="form-grid" onSubmit={save}>
        <Field label="Name">{(id) => <input id={id} className="input" value={form.name} maxLength={120} onChange={(e) => set('name')(e.target.value)} required data-testid="title-name" />}</Field>
        <Field label="Year">{(id) => <input id={id} className="input input--short" type="number" min={1888} max={2100} value={form.year} onChange={(e) => set('year')(e.target.value)} required />}</Field>
        <Field label="Maturity rating">
          {(id) => (
            <select id={id} className="input input--short" value={form.maturityRating} onChange={(e) => set('maturityRating')(e.target.value)}>
              {RATINGS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          )}
        </Field>
        {title.kind === 'movie' && (
          <Field label="Runtime (minutes)">
            {(id) => <input id={id} className="input input--short" type="number" min={0} max={1000} value={form.runtimeMinutes} onChange={(e) => set('runtimeMinutes')(e.target.value)} />}
          </Field>
        )}
        <Field label="Genres" hint="Comma-separated, up to 8.">
          {(id) => <input id={id} className="input" value={form.genres} onChange={(e) => set('genres')(e.target.value)} />}
        </Field>
        <Field label="Synopsis">
          {(id) => <textarea id={id} className="input" rows={4} maxLength={2000} value={form.synopsis} onChange={(e) => set('synopsis')(e.target.value)} required />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.featured} onChange={(e) => set('featured')(e.target.checked)} /> Feature on the home page (replaces the current featured title)
        </label>
        <div className="form-actions">
          <button type="submit" className="button button--primary" disabled={action.busy} data-testid="title-save">
            Save Details
          </button>
        </div>
      </form>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
    </Card>
  );
}

// ---- Episodes --------------------------------------------------------------------------

function EpisodeEditor({
  title,
  episode,
  allowedOrigins,
  onChanged,
}: {
  title: OwnerTitle;
  episode: OwnerEpisode;
  allowedOrigins: string[];
  onChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState({ name: episode.name, synopsis: episode.synopsis, runtimeMinutes: String(episode.runtimeMinutes) });
  const [deleting, setDeleting] = useState(false);
  const action = useAction();
  return (
    <details className="episode-editor" data-testid="episode-editor" data-episode-id={episode.id}>
      <summary>
        <span className="episode-editor__code">S{episode.season}:E{episode.episode}</span>
        <span className="episode-editor__name">{episode.name}</span>
        <span className={`badge ${episode.sources.length ? 'badge--resolved' : 'badge--open'}`}>
          {episode.sources.length ? `${episode.sources.length} source${episode.sources.length === 1 ? '' : 's'}` : 'No source'}
        </span>
      </summary>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          await action.run(async () => {
            await privateApi.updateEpisode(episode.id, {
              name: form.name.trim(),
              synopsis: form.synopsis.trim(),
              runtimeMinutes: Number(form.runtimeMinutes) || 0,
            });
            await onChanged();
          }, 'Episode saved.');
        }}
      >
        <Field label="Episode name">{(id) => <input id={id} className="input" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} required />}</Field>
        <Field label="Runtime (minutes)">{(id) => <input id={id} className="input input--short" type="number" min={0} max={1000} value={form.runtimeMinutes} onChange={(e) => setForm({ ...form, runtimeMinutes: e.target.value })} />}</Field>
        <Field label="Synopsis">{(id) => <textarea id={id} className="input" rows={2} maxLength={2000} value={form.synopsis} onChange={(e) => setForm({ ...form, synopsis: e.target.value })} required />}</Field>
        <div className="form-actions">
          <button type="submit" className="button button--primary" disabled={action.busy}>
            Save Episode
          </button>
          <button type="button" className="button button--ghost button--danger-text" onClick={() => setDeleting(true)}>
            Delete Episode
          </button>
        </div>
      </form>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
      <SourcesEditor titleId={title.id} episodeId={episode.id} sources={episode.sources} allowedOrigins={allowedOrigins} onChanged={onChanged} />
      <CaptionsEditor titleId={title.id} episodeId={episode.id} captions={episode.captions} onChanged={onChanged} />
      {deleting && (
        <ConfirmDialog
          title={`Delete S${episode.season}:E${episode.episode} “${episode.name}”?`}
          confirmLabel="Delete Episode"
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await privateApi.deleteEpisode(episode.id);
            await onChanged();
          }}
        >
          <p>
            Removes the episode with its {formatInteger(episode.sources.length)} video source(s) and {formatInteger(episode.captions.length)} caption
            track(s) from the catalog. Its playback history stays in analytics. This cannot be undone.
          </p>
        </ConfirmDialog>
      )}
    </details>
  );
}

function NewEpisodeForm({ title, onChanged }: { title: OwnerTitle; onChanged: () => Promise<void> }) {
  const last = title.seasons?.at(-1);
  const nextSeason = last?.season ?? 1;
  const nextNumber = (last?.episodes.at(-1)?.episode ?? 0) + 1;
  const [form, setForm] = useState({ season: String(nextSeason), episode: String(nextNumber), name: '', synopsis: '', runtimeMinutes: '' });
  const action = useAction();
  const pad = (n: string) => n.padStart(2, '0');
  return (
    <form
      className="form-grid form-grid--compact"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await action.run(async () => {
          await privateApi.createEpisode(title.id, {
            id: `${title.id}-s${pad(form.season)}e${pad(form.episode)}`,
            season: Number(form.season),
            episode: Number(form.episode),
            name: form.name.trim(),
            synopsis: form.synopsis.trim(),
            runtimeMinutes: Number(form.runtimeMinutes) || 0,
          });
          await onChanged();
        }, 'Episode added. Add a video source to make it playable.');
        if (ok) setForm((f) => ({ ...f, episode: String(Number(f.episode) + 1), name: '', synopsis: '', runtimeMinutes: '' }));
      }}
      data-testid="new-episode-form"
    >
      <Field label="Season">{(id) => <input id={id} className="input input--short" type="number" min={1} max={999} value={form.season} onChange={(e) => setForm({ ...form, season: e.target.value })} required />}</Field>
      <Field label="Episode">{(id) => <input id={id} className="input input--short" type="number" min={1} max={9999} value={form.episode} onChange={(e) => setForm({ ...form, episode: e.target.value })} required />}</Field>
      <Field label="Name">{(id) => <input id={id} className="input" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} required />}</Field>
      <Field label="Runtime (minutes)">{(id) => <input id={id} className="input input--short" type="number" min={0} max={1000} value={form.runtimeMinutes} onChange={(e) => setForm({ ...form, runtimeMinutes: e.target.value })} />}</Field>
      <Field label="Synopsis">{(id) => <textarea id={id} className="input" rows={2} maxLength={2000} value={form.synopsis} onChange={(e) => setForm({ ...form, synopsis: e.target.value })} required />}</Field>
      <div className="form-actions">
        <button type="submit" className="button button--primary" disabled={action.busy}>
          <Icon name="plus" size={16} /> Add Episode
        </button>
      </div>
      <InlineError error={action.error} />
      <Notice text={action.notice} />
    </form>
  );
}

// ---- Title editor ----------------------------------------------------------------------

function TitleEditor({ titleId, allowedOrigins, onBack, onListChanged }: { titleId: string; allowedOrigins: string[]; onBack: () => void; onListChanged: () => void }) {
  const { data: title, error, refresh } = usePoll(() => privateApi.title(titleId), 0, [titleId]);
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const publish = useAction();
  const changed = useCallback(async () => {
    await refresh();
    onListChanged();
  }, [refresh, onListChanged]);

  if (error && !title) return <InlineError error={error} onRetry={() => void refresh()} />;
  if (!title) return <p className="muted">Loading title…</p>;
  const published = title.status === 'published';

  return (
    <div className="panel-stack" data-testid="title-editor">
      <div className="toolbar">
        <button type="button" className="button button--ghost button--small" onClick={onBack}>
          <Icon name="back" size={16} /> All titles
        </button>
        <h2 className="toolbar__title">{title.name}</h2>
        <span className={`badge ${published ? 'badge--resolved' : 'badge--acknowledged'}`} data-testid="title-status">
          {published ? 'Published' : 'Draft'}
        </span>
        <div className="toolbar__end">
          <button
            type="button"
            className={`button button--small ${published ? '' : 'button--primary'}`}
            disabled={publish.busy}
            data-testid="toggle-publish"
            onClick={() =>
              publish.run(async () => {
                await privateApi.updateTitle(title.id, { status: published ? 'draft' : 'published' });
                await changed();
              }, published ? 'Unpublished. Viewers can no longer find or play it.' : 'Published. It is now visible to viewers.')
            }
          >
            {published ? 'Unpublish' : 'Publish'}
          </button>
          <button
            type="button"
            className="button button--small button--danger"
            data-testid="delete-title"
            onClick={async () => setPreview(await privateApi.deletePreview(title.id))}
          >
            Delete
          </button>
        </div>
      </div>
      <InlineError error={publish.error} />
      <Notice text={publish.notice} />
      <DetailsEditor key={`d:${title.id}`} title={title} onChanged={changed} />
      <ArtworkEditor key={`a:${title.id}:${title.poster?.src}:${title.backdrop?.src}`} title={title} onChanged={changed} />
      <SourceArtworkCard key={`s:${title.id}:${title.externalKey}:${title.sourcePageUrl}`} title={title} onChanged={changed} />
      {title.kind === 'movie' ? (
        <Card title="Playback">
          <SourcesEditor titleId={title.id} sources={title.sources ?? []} allowedOrigins={allowedOrigins} onChanged={changed} />
          <CaptionsEditor titleId={title.id} captions={title.captions ?? []} onChanged={changed} />
        </Card>
      ) : (
        <Card title="Episodes" testId="episodes-editor">
          {(title.seasons ?? []).length === 0 && <Empty>No episodes yet.</Empty>}
          {(title.seasons ?? []).map((season) => (
            <div key={season.season} className="season-group">
              <h3 className="card__subtitle">Season {season.season}</h3>
              {season.episodes.map((episode) => (
                <EpisodeEditor key={`${episode.id}:${episode.name}:${episode.runtimeMinutes}`} title={title} episode={episode} allowedOrigins={allowedOrigins} onChanged={changed} />
              ))}
            </div>
          ))}
          <h3 className="card__subtitle">Add an episode</h3>
          <NewEpisodeForm title={title} onChanged={changed} />
        </Card>
      )}
      {preview && (
        <ConfirmDialog
          title={`Delete “${preview.name}”?`}
          confirmLabel="Delete Permanently"
          confirmText={preview.name}
          onClose={() => setPreview(null)}
          onConfirm={async () => {
            await privateApi.deleteTitle(title.id, preview.name);
            onListChanged();
            onBack();
          }}
        >
          <p>This permanently removes the title from the catalog:</p>
          <ul className="effect-list" data-testid="delete-effect">
            {preview.kind === 'series' && <li>{formatInteger(preview.episodes)} episode(s)</li>}
            <li>{formatInteger(preview.sources)} video source(s)</li>
            <li>{formatInteger(preview.captions)} caption track(s)</li>
            <li>{formatInteger(preview.playbackSessions)} playback session(s) of analytics history</li>
          </ul>
          <p className="muted small">
            Media files in <code>{preview.mediaFolder}</code> are left on disk. To hide the title without losing anything, unpublish it instead.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---- List ------------------------------------------------------------------------------

function NewTitleForm({ onCreated }: { onCreated: (id: string) => void }) {
  const [form, setForm] = useState({ kind: 'movie', name: '', year: String(new Date().getUTCFullYear()), synopsis: '' });
  const action = useAction();
  const slug = form.name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return (
    <Card title="New title">
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          let created = '';
          const ok = await action.run(async () => {
            const t = await privateApi.createTitle({ id: slug, kind: form.kind, name: form.name.trim(), synopsis: form.synopsis.trim(), year: Number(form.year) });
            created = t.id;
          });
          if (ok && created) onCreated(created);
        }}
        data-testid="new-title-form"
      >
        <Field label="Type">
          {(id) => (
            <select id={id} className="input input--short" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="movie">Movie</option>
              <option value="series">TV show</option>
            </select>
          )}
        </Field>
        <Field label="Name" hint={slug ? `ID: ${slug}` : undefined}>
          {(id) => <input id={id} className="input" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} required />}
        </Field>
        <Field label="Year">{(id) => <input id={id} className="input input--short" type="number" min={1888} max={2100} value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} required />}</Field>
        <Field label="Synopsis">{(id) => <textarea id={id} className="input" rows={3} maxLength={2000} value={form.synopsis} onChange={(e) => setForm({ ...form, synopsis: e.target.value })} required />}</Field>
        <p className="muted small">New titles start as unpublished drafts without artwork.</p>
        <div className="form-actions">
          <button type="submit" className="button button--primary" disabled={action.busy || !slug}>
            Create Draft
          </button>
        </div>
      </form>
      <InlineError error={action.error} />
    </Card>
  );
}

export default function CatalogManager() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('title');
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  const { data, error, refresh } = usePoll(() => privateApi.titles(), 0);

  const select = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('title', id);
    else next.delete('title');
    setParams(next);
  };

  useEffect(() => {
    if (selected) setCreating(false);
  }, [selected]);

  if (selected) {
    return <TitleEditor titleId={selected} allowedOrigins={data?.mediaAllowedOrigins ?? []} onBack={() => select(null)} onListChanged={() => void refresh()} />;
  }

  const items = (data?.items ?? []).filter((t) => t.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div className="panel-stack" data-testid="catalog-manager">
      <div className="toolbar">
        <input className="input input--search" type="search" placeholder="Filter titles" aria-label="Filter titles" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="toolbar__end">
          <button type="button" className="button button--primary button--small" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>
            <Icon name="plus" size={16} /> New Title
          </button>
        </div>
      </div>
      {creating && <NewTitleForm onCreated={(id) => { void refresh(); select(id); }} />}
      <InlineError error={error} onRetry={() => void refresh()} />
      <Card>
        {data && items.length === 0 && <Empty>No titles match.</Empty>}
        {items.length > 0 && (
          <div className="table-wrap">
            <table className="data-table" data-testid="catalog-table">
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Status</th>
                  <th scope="col">Type</th>
                  <th scope="col" className="num">Year</th>
                  <th scope="col" className="num">Episodes</th>
                  <th scope="col" className="num">Sources</th>
                  <th scope="col" className="num">Active reports</th>
                  <th scope="col">Updated (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <th scope="row">
                      <button type="button" className="link-button" onClick={() => select(t.id)} data-testid="catalog-open" data-title-id={t.id}>
                        {t.name}
                      </button>
                      {t.featured && <span className="chip__tag">Featured</span>}
                    </th>
                    <td>
                      <span className={`badge ${t.status === 'published' ? 'badge--resolved' : 'badge--acknowledged'}`}>{t.status === 'published' ? 'Published' : 'Draft'}</span>
                    </td>
                    <td>{t.kind === 'series' ? 'TV show' : 'Movie'}</td>
                    <td className="num">{t.year}</td>
                    <td className="num">{t.kind === 'series' ? formatInteger(t.episodeCount) : '—'}</td>
                    <td className={`num${t.sourceCount === 0 ? ' text-warn' : ''}`}>{formatInteger(t.sourceCount)}</td>
                    <td className={`num${t.activeReports > 0 ? ' text-warn' : ''}`}>{formatInteger(t.activeReports)}</td>
                    <td>{formatTimestamp(t.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
