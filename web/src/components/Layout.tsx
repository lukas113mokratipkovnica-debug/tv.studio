import { lazy, Suspense, useEffect, useState } from 'react';
import { Outlet, ScrollRestoration } from 'react-router';

import { OPEN_PRIVATE_ACCESS_EVENT } from '../lib/privateAccess';
import { Footer } from './Footer';
import { Header } from './Header';

// Downloaded only after the F is activated.
const PrivateAccessDialog = lazy(() => import('../private/PrivateAccessDialog'));

/** Listens for the hidden F and mounts the Private Access dialog on demand. */
export function PrivateAccessHost() {
  // Each open gets its own id. The dialog's `close` event arrives as a separate task, so
  // a quick reopen (Escape, then Space on the focused F) must not be undone by the
  // late close of the previous dialog.
  const [openId, setOpenId] = useState(0);
  useEffect(() => {
    let next = 0;
    const onOpen = () => setOpenId(++next);
    window.addEventListener(OPEN_PRIVATE_ACCESS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PRIVATE_ACCESS_EVENT, onOpen);
  }, []);
  if (!openId) return null;
  const id = openId;
  return (
    <Suspense fallback={null}>
      <PrivateAccessDialog key={id} onClose={() => setOpenId((current) => (current === id ? 0 : current))} />
    </Suspense>
  );
}

export function Layout({ chrome = 'full' }: { chrome?: 'full' | 'minimal' }) {
  return (
    <div className={`app-shell app-shell--${chrome}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {chrome === 'full' && <Header />}
      <main id="main" className="app-main" tabIndex={-1}>
        <Outlet />
      </main>
      <Footer />
      <PrivateAccessHost />
      <ScrollRestoration />
    </div>
  );
}
