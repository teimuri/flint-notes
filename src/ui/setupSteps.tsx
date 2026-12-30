/** Getting a key from Cloudflare, and watching the server being built. Used on first launch and when updating the server. */
import { Check, ExternalLink, LoaderCircle } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Cloudflare, R2_PAGE, SIGN_UP_PAGE, type Step, keyPage } from '../lib/cloudflare';
import { PasswordField } from './gateParts';

/** Decides where files go when a server is made. Off by default, because R2 asks for a payment card. */
export function R2Switch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="r2-switch">
      <label className="check"><input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} /><span><b>Store files in R2</b></span></label>
      {on
        ? <p className="muted">Faster, with room for 9.5 GB of images and other files. R2 must be switched on in your Cloudflare account, which asks for a payment card. It is free up to 10 GB, and Flint stops using it before that. <a href={R2_PAGE} target="_blank" rel="noreferrer">Open R2 in Cloudflare</a></p>
        : <p className="muted">Images and other files go to the free databases, with room for about 4 GB. No card is needed.</p>}
    </div>
  );
}

/** `children` says what happens to the key. `r2`: the key must also be allowed to use R2. `before` stands above the steps. */
export function KeySteps({ busy, error, action, onKey, returning, r2 = false, before, children }: { busy: boolean; error: string; action: string; onKey: (key: string) => void; returning?: boolean; r2?: boolean; before?: ReactNode; children?: ReactNode }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <form className="stack" onSubmit={(e) => {
      e.preventDefault();
      const key = Cloudflare.cleanKey(text);
      setBad(!key);
      if (key) onKey(key);
    }}>
      {before}
      <ol className="steps">
        {!returning && <li><b>Make a free Cloudflare account</b><p>No card is needed. Confirm the email they send you. If you already have an account, skip this.</p>
          <a className="button" href={SIGN_UP_PAGE} target="_blank" rel="noreferrer">Create an account <ExternalLink size={14} /></a></li>}
        <li><b>Make a key for Flint</b><p>Sign in if asked. The right permissions are already chosen, so press <em>Continue to summary</em>, then <em>Create Token</em>, then <em>Copy</em>.</p>
          <a className="button" href={keyPage(r2)} target="_blank" rel="noreferrer">Open the key page <ExternalLink size={14} /></a></li>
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
