import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';

import { ApiError } from '../api';
import { Icon } from '../components/Icon';
import { privateApi } from './client';

/** Shared by the dialog and the locked panel screen. */
export function PrivateAccessForm({ next, onSignedIn }: { next?: string; onSignedIn: (home: string) => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      const session = await privateApi.signIn(password, next);
      setPassword('');
      onSignedIn(session.home);
    } catch (err) {
      setPassword('');
      if (err instanceof ApiError && (err.status === 401 || err.status === 429)) setError(err.message);
      else if (err instanceof ApiError) setError(err.message);
      else setError('Private Access is not available right now.');
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="access-form" onSubmit={submit} data-testid="private-access-form">
      {/* A fixed, non-secret account name lets password managers save and fill this form. */}
      <input
        className="visually-hidden"
        type="text"
        name="username"
        autoComplete="username"
        value="MILF Studios Private Access"
        readOnly
        tabIndex={-1}
        aria-hidden="true"
      />
      <label htmlFor={inputId} className="field__label">
        Password
      </label>
      <input
        ref={inputRef}
        id={inputId}
        className="input input--large"
        type="password"
        name="password"
        autoComplete="current-password"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        maxLength={256}
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        data-testid="private-access-password"
      />
      <p id={errorId} className="form-error" role="alert" data-testid="private-access-error">
        {error}
      </p>
      <button type="submit" className="button button--primary button--block" disabled={busy || !password} data-testid="private-access-submit">
        {busy ? 'Checking…' : 'Continue'}
      </button>
    </form>
  );
}

/** The discreet dialog opened by the F in the wordmark. */
export default function PrivateAccessDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  const navigate = useNavigate();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input[type=password]')?.focus();
    const onCancel = () => onClose();
    dialog.addEventListener('close', onCancel);
    return () => {
      dialog.removeEventListener('close', onCancel);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog--access"
      aria-labelledby={titleId}
      data-testid="private-access-dialog"
      onPointerDown={(event) => {
        downOnBackdrop.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        // Only a press that starts and ends on the backdrop closes it. The click that ends
        // the double-tap which opened the dialog started on the F, so it is ignored.
        if (event.target === dialogRef.current && downOnBackdrop.current) dialogRef.current?.close();
        downOnBackdrop.current = false;
      }}
    >
      <div className="dialog__body">
        <div className="dialog__header">
          <span className="dialog__badge" aria-hidden="true">
            <Icon name="lock" size={18} />
          </span>
          <h2 id={titleId} className="dialog__title">
            Private Access
          </h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={() => dialogRef.current?.close()}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <PrivateAccessForm
          onSignedIn={(home) => {
            dialogRef.current?.close();
            navigate(home);
          }}
        />
      </div>
    </dialog>
  );
}
