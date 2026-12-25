/** Small pieces shared by the screens shown before the vault is open. */
import { Eye, EyeOff } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { native } from '../lib/native';
import { Logo } from './Logo';
import { ProxyDialog } from './dialogs/Connection';
import { openDialog } from './ui';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="gate"><div className="gate-card"><Logo size={44} /><h1>{title}</h1>{children}
      {native === 'mac' && <button className="text-button is-quiet" onClick={() => openDialog(<ProxyDialog />)}>Proxy</button>}
    </div></main>
  );
}

export function PasswordField({ label, value, onChange, autoComplete, autoFocus }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="field"><span>{label}</span>
      <span className="field-with-button">
        <input type={shown ? 'text' : 'password'} value={value} autoComplete={autoComplete} autoFocus={autoFocus} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="icon-button" aria-label={shown ? 'Hide what you typed' : 'Show what you typed'} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </span>
    </label>
  );
}

export function useSubmit(): { busy: boolean; error: string; submit: (work: () => Promise<void>) => void; done: () => void; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return {
    busy, error,
    submit: (work) => {
      setBusy(true);
      setError('');
      work().catch((err: unknown) => { setError(err instanceof Error ? err.message : 'That did not work'); setBusy(false); });
    },
    done: () => setBusy(false),
    clear: () => setError(''),
  };
}
