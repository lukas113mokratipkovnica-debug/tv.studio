import type { ReactNode } from 'react';

import { Icon } from './Icon';

export function Loading({ label = 'Loading…' }: { label?: string }) {
  // Fills the viewport so the footer does not jump when content arrives.
  return (
    <div className="status status--page" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  code,
  onRetry,
  children,
}: {
  title?: string;
  message: string;
  code?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="status status--error" role="alert">
      <Icon name="alert" size={28} className="status__icon" />
      <p className="status__title">{title}</p>
      <p>{message}</p>
      {code && <p className="status__code">Code: {code}</p>}
      <div className="actions">
        {onRetry && (
          <button type="button" className="button button--primary" onClick={onRetry} data-testid="retry">
            <Icon name="refresh" size={18} />
            Try Again
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="status status--empty">
      <p className="status__title">{title}</p>
      {children}
    </div>
  );
}
