import { Link } from 'react-router';

import { EmptyState } from '../components/Status';
import { useDocumentTitle } from '../lib/useAsync';

export default function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <div className="page">
      <EmptyState title="This page does not exist.">
        <Link to="/" className="button button--primary">
          Go to the home page
        </Link>
      </EmptyState>
    </div>
  );
}
