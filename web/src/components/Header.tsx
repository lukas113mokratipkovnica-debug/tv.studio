import { useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';

import { useAutoHideHeader } from '../lib/autoHideHeader';
import { HeaderSearch } from './HeaderSearch';
import { Wordmark } from './Wordmark';

interface NavItem {
  to: string;
  label: string;
  match: (path: string, type: string | null) => boolean;
  testId: string;
}

const NAV: NavItem[] = [
  { to: '/browse?type=movie', label: 'Films', match: (p, t) => p === '/browse' && t === 'movie', testId: 'nav-films' },
  { to: '/browse?type=series', label: 'Series', match: (p, t) => p === '/browse' && t === 'series', testId: 'nav-series' },
];

/**
 * The floating header: a dark translucent bar inset from the screen edges (and the iPhone
 * safe area), with the wordmark on the left and search at the far right. It slides away
 * on a deliberate downward scroll and returns on an upward one, and stays put while
 * search is open or keyboard focus is inside it. It is fixed, so it never moves content.
 */
export function Header() {
  const headerRef = useRef<HTMLElement>(null);
  const [searching, setSearching] = useState(false);
  const { pathname, search } = useLocation();
  const [params] = useSearchParams();
  const type = params.get('type');
  useAutoHideHeader(headerRef, pathname + search);
  return (
    <header ref={headerRef} className={`masthead${searching ? ' is-searching' : ''}`} data-testid="masthead">
      <div className="masthead__bar">
        <div className="masthead__brand">
          <Wordmark />
        </div>
        <nav className="masthead__nav" aria-label="Main">
          {NAV.map((item) => {
            const active = item.match(pathname, type);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`masthead__link${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                data-testid={item.testId}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <HeaderSearch open={searching} onOpenChange={setSearching} />
      </div>
    </header>
  );
}
