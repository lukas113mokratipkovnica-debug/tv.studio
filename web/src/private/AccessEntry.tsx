import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { Icon } from '../components/Icon';
import { Loading } from '../components/Status';
import { useDocumentTitle } from '../lib/useAsync';
import { privateApi } from './client';
import { PrivateAccessForm } from './PrivateAccessDialog';
import './panels.css';

/**
 * /admin (the address used before Private Access existed). Not linked anywhere: it sends
 * a signed-in session to its own panel, otherwise shows the same single password form.
 */
export default function AccessEntry() {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  useDocumentTitle('Private Access');

  useEffect(() => {
    privateApi.session().then(
      (s) => navigate(s.home, { replace: true }),
      () => setChecking(false),
    );
  }, [navigate]);

  if (checking) return <Loading label="Checking access…" />;
  return (
    <div className="panel-app">
      <main className="panel-main" id="main" tabIndex={-1}>
        <div className="panel-locked" data-testid="panel-locked">
          <span className="dialog__badge" aria-hidden="true">
            <Icon name="lock" size={18} />
          </span>
          <h1 className="dialog__title">Private Access</h1>
          <PrivateAccessForm onSignedIn={(home) => navigate(home, { replace: true })} />
        </div>
      </main>
    </div>
  );
}
