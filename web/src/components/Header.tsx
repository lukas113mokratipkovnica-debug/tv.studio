import { Link, useLocation, useSearchParams } from 'react-router';

import { Icon, type IconName } from './Icon';
import { Wordmark } from './Wordmark';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  match: (path: string, type: string | null) => boolean;
  testId: string;
}

const NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: 'home', match: (p) => p === '/', testId: 'nav-home' },
  { to: '/browse?type=movie', label: 'Movies', icon: 'film', match: (p, t) => p === '/browse' && t === 'movie', testId: 'nav-movies' },
  { to: '/browse?type=series', label: 'TV Shows', icon: 'tv', match: (p, t) => p === '/browse' && t === 'series', testId: 'nav-shows' },
  { to: '/search', label: 'Search', icon: 'search', match: (p, t) => p === '/search' || (p === '/browse' && !t), testId: 'nav-search' },
];

function NavLinks({ variant }: { variant: 'pill' | 'tab' }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const type = params.get('type');
  return (
    <>
      {NAV.map((item) => {
        const active = item.match(pathname, type);
        return (
          <Link
            key={item.to}
            to={item.to}
            className={`${variant === 'pill' ? 'pill-nav__link' : 'tab-bar__link'}${active ? ' is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            data-testid={`${item.testId}-${variant}`}
          >
            <Icon name={item.icon} size={variant === 'pill' ? 18 : 22} />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </>
  );
}

/** Desktop: wordmark plus a floating pill navigation. Mobile: wordmark on top, tab bar at the bottom. */
export function Header() {
  return (
    <>
      <header className="site-header">
        <div className="site-header__inner">
          <Wordmark />
          <nav className="pill-nav" aria-label="Main">
            <NavLinks variant="pill" />
          </nav>
        </div>
      </header>
      <nav className="tab-bar" aria-label="Main (mobile)">
        <NavLinks variant="tab" />
      </nav>
    </>
  );
}
