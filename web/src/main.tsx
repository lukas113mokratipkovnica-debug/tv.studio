import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { Layout } from './components/Layout';
import { Loading } from './components/Status';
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

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element.');
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
