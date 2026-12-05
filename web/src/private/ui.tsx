import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Icon } from '../components/Icon';
import { formatInteger, formatTimestamp } from '../lib/format';

/** Loads data now and every `intervalMs` while the tab is visible. */
export function usePoll<T>(load: () => Promise<T>, intervalMs: number, deps: readonly unknown[] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    try {
      const value = await loadRef.current();
      setData(value);
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void refresh();
    if (intervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, intervalMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, intervalMs, ...deps]);

  return { data, error, loading, refresh, setData };
}

export function Card({
  title,
  actions,
  children,
  className = '',
  testId,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  const headingId = useId();
  return (
    <section className={`card ${className}`} aria-labelledby={title ? headingId : undefined} data-testid={testId}>
      {(title || actions) && (
        <div className="card__header">
          {title && (
            <h2 className="card__title" id={headingId}>
              {title}
            </h2>
          )}
          {actions && <div className="card__actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, unit, tone, testId }: { label: string; value: number | string; unit?: string; tone?: 'warn' | 'ok'; testId?: string }) {
  return (
    <div className={`stat${tone ? ` stat--${tone}` : ''}`} data-testid={testId}>
      <span className="stat__label">{label}</span>
      <span className="stat__value">
        {typeof value === 'number' ? formatInteger(value) : value}
        {unit && <span className="stat__unit"> {unit}</span>}
      </span>
    </div>
  );
}

const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

/** "5 minutes ago" plus the exact UTC time on hover/long-press. */
export function TimeAgo({ ms, now = Date.now() }: { ms: number; now?: number }) {
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  const text =
    abs < 45
      ? 'just now'
      : abs < 3600
        ? relative.format(Math.round(seconds / 60), 'minute')
        : abs < 86400
          ? relative.format(Math.round(seconds / 3600), 'hour')
          : relative.format(Math.round(seconds / 86400), 'day');
  return (
    <time dateTime={new Date(ms).toISOString()} title={formatTimestamp(ms)}>
      {text}
    </time>
  );
}

export function InlineError({ error, onRetry }: { error?: Error; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="inline-error" role="alert">
      <Icon name="alert" size={16} />
      <span>{error.message}</span>
      {onRetry && (
        <button type="button" className="link-button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty-note">{children}</p>;
}

/**
 * Confirmation dialog that states the actual effect. When `confirmText` is given, the
 * person must type it exactly before the destructive button is enabled.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  confirmText,
  danger = true,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const inputId = useId();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!dialog.open) dialog.showModal();
    dialog.addEventListener('close', onClose);
    return () => {
      dialog.removeEventListener('close', onClose);
      opener?.focus?.();
    };
  }, [onClose]);

  const ready = !confirmText || typed === confirmText;
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} data-testid="confirm-dialog">
      <form
        className="dialog__body"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!ready || busy) return;
          setBusy(true);
          setError('');
          try {
            await onConfirm();
            ref.current?.close();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'The action failed.');
            setBusy(false);
          }
        }}
      >
        <h2 id={titleId} className="dialog__title">
          {title}
        </h2>
        <div className="dialog__content">{children}</div>
        {confirmText && (
          <div className="field">
            <label htmlFor={inputId} className="field__label">
              Type <strong>{confirmText}</strong> to confirm
            </label>
            <input
              id={inputId}
              className="input"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              data-testid="confirm-input"
            />
          </div>
        )}
        <p className="form-error" role="alert">
          {error}
        </p>
        <div className="dialog__actions">
          <button type="button" className="button button--ghost" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button
            type="submit"
            className={`button ${danger ? 'button--danger' : 'button--primary'}`}
            disabled={!ready || busy}
            data-testid="confirm-action"
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Unknown';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: i === 0 ? 0 : 1 }).format(value)} ${units[i]}`;
}

export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} hr`;
  if (h > 0) return `${h} hr ${m} min`;
  return `${m} min`;
}
