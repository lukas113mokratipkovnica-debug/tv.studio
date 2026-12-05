import { Link } from 'react-router';

export function Footer() {
  return (
    <footer className="colophon">
      <div className="colophon__inner">
        <p className="colophon__mark" aria-hidden="true">
          MILF <em>Studios</em>
        </p>
        <nav className="colophon__links" aria-label="Footer">
          <Link to="/browse?type=movie">Films</Link>
          <Link to="/browse?type=series">Series</Link>
          <Link to="/search">Search</Link>
        </nav>
        <div className="colophon__credits" data-testid="footer-credits">
          <p className="colophon__credit">Developed by Lucas Advanced Technologies</p>
          <p className="colophon__credit">Special credits to MILF COMMUNITY</p>
        </div>
        <p className="colophon__note">© {new Date().getFullYear()} MILF Studios. Free to watch, no account needed.</p>
      </div>
    </footer>
  );
}
