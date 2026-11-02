'use client';
// The app-wide confirm dialog (see lib/confirm.ts). `confirmAction` mounts the
// host on first use, so no layout needs to render it:
//
//   if (!(await confirmAction({ title: 'Delete Porch light?', message: '…' }))) return;

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, C, Sheet, TextInput } from './AutomationUI';
import {
  ConfirmOptions, currentConfirm, requestConfirm, settleConfirm, subscribeConfirm, typedMatches,
} from '../lib/confirm';

let mounted = false;

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (!mounted && typeof document !== 'undefined') {
    mounted = true;
    const el = document.createElement('div');
    el.dataset.nexoraConfirm = '';
    document.body.appendChild(el);
    createRoot(el).render(<ConfirmHost />);
  }
  return requestConfirm(options);
}

function ConfirmHost() {
  const pending = useSyncExternalStore(subscribeConfirm, currentConfirm, () => null);
  const [typed, setTyped] = useState('');
  useEffect(() => { setTyped(''); }, [pending?.id]);
  if (!pending) return null;

  const { title, message, confirmLabel = 'Delete', tone = 'danger', typeToConfirm } = pending;
  const ready = !typeToConfirm || typedMatches(typed, typeToConfirm);
  const cancel = () => settleConfirm(false);
  const go = () => { if (ready) settleConfirm(true); };

  return (
    <Sheet
      open
      onClose={cancel}
      title={title}
      maxWidth={420}
      footer={
        <div style={{ display: 'flex', gap: 9, justifyContent: 'flex-end' }}>
          <Button onClick={cancel}>Cancel</Button>
          <Button kind={tone === 'danger' ? 'danger' : 'primary'} onClick={go} disabled={!ready}>{confirmLabel}</Button>
        </div>
      }
    >
      <form
        onSubmit={e => { e.preventDefault(); go(); }}
        style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 14, color: C.body, lineHeight: 1.55 }}
      >
        {message && <div>{message}</div>}
        {typeToConfirm && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span style={{ fontSize: 13, color: C.muted }}>
              Type <strong style={{ color: C.text }}>{typeToConfirm}</strong> to confirm
            </span>
            <TextInput
              value={typed}
              onChange={e => setTyped(e.target.value)}
              autoFocus
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-label={`Type ${typeToConfirm} to confirm`}
            />
          </label>
        )}
      </form>
    </Sheet>
  );
}
