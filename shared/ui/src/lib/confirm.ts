// One confirm dialog for the whole app, replacing window.confirm (which looks
// out of place, and which a phone webview may not show at all). Callers await
// `confirmAction(...)` and get true or false; the dialog itself is rendered by
// components/ConfirmDialog.tsx, which subscribes to this store.

export interface ConfirmOptions {
  title: string;
  /** What will happen, in plain words. */
  message?: string;
  /** The button that goes ahead, e.g. "Delete". Defaults to "Delete". */
  confirmLabel?: string;
  /** `danger` (default) for anything that removes something. */
  tone?: 'danger' | 'primary';
  /** For the heaviest deletes: the user must type this before the button
   *  enables (compared case-insensitively, ignoring surrounding spaces). */
  typeToConfirm?: string;
}

export interface PendingConfirm extends ConfirmOptions {
  id: number;
}

let current: { pending: PendingConfirm; resolve: (ok: boolean) => void } | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(l => l());
}

/** Ask the user to confirm. Resolves false if they cancel, or if another
 *  confirm replaces this one before they answer. */
export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  current?.resolve(false);
  return new Promise<boolean>(resolve => {
    current = { pending: { ...options, id: nextId++ }, resolve };
    emit();
  });
}

/** Answer the open confirm (no-op if none is open). */
export function settleConfirm(ok: boolean) {
  if (!current) return;
  const { resolve } = current;
  current = null;
  resolve(ok);
  emit();
}

export function currentConfirm(): PendingConfirm | null {
  return current?.pending ?? null;
}

export function subscribeConfirm(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function typedMatches(typed: string, expected: string): boolean {
  return typed.trim().toLowerCase() === expected.trim().toLowerCase();
}
