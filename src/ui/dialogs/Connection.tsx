/** Which server Flint uses, how it gets there, and keeping that server up to date. */
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SERVER_REVISION } from '@shared/api';
import { commitAll } from '../../editor/hub';
import { api, apiBase } from '../../lib/api';
import { Cloudflare, CloudflareError, type Step, appTransport } from '../../lib/cloudflare';
import { type Proxy, getProxy, native, setProxy } from '../../lib/native';
import { type Changes, type Offer, type Opened, type Standing, checkForUpdate } from '../../lib/release';
import { changeVault, start, useSession } from '../../vault/session';
import { staysUnlocked } from '../../vault/stay';
import { getSettings, updateSettings, useVault } from '../../vault/store';
import { flush, unsavedCount } from '../../vault/sync';
import { useSubmit } from '../gateParts';
import { restart } from '../pwa';
import { closeDialog, openDialog, toast } from '../ui';
import { BuildProgress, KeySteps } from '../setupSteps';
import { ConfirmDialog } from './Confirm';
import { Dialog } from './Dialog';

/** Asks something small that needs no sign-in: the person's own server, or Cloudflare while there is none. */
async function reachable(): Promise<boolean> {
  if (apiBase()) return api.status().then(() => true, () => false);
  return (await appTransport.send({ method: 'GET', path: '/ips', token: '' })).status === 200;
}

export function ProxyDialog() {
  const [kind, setKind] = useState<Proxy['kind'] | 'none'>('none');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [result, setResult] = useState('');
  const { busy, error, submit, done } = useSubmit();
  useEffect(() => { void getProxy().then((p) => { if (p) { setKind(p.kind); setHost(p.host); setPort(String(p.port)); } }); }, []);
  const ready = kind === 'none' || (host.trim() !== '' && Number(port) >= 1 && Number(port) <= 65535);
  const save = () => submit(async () => {
    setResult('');
    await setProxy(kind === 'none' ? null : { kind, host: host.trim(), port: Number(port) });
    // An open vault drops its current connection and makes a new one, which goes the new way.
    window.dispatchEvent(new Event('online'));
    const works = await reachable();
    const { phase } = useSession.getState();
    if (works && phase === 'unreachable') void start();
    if (!works) throw new Error(kind === 'none' ? "Saved, but Flint can't connect right now." : "Saved, but Flint can't connect through this proxy. Check that it is running, and its address and port.");
    setResult(kind === 'none' ? 'Connected without a proxy.' : 'Connected through the proxy.');
    done();
  });
  return (
    <Dialog title="Proxy" className="dialog-small">
      <p>Everything Flint sends goes through this proxy: setting up, syncing and web images. If the proxy stops, Flint goes offline and does not connect without it.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ready) save(); }}>
        <label className="field"><span>Type</span><select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="none">No proxy</option><option value="socks">SOCKS5</option><option value="http">HTTP</option></select></label>
        {kind !== 'none' && (
          <div className="field-pair">
            <label className="field"><span>Address</span><input value={host} placeholder="127.0.0.1" autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => setHost(e.target.value)} /></label>
            <label className="field"><span>Port</span><input value={port} placeholder={kind === 'socks' ? '1080' : '8080'} inputMode="numeric" autoComplete="off" onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} /></label>
          </div>
        )}
        <p className="muted">Pages that open in your browser, such as Cloudflare's, use your browser's own connection.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {result && <p role="status">{result}</p>}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={closeDialog}>Close</button>
          <button className="button is-primary" disabled={!ready || busy}>{busy ? 'Connecting…' : 'Save and test'}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** What is new in each version the person has missed. A single one needs no heading, because the dialog already names it. */
