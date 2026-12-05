import { NavLink, useLocation, useSearchParams } from 'react-router';

import { Wordmark } from './Wordmark';

export function Header() {
  const location = useLocation();
  const [params] = useSearchParams();
  const onBrowse = location.pathname === '/browse';
  const type = onBrowse ? params.get('type') : null;

  return (
    <header className="site-header">
      <div className="site-header__inner">
        <Wordmark />
        <nav className="site-nav" aria-label="Main">
          <NavLink to="/" end className={({ isActive }) => `site-nav__link${isActive ? ' is-active' : ''}`}>
            Home
          </NavLink>
          <NavLink
            to="/browse?type=movie"
            className={`site-nav__link${type === 'movie' ? ' is-active' : ''}`}
            aria-current={type === 'movie' ? 'page' : undefined}
          >
            Movies
          </NavLink>
          <NavLink
            to="/browse?type=series"
            className={`site-nav__link${type === 'series' ? ' is-active' : ''}`}
            aria-current={type === 'series' ? 'page' : undefined}
          >
            TV Shows
          </NavLink>
          <NavLink
            to="/browse"
            className={`site-nav__link site-nav__search${onBrowse && !type ? ' is-active' : ''}`}
            aria-current={onBrowse && !type ? 'page' : undefined}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
              <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M20 20l-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            Search
          </NavLink>
        </nav>
      </div>
    </header>
  );
}
