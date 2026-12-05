import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { ApiError } from '../api';
import { Icon } from '../components/Icon';
import { Loading } from '../components/Status';
import { useDocumentTitle } from '../lib/useAsync';
import { privateApi, SESSION_ENDED_EVENT, type PrivateSession, type Role } from './client';
import { PrivateAccessForm } from './PrivateAccessDialog';
import './panels.css';

type GateState =
  | { kind: 'checking' }
  | { kind: 'locked'; reason: 'signed-out' | 'ended' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; session: PrivateSession };

/**
 * Every panel renders inside this gate. It asks the server for the session on load, when
 * the page is restored from the back/forward cache, and when the tab becomes visible
 * again; any 401 from a panel request locks the panel and drops its data at once.
 */
export function PanelShell({
  role,
  title,
  children,
}: {
  role: Role;
  title: string;
  children: (session: PrivateSession) => ReactNode;
}) {
  const [state, setState] = useState<GateState>({ kind: 'checking' });
  const navigate = useNavigate();
  const location = useLocation();
  useDocumentTitle(title);

  const check = useCallback(async () => {
    try {
      const session = await privateApi.session();
      if (session.role !== role) {
        navigate(session.home, { replace: true });
        return;
      }
      setState({ kind: 'ready', session });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setState((s) => ({ kind: 'locked', reason: s.kind === 'ready' ? 'ended' : 'signed-out' }));
      } else {
        setState({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Private Access is not available.' });
      }
    }
  }, [navigate, role]);

  useEffect(() => {
    void check();
    const onEnded = () => setState({ kind: 'locked', reason: 'ended' });
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setState({ kind: 'checking' });
        void check();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    window.addEventListener(SESSION_ENDED_EVENT, onEnded);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener(SESSION_ENDED_EVENT, onEnded);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  const signOut = async () => {
    try {
      await privateApi.signOut();
    } catch {
      // The session may already have ended; leaving is still correct.
    }
    navigate('/', { replace: true });
  };

  return (
    <div className="panel-app" data-testid={`${role}-panel-shell`}>
      <header className="panel-bar">
        <div className="panel-bar__brand">
          <Link to="/" className="panel-bar__home" aria-label="MILF Studios home">
            MILF Studios
          </Link>
          <span className="panel-bar__divider" aria-hidden="true" />
          <span className="panel-bar__title">{title}</span>
        </div>
        {state.kind === 'ready' && (
          <div className="panel-bar__session">
            <span className="chip chip--role" data-testid="session-role">
              {role === 'owner' ? 'Owner' : 'Moderator'}
            </span>
            <span className="panel-bar__audit" title="Audit correlation ID for this session. It identifies a session, not a person.">
              Session <code data-testid="session-audit-id">{state.session.auditId}</code>
            </span>
            <button type="button" className="button button--ghost button--small" onClick={signOut} data-testid="sign-out">
              <Icon name="signOut" size={16} />
              Sign Out
            </button>
          </div>
        )}
      </header>
      <main className="panel-main" id="main" tabIndex={-1}>
        {state.kind === 'checking' && <Loading label="Checking access…" />}
        {state.kind === 'unavailable' && (
          <div className="panel-locked">
            <p className="status__title">Private Access is not available</p>
            <p>{state.message}</p>
            <button type="button" className="button button--primary" onClick={() => void check()}>
              Try Again
            </button>
          </div>
        )}
        {state.kind === 'locked' && (
          <div className="panel-locked" data-testid="panel-locked">
            <span className="dialog__badge" aria-hidden="true">
              <Icon name="lock" size={18} />
            </span>
            <h1 className="dialog__title">Private Access</h1>
            {state.reason === 'ended' && (
              <p className="panel-locked__note" role="status">
                This session has ended. Enter the password again to continue.
              </p>
            )}
            <PrivateAccessForm
              next={location.pathname}
              onSignedIn={(home) => {
                if (home !== location.pathname) navigate(home, { replace: true });
                else void check();
              }}
            />
          </div>
        )}
        {state.kind === 'ready' && children(state.session)}
      </main>
    </div>
  );
}
