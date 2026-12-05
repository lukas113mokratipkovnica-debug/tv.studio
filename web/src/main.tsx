import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { Layout } from './components/Layout';
import { Loading } from './components/Status';
import BrowsePage from './pages/BrowsePage';
import HomePage from './pages/HomePage';
import NotFoundPage from './pages/NotFoundPage';
import TitlePage from './pages/TitlePage';
import './styles.css';

// The player (with its on-demand hls.js chunk) and the admin dashboard are split into
// separate bundles and only downloaded when needed.
const WatchPage = lazy(() => import('./pages/WatchPage'));
const AdminApp = lazy(() => import('./admin/AdminApp'));

const deferred = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/browse', element: <BrowsePage /> },
      { path: '/title/:titleId', element: <TitlePage /> },
      { path: '/watch/:titleId', element: deferred(<WatchPage />) },
      { path: '/admin', element: deferred(<AdminApp />) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element.');
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
