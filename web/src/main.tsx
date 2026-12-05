import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { Layout } from './components/Layout';
import { Loading } from './components/Status';
import { StudioSignature } from './components/StudioSignature';
import { endIntro, isIntroPlaying, startIntroIfEligible } from './lib/intro';
import { prefetchFromLocation } from './lib/prefetch';
import { startSignature } from './lib/signature';
import HomePage from './pages/HomePage';
import './styles.css';

// The player (with its on-demand hls.js chunk) and the private panels are split into
// separate bundles and only downloaded when needed.
// Pages other than home are separate chunks too, which keeps the first load small.
const BrowsePage = lazy(() => import('./pages/BrowsePage'));
const TitlePage = lazy(() => import('./pages/TitlePage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const WatchPage = lazy(() => import('./pages/WatchPage'));
const OwnerApp = lazy(() => import('./private/OwnerApp'));
const ModeratorApp = lazy(() => import('./private/ModeratorApp'));
const AccessEntry = lazy(() => import('./private/AccessEntry'));

// First public visit only: checks localStorage before anything renders, so returning
// visitors never see the overlay or download the intro chunk.
startIntroIfEligible();

// A direct visit to /watch requests its video data while the player code downloads.
prefetchFromLocation(window.location);

const deferred = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/browse', element: deferred(<BrowsePage />) },
      { path: '/search', element: deferred(<BrowsePage mode="search" />) },
      { path: '/title/:titleId', element: deferred(<TitlePage />) },
      { path: '*', element: deferred(<NotFoundPage />) },
    ],
  },
  {
    // Video first: no site navigation around the player.
    element: <Layout chrome="minimal" />,
    children: [{ path: '/watch/:titleId', element: deferred(<WatchPage />) }],
  },
  { path: '/owner', element: deferred(<OwnerApp />) },
  { path: '/moderator', element: deferred(<ModeratorApp />) },
  { path: '/admin', element: deferred(<AccessEntry />) },
]);

// The one studio-signature scheduler for the whole visit (lib/signature.ts).
const signature = startSignature(isIntroPlaying);

// Any navigation ends the intro (the page underneath is inert, so this is a history
// navigation such as Back).
{
  let path = window.location.pathname + window.location.search;
  router.subscribe((state) => {
    const next = state.location.pathname + state.location.search;
    if (next !== path) endIntro('navigation');
    path = next;
    signature.poke();
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element.');
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
    <StudioSignature scheduler={signature} />
  </StrictMode>,
);