function WhatIsNew({ changes }: { changes: Changes[] }) {
  const list = (c: Changes) => <ul className="notes-list">{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>;
  if (changes.length < 2) return changes[0] ? list(changes[0]) : null;
  return (
    <div className="missed-versions" role="region" aria-label="What is new" tabIndex={0}>
      {changes.map((c) => <section key={c.version}><h3>{c.version}</h3>{list(c)}</section>)}
    </div>
  );
}

/** Puts a newer version of the server and the web version into the person's Cloudflare account, and shows it in this app. Notes stay where they are. */
function UpdateDialog({ offer, onDone }: { offer: Offer; onDone: () => void }) {
  const [saved, setSaved] = useState(getSettings().cloudflareKey);
  const [keep, setKeep] = useState(true);
  const [step, setStep] = useState<{ step: Step; done: number; total: number } | null>(null);
  const [finished, setFinished] = useState(false);
  /** A server with R2 needs a key that may use it. */
  const [r2, setR2] = useState(false);
  useEffect(() => { void api.storage().then((s) => setR2(!!s.bucket), () => {}); }, []);
  const { busy, error, submit, done } = useSubmit();
  /** Done once, even if installing in this app fails and is tried again. */
  const [serverDone, setServerDone] = useState(!offer.server);
  const updateServer = async (key: string, { pack, file }: Opened) => {
    const cloudflare = new Cloudflare(key, pack, { ...appTransport, file });
    const status = await api.status();
    const here = apiBase() || location.origin;
    const mine = status.initialized ? status.vaultId : '';
    try {
      for (const account of await cloudflare.accounts()) {
        const found = await cloudflare.look(account.id, here);
        if (!found.subdomain || found.vault !== mine) continue;
        await cloudflare.build(account.id, found.subdomain, (s, n, total) => setStep({ step: s, done: n, total }), undefined, here);
        if (saved || keep) updateSettings({ cloudflareKey: key });
        setServerDone(true); setStep(null);
        return;
      }
    } catch (err) {
      // The person may have deleted the key, so ask for another one.
      if (saved && err instanceof CloudflareError && [400, 401, 403].includes(err.status)) { updateSettings({ cloudflareKey: '' }); setSaved(''); }
      throw err;
    }
    throw new Error('This key belongs to a different Cloudflare account than this vault.');
  };
  const update = (key: string) => submit(async () => {
    setStep(null);
    const opened = !serverDone || !offer.whole ? await offer.open() : null;
    if (!serverDone) await updateServer(key, opened!);
    if (offer.whole) await offer.replace();
    else if (offer.app) await opened!.install();
    setFinished(true); done(); onDone();
  });
  const what = offer.server ? (offer.app ? 'your server, the web version and this app' : 'your server and the web version') : 'this app';
  const restartNow = () => submit(async () => { commitAll(); await flush().catch(() => {}); await restart(); });
  if (finished) {
    const restarts = !native || offer.app;
    const closes = native === 'android' && offer.whole;
    return (
      <Dialog title={closes ? 'One more step' : 'Update finished'} className="dialog-small">
        <p>{!offer.server ? `Version ${offer.version} is ready.` : closes ? `Version ${offer.version} is on your server and the web version, and ready for this app.` : `Version ${offer.version} is on ${what}.`} Your notes were not touched.</p>
        {closes ? <p className="muted">Android installs the new app now, and Flint closes. Open it again after a few seconds. If Android asks whether Flint may install apps, allow it.</p>
          : restarts && <p className="muted">Flint restarts to show the new version{staysUnlocked() && !offer.whole ? '' : ', and asks for your password'}.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">{restarts ? <button className="button is-primary" disabled={busy} onClick={restartNow}>{closes ? 'Install' : 'Restart Flint'}</button> : <button className="button is-primary" onClick={closeDialog}>Done</button>}</div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Update to ${offer.version}`} className="dialog-small">
      <WhatIsNew changes={offer.changes} />
      <p>This updates {what}. Your notes are not touched.</p>
      {saved || serverDone ? (
        <>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            {!serverDone && <button className="button" disabled={busy} onClick={() => setSaved('')}>Use another key</button>}
            <button className="button is-primary" disabled={busy} onClick={() => update(saved)}>{busy ? 'Updating…' : 'Update now'}</button>
          </div>
        </>
      ) : (
        <KeySteps returning r2={r2} busy={busy} error={error} action="Update now" onKey={update}>
          <label className="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Remember this key, so the next update is one click. It is encrypted in your vault, like your notes.</span></label>
        </KeySteps>
      )}
      {step && <BuildProgress {...step} />}
    </Dialog>
  );
}

const LAST_CHECK = 'flint.updateCheck';
/** Once a day, looks for a newer version and offers it. Says nothing if there is none, or if it could not look. */
export async function offerUpdate(): Promise<void> {
  if (Date.now() - Number(localStorage.getItem(LAST_CHECK) ?? 0) < 24 * 60 * 60 * 1000) return;
  const { offer, problem } = await checkForUpdate();
  if (!problem) localStorage.setItem(LAST_CHECK, String(Date.now()));
  if (offer) toast(`Flint ${offer.version} is ready`, { ms: 60_000, action: { label: 'Update', run: () => openDialog(<UpdateDialog offer={offer} onDone={() => {}} />) } });
}

const APP_VERSION = import.meta.env.VITE_APP_VERSION as string;
function UpdateSection() {
  const [standing, setStanding] = useState<Standing | 'checking' | 'offline'>('checking');
  const [revision, setRevision] = useState(SERVER_REVISION);
  const key = useVault((s) => s.settings.cloudflareKey);
  const check = () => {
    setStanding('checking');
    void api.status().then((s) => setRevision(s.server ?? 1), () => {});
    void checkForUpdate().then(setStanding, () => setStanding('offline'));
  };
  useEffect(check, []);
  const offer = typeof standing === 'object' ? standing.offer : null;
  return (
    <>
      <h3>Updates</h3>
      <p role="status">{standing === 'checking' ? 'Looking for updates…' : standing === 'offline' ? "Your server can't be reached right now."
        : offer ? `Version ${offer.version} is ready. ${offer.server ? `Your server has ${standing.installed || 'an older version'}` : `This app is version ${APP_VERSION}`}.`
        : standing.problem || `Your server and the web version are up to date (${standing.installed}).`}</p>
      {typeof standing === 'object' && standing.appRemark && <p>{standing.appRemark}</p>}
      {revision > SERVER_REVISION && <p>Your server is newer than this {native ? 'app' : 'page'}. {native ? 'Install the latest Flint on this device.' : 'Reload it.'}</p>}
      <button className={`button ${offer ? 'is-primary' : ''}`} disabled={standing === 'checking'} onClick={() => (offer ? openDialog(<UpdateDialog offer={offer} onDone={check} />) : check())}>{offer ? 'Update' : 'Check for updates'}</button>
      {native && <p className="muted">This app is version {APP_VERSION}.</p>}
      {key && <p className="muted">Flint remembers your Cloudflare key for updates, encrypted in your vault. <button className="text-button" onClick={() => updateSettings({ cloudflareKey: '' })}>Forget it</button></p>}
    </>
  );
}

export function ConnectionSection() {
  const host = (apiBase() || location.origin).replace(/^https?:\/\//, '');
  const leave = () => {
    const unsent = unsavedCount();
    openDialog(<ConfirmDialog title="Use a different vault?" action="Lock and change" danger={unsent > 0} onConfirm={changeVault}
      body={`Flint locks and asks for another vault's address. Nothing on your server is deleted, and you can come back with ${host}.${unsent ? ` ${unsent} ${unsent === 1 ? 'change has' : 'changes have'} not been sent yet and will be lost if you open another vault.` : ''}`} />);
  };
  return (
    <>
      <h3>Your vault's address</h3>
      <div className="address"><code>{host}</code><button className="button" onClick={() => void navigator.clipboard.writeText(host).then(() => toast('Copied'))}><Copy size={16} /> Copy</button></div>
      <p className="muted">To open this vault on another device, install Flint there, choose "I already have a vault", and enter this address and your Master Password. It also opens in any browser.</p>
      <UpdateSection />
      {native === 'mac' && <><h3>Proxy</h3><p>Sends everything Flint does through a SOCKS5 or HTTP proxy.</p><button className="button" onClick={() => openDialog(<ProxyDialog />)}>Proxy settings</button></>}
      {native && <><h3>Another vault</h3><button className="button" onClick={leave}>Use a different vault</button></>}
    </>
  );
}
