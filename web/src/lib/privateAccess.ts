// The hidden F in the wordmark asks the app shell to open the Private Access dialog.
// A DOM event keeps the dialog (and the private API client) out of the public bundle:
// the shell imports it on demand.
export const OPEN_PRIVATE_ACCESS_EVENT = 'milf:open-private-access';

export function openPrivateAccess(): void {
  window.dispatchEvent(new CustomEvent(OPEN_PRIVATE_ACCESS_EVENT));
}
