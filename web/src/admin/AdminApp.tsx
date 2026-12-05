import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { api, ApiError, type AdminSession, type AdminStats, type StatsRange } from '../api';
import { ErrorState, Loading } from '../components/Status';
import { formatHours, formatInteger, formatTimestamp } from '../lib/format';
import { useDocumentTitle } from '../lib/useAsync';
import { WatchTimeChart } from './WatchTimeChart';

const RANGES: { value: StatsRange; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];
const LIVE_REFRESH_MS = 10_000;

function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

function SignIn({ onSignedIn }: { onSignedIn: (session: AdminSession) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const userId = useId();
  const passId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await api.signIn(username.trim(), password));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-signin">
      <form className="card admin-signin__card" onSubmit={submit} data-testid="admin-signin">
        <h1 className="page__title">Administrator sign-in</h1>
        <div className="field">
          <label htmlFor={userId} className="field__label">
            Username
          </label>
          <input
            id={userId}
            className="input"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            name="username"
          />
        </div>
        <div className="field">
          <label htmlFor={passId} className="field__label">
            Password
          </label>
          <input
            id={passId}
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            name="password"
          />
        </div>
        {error && (
          <p className="form-error" role="alert" data-testid="signin-error">
            {error}
          </p>
        )}
        <button type="submit" className="button button--primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign In'}
        </button>
        <Link to="/" className="link-button">
          Back to MILF Studios
        </Link>
      </form>
    </div>
  );
}

function StatCard({ label, value, hint, live, testId }: { label: string; value: string; hint?: string; live?: boolean; testId: string }) {
  return (
    <div className="stat-card" data-testid={testId}>
      <p className="stat-card__label">
        {live && <span className="live-dot" aria-hidden="true" />}
        {label}
      </p>
      <p className="stat-card__value">{value}</p>
      {hint && <p className="stat-card__hint">{hint}</p>}
    </div>
  );
}

function Dashboard({ session, onSignedOut }: { session: AdminSession; onSignedOut: () => void }) {
  const [range, setRange] = useState<StatsRange>('7d');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [watchingNow, setWatchingNow] = useState<number | null>(null);
  const [liveAt, setLiveAt] = useState<number | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) onSignedOut();
      else setError(err instanceof Error ? err : new Error(String(err)));
    },
    [onSignedOut],
  );

  const loadStats = useCallback(() => {
    setError(null);
    api.stats(range).then((s) => {
      setStats(s);
      setWatchingNow(s.watchingNow);
      setLiveAt(s.to);
    }, handleAuthError);
  }, [range, handleAuthError]);

  useEffect(loadStats, [loadStats]);

  // "Watching Now" stays live regardless of the selected range.
  useEffect(() => {
    const timer = window.setInterval(() => {
      api.live().then((l) => {
        setWatchingNow(l.watchingNow);
        setLiveAt(l.at);
      }, handleAuthError);
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [handleAuthError]);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await api.signOut(session.csrfToken);
    } catch {
      // The session may already be gone; either way the visitor is signed out locally.
    }
    onSignedOut();
  };

  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? '';

  return (
    <div className="page admin" data-testid="admin-dashboard">
      <div className="admin__header">
        <div>
          <h1 className="page__title">Dashboard</h1>
          <p className="admin__subtitle">Signed in as {session.username}</p>
        </div>
        <div className="admin__actions">
          <div className="segmented" role="group" aria-label="Time range">
            {RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                className={`segmented__option${range === r.value ? ' is-selected' : ''}`}
                aria-pressed={range === r.value}
                onClick={() => setRange(r.value)}
                data-testid={`range-${r.value}`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button type="button" className="button button--ghost" onClick={signOut} disabled={signingOut} data-testid="sign-out">
            Sign Out
          </button>
        </div>
      </div>

      {error && <ErrorState message={error.message} onRetry={loadStats} />}
      {!stats && !error && <Loading label="Loading statistics…" />}

      {stats && (
        <>
          <div className="stat-grid">
            <StatCard
              testId="stat-watching-now"
              label="Watching Now"
              value={formatInteger(watchingNow ?? stats.watchingNow)}
              hint={liveAt ? `Live · updated ${formatTimestamp(liveAt)}` : 'Live'}
              live
            />
            <StatCard testId="stat-playback-starts" label="Playback Starts" value={formatInteger(stats.playbackStarts)} hint={`Last ${rangeLabel}`} />
            <StatCard testId="stat-hours-watched" label="Hours Watched" value={formatHours(stats.hoursWatched)} hint={`Last ${rangeLabel}`} />
            <StatCard testId="stat-playback-errors" label="Playback Errors" value={formatInteger(stats.playbackErrors)} hint={`Last ${rangeLabel}`} />
          </div>

          <section className="card">
            <WatchTimeChart stats={stats} />
          </section>

          <section className="card" aria-labelledby="top-titles">
            <h2 id="top-titles" className="row__title">
              Top 10 titles
            </h2>
            {stats.topTitles.length === 0 ? (
              <p className="status__title" data-testid="top-titles-empty">
                No playback recorded in the last {rangeLabel}.
              </p>
            ) : (
              <table className="data-table" data-testid="top-titles">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Title</th>
                    <th scope="col" className="num">
                      Hours watched
                    </th>
                    <th scope="col" className="num">
                      Playback starts
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stats.topTitles.map((t, i) => (
                    <tr key={t.titleId}>
                      <td>{i + 1}</td>
                      <td>
                        <Link to={`/title/${t.titleId}`}>{t.name}</Link>
                        <span className="data-table__kind">{t.kind === 'series' ? 'TV show' : t.kind === 'movie' ? 'Movie' : ''}</span>
                      </td>
                      <td className="num">{formatHours(t.hoursWatched)}</td>
                      <td className="num">{formatInteger(t.playbackStarts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <p className="admin__footnote">
            Ranges cover whole UTC {stats.bucket === 'hour' ? 'hours' : 'days'}, ending now. Watch time counts only active
            playback; paused, seeking, and idle time is excluded. A viewer stops counting as watching 90 seconds after their
            last heartbeat.
          </p>
        </>
      )}
    </div>
  );
}

export default function AdminApp() {
  useDocumentTitle('Admin');
  useNoIndex();
  const [session, setSession] = useState<AdminSession | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api
      .adminSession()
      .then(setSession, () => setSession(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <Loading label="Checking your session…" />;
  if (!session) return <SignIn onSignedIn={setSession} />;
  return <Dashboard session={session} onSignedOut={() => setSession(null)} />;
}
