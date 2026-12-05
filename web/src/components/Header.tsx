import { Link, useLocation, useSearchParams } from 'react-router';

import { Icon } from './Icon';
import { Wordmark } from './Wordmark';

interface NavItem {
  to: string;
  label: string;
  match: (path: string, type: string | null) => boolean;
  testId: string;
  icon?: boolean;
}

// One navigation row for every screen size: the wordmark, two catalog sections, search.
const NAV: NavItem[] = [
  { to: '/browse?type=movie', label: 'Films', match: (p, t) => p === '/browse' && t === 'movie', testId: 'nav-films' },
  { to: '/browse?type=series', label: 'Series', match: (p, t) => p === '/browse' && t === 'series', testId: 'nav-series' },
  { to: '/search', label: 'Search', match: (p, t) => p === '/search' || (p === '/browse' && !t), testId: 'nav-search', icon: true },
];

export function Header({ overlay = false }: { overlay?: boolean }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const type = params.get('type');
  return (
    <header className={`masthead${overlay ? ' masthead--overlay' : ''}`}>
      <div className="masthead__inner">
        <Wordmark />
        <nav className="masthead__nav" aria-label="Main">
          {NAV.map((item) => {
            const active = item.match(pathname, type);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`masthead__link${item.icon ? ' masthead__link--icon' : ''}${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                aria-label={item.icon ? item.label : undefined}
                data-testid={item.testId}
              >
                {item.icon ? <Icon name="search" size={20} /> : item.label}
                {item.icon && <span className="masthead__link-text">{item.label}</span>}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
