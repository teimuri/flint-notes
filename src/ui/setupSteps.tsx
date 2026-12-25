/** Getting a key from Cloudflare, and watching the server being built. Used on first launch and when updating the server. */
import { Check, ExternalLink, LoaderCircle } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Cloudflare, KEY_PAGE, SIGN_UP_PAGE, type Step } from '../lib/cloudflare';
import { PasswordField } from './gateParts';

/** `children` says what happens to the key. */
export function KeySteps({ busy, error, action, onKey, returning, children }: { busy: boolean; error: string; action: string; onKey: (key: string) => void; returning?: boolean; children?: ReactNode }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <form className="stack" onSubmit={(e) => {
      e.preventDefault();
      const key = Cloudflare.cleanKey(text);
      setBad(!key);
      if (key) onKey(key);
    }}>
      <ol className="steps">
        {!returning && <li><b>Make a free Cloudflare account</b><p>No card is needed. Confirm the email they send you. If you already have an account, skip this.</p>
          <a className="button" href={SIGN_UP_PAGE} target="_blank" rel="noreferrer">Create an account <ExternalLink size={14} /></a></li>}
        <li><b>Make a key for Flint</b><p>Sign in if asked. The right permissions are already chosen, so press <em>Continue to summary</em>, then <em>Create Token</em>, then <em>Copy</em>.</p>
          <a className="button" href={KEY_PAGE} target="_blank" rel="noreferrer">Open the key page <ExternalLink size={14} /></a></li>
        <li><b>Paste it here</b><PasswordField label="Cloudflare key" value={text} onChange={(v) => { setText(v); setBad(false); }} autoComplete="off" /></li>
      </ol>
      {(bad || error) && <p className="form-error" role="alert">{bad ? "That doesn't look like a Cloudflare key. Press Copy on Cloudflare's page and paste again." : error}</p>}
      <button className="button is-primary is-wide" disabled={busy || !text.trim()}>{busy ? 'Working…' : action}</button>
      {children ?? <p className="muted">The key goes only to Cloudflare. Flint uses it for this and does not keep it.</p>}
    </form>
  );
}

const STEPS: [Step, string][] = [['address', 'Reserve your address'], ['databases', 'Create the databases'], ['tables', 'Prepare the databases'], ['app', 'Send Flint to your account'], ['start', 'Start your server']];
export function BuildProgress({ step, done, total }: { step: Step; done: number; total: number }) {
  const at = STEPS.findIndex(([id]) => id === step);
  return (
    <ul className="build" role="status">
      {STEPS.map(([id, label], i) => (
        <li key={id} className={i < at ? 'is-done' : i === at ? 'is-now' : ''}>
          {i < at ? <Check size={16} aria-label="Done" /> : i === at ? <LoaderCircle size={16} className="spin" aria-hidden /> : <i aria-hidden />}
          <span>{label}</span>{i === at && total > 1 && <small>{done} of {total}</small>}
        </li>
      ))}
    </ul>
  );
}
