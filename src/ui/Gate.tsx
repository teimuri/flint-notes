/** Everything shown before the vault is open: first-time setup, unlock, recovery. */
import { Check, Copy, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiBase } from '../lib/api';
import { KEYS_PAGE } from '../lib/cloudflare';
import { native } from '../lib/native';
import { newRecoveryKey, normalizeRecoveryKey, passwordStrength } from '../lib/crypto';
import { saveAs } from '../vault/portability';
import { createVault, leaveServer, newServer, resetPassword, unlock, useSession, whenAwake } from '../vault/session';
import { canStay, setStaysUnlocked, staysUnlocked } from '../vault/stay';
import { Logo } from './Logo';
import { Welcome } from './FirstLaunch';
import { Card, PasswordField, useSubmit } from './gateParts';
import { toast, useUi } from './ui';

/** Two matching entries of a strong enough password. Reports null until both conditions are met. */
export function NewPassword({ onChange, autoFocus }: { onChange: (password: string | null) => void; autoFocus?: boolean }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const strength = passwordStrength(first);
  useEffect(() => { onChange(first && first === second && strength.score > 0 ? first : null); }, [first, second]);
  return (
    <>
      <PasswordField label="New Master Password" value={first} onChange={setFirst} autoComplete="new-password" autoFocus={autoFocus} />
      <div className={`strength is-${strength.score}`} aria-live="polite"><i /><i /><i /><span>{first ? strength.label : 'Four or more random words work well'}</span></div>
      <PasswordField label="Repeat it" value={second} onChange={setSecond} autoComplete="new-password" />
      {second && first !== second && <p className="form-error">The passwords don't match yet.</p>}
    </>
  );
}

export function RecoveryKeyCard({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Flint recovery key\n\n${value}\n\nThis key opens your vault and resets the Master Password.\nKeep it private and somewhere safe, away from your devices.\nVault: ${apiBase() || location.origin}\nCreated: ${new Date().toISOString().slice(0, 10)}\n`;
  return (
    <div className="recovery">
      <code aria-label="Recovery key">{value.split('-').map((g, i) => <span key={i}>{g}</span>)}</code>
      <div className="button-row">
        <button type="button" className="button" onClick={() => void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="button" onClick={() => void saveAs(new Blob([text], { type: 'text/plain' }), 'flint-recovery-key.txt').catch((e: Error) => toast(e.message, { tone: 'error' }))}><Download size={16} />Download</button>
      </div>
    </div>
  );
}

/** The apps can be pointed at another vault from any screen that is stuck on this one. */
function ChangeVault({ disabled }: { disabled?: boolean }) {
  return native && <button className="text-button is-quiet" disabled={disabled} onClick={() => void leaveServer()}>Use a different vault</button>;
}

const SLOW = 20 * 60_000;
function ServerState({ awake, meanwhile }: { awake: boolean; meanwhile: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), SLOW); return () => clearTimeout(t); }, []);
  return (
    <p className={`gate-message server-state ${awake ? 'is-awake' : ''}`} role="status"><i aria-hidden /><span>{awake ? 'Your server is ready.'
      : slow ? 'Your server is taking longer than usual. You can close Flint and open it again later. It continues from here.'
      : `Your server is starting. A new address usually takes a few minutes. ${meanwhile}`}</span></p>
  );
}

function Setup() {
  const [made] = useState(newServer);
  const [awake, setAwake] = useState(!made);
  const [code, setCode] = useState(() => made?.code ?? new URLSearchParams(location.hash.slice(1)).get('setup') ?? '');
  const fromLink = useState(code !== '')[0];
  const [password, setPassword] = useState<string | null>(null);
  const [recovery, setRecovery] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit();
  // Remove the one-time code from the address bar and history.
  useEffect(() => { if (fromLink) history.replaceState(null, '', location.pathname); }, [fromLink]);
  useEffect(() => { if (made) void whenAwake().then(() => setAwake(true)); }, [made]);

  if (recovery) {
    return (
      <Card title="Save your recovery key">
        <p>If you forget your Master Password, this key is the only way back in. Nobody else can reset it, because the server never sees either one.</p>
        <RecoveryKeyCard value={recovery} />
        <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I saved my recovery key somewhere safe</label>
        {made && <ServerState awake={awake} meanwhile={busy ? 'Your vault opens by itself when it is ready.' : 'Save your key now.'} />}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button is-primary is-wide" disabled={!saved || busy} onClick={() => submit(async () => { sessionStorage.setItem('flint.new', '1'); await createVault(code.trim(), password!, recovery); })}>{!busy ? 'Create vault' : awake ? 'Creating your vault…' : 'Waiting for your server…'}</button>
        <button className="text-button" disabled={busy} onClick={() => setRecovery('')}>Back</button>
      </Card>
    );
  }
  return (
    <Card title="Set up your vault">
      {made && <ServerState awake={awake} meanwhile="Choose your password now." />}
      <p>Choose a Master Password. It encrypts everything on your device before anything is sent.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password && code.trim()) setRecovery(newRecoveryKey()); }}>
        {!fromLink && <label className="field"><span>Setup code</span><input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} autoFocus /><small>It was shown when the server was made, and proves the server is yours.</small></label>}
        <input type="text" name="username" autoComplete="username" value="flint-vault" readOnly hidden />
        <NewPassword onChange={setPassword} autoFocus={fromLink} />
        <button className="button is-primary is-wide" disabled={!password || !code.trim()}>Continue</button>
      </form>
      {made && <p className="muted">Flint did not keep your Cloudflare key. You can delete it on <a href={KEYS_PAGE} target="_blank" rel="noreferrer">Cloudflare's key page</a>.</p>}
      <ChangeVault />
    </Card>
  );
}

function Recover({ onBack }: { onBack: () => void }) {
  const [key, setKey] = useState('');
  const [password, setPassword] = useState<string | null>(null);
  const { busy, error, submit } = useSubmit();
  return (
    <Card title="Reset your password">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password) submit(() => resetPassword(key, password)); }}>
        <label className="field"><span>Recovery key</span><textarea rows={2} className="mono" value={key} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" onChange={(e) => setKey(e.target.value)} /></label>
        <NewPassword onChange={setPassword} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button is-primary is-wide" disabled={busy || !password || !normalizeRecoveryKey(key)}>{busy ? 'Resetting…' : 'Reset and unlock'}</button>
      </form>
      <button className="text-button" disabled={busy} onClick={onBack}>Back to unlock</button>
    </Card>
  );
}

function Unlock() {
  const message = useSession((s) => s.message);
  const [password, setPassword] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [stay, setStay] = useState(staysUnlocked);
  const { busy, error, submit } = useSubmit();
  if (recovering) return <Recover onBack={() => setRecovering(false)} />;
  return (
    <Card title="Unlock your vault">
      {message && <p className="gate-message">{message}</p>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password) submit(() => unlock(password)); }}>
        <input type="text" name="username" autoComplete="username" value="flint-vault" readOnly hidden />
        <PasswordField label="Master Password" value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
        {canStay && <label className="check"><input type="checkbox" checked={stay} onChange={(e) => { setStay(e.target.checked); void setStaysUnlocked(e.target.checked); }} /> Stay unlocked on this device</label>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button is-primary is-wide" disabled={busy || !password}>{busy ? 'Unlocking…' : 'Unlock'}</button>
      </form>
      <button className="text-button" disabled={busy} onClick={() => setRecovering(true)}>Forgot your password?</button>
      <ChangeVault disabled={busy} />
    </Card>
  );
}

function Unreachable() {
  const message = useSession((s) => s.message);
  return (
    <Card title="Can't reach your vault">
      <p className="gate-message">{message}</p>
      {native && <p>Looking for it at <b>{apiBase().replace(/^https?:\/\//, '')}</b></p>}
      <button className="button is-primary is-wide" onClick={() => location.reload()}>Try again</button>
      <ChangeVault />
    </Card>
  );
}

function Screen() {
  const { phase, loaded } = useSession();
  if (phase === 'welcome' || phase === 'returning') return <Welcome returning={phase === 'returning'} />;
  if (phase === 'setup') return <Setup />;
  if (phase === 'locked') return <Unlock />;
  if (phase === 'unreachable') return <Unreachable />;
  return <main className="gate"><div className="gate-card is-quiet" role="status"><Logo size={44} /><p>{phase === 'opening' ? (loaded > 100 ? `Decrypting ${loaded.toLocaleString()} items…` : 'Decrypting your notes…') : ''}</p></div></main>;
}
export function Gate() {
  const dialog = useUi((s) => s.dialog);
  return <><Screen />{dialog}</>;
}
