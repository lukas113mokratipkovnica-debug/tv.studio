import { Link } from 'react-router';

export function Footer() {
  return (
    <footer className="colophon" data-testid="footer">
      <div className="colophon__inner">
        <div className="colophon__brand">
          <p className="colophon__mark" aria-hidden="true">
            MILF <em>Studios</em>
          </p>
          <p className="colophon__slogan" data-testid="footer-slogan">
            Press play. Feel the frame.
          </p>
        </div>
        <nav className="colophon__links" aria-label="Footer">
          <Link to="/browse?type=movie">Films</Link>
          <Link to="/browse?type=series">Series</Link>
          <Link to="/search">Search</Link>
        </nav>
        <p className="colophon__credit" data-testid="footer-developer">
          Developed by Lucas
        </p>
        <p className="colophon__note" data-testid="footer-copyright">
          © {new Date().getFullYear()} MILF Studios
        </p>
        {/* Always the last line of the footer. */}
        <p className="colophon__credit colophon__credit--last" data-testid="footer-community">
          Special credits to MILF Community
        </p>
      </div>
    </footer>
  );
}
