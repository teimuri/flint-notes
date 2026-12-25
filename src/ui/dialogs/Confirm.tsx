import { useState } from 'react';
import { closeDialog } from '../ui';
import { Dialog } from './Dialog';

export function ConfirmDialog({ title, body, action, danger, onConfirm }: { title: string; body: string; action: string; danger?: boolean; onConfirm: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog title={title} className="dialog-small">
      <p>{body}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="button" onClick={closeDialog}>Cancel</button>
        <button className={`button ${danger ? 'is-danger' : 'is-primary'}`} disabled={busy} autoFocus
          onClick={async () => {
            setBusy(true);
            try { await onConfirm(); closeDialog(); } catch (err) { setError(err instanceof Error ? err.message : 'That did not work'); setBusy(false); }
          }}>{action}</button>
      </div>
    </Dialog>
  );
}
