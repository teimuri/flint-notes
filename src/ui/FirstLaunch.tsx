/** First launch of the Mac and Android apps: make a server in your own Cloudflare account, or connect to the one you have. */
import { useEffect, useState } from 'react';
import { type Account, AddressTaken, Cloudflare, type Found, type Step, readAddress, suggestSubdomain, validSubdomain, vaultHost } from '../lib/cloudflare';
import { cache } from '../lib/idb';
import { useServer } from '../lib/native';
import { moveIn } from '../vault/session';
import { Card, useSubmit } from './gateParts';
import { BuildProgress, KeySteps, R2Switch } from './setupSteps';

const NAME = 'flint-notes';

export function VaultAddress({ returning, onBack, backLabel }: { returning?: boolean; onBack: () => void; backLabel: string }) {
  const [text, setText] = useState('');
  const [unsent, setUnsent] = useState(0);
  const { busy, error, submit } = useSubmit();
  const url = readAddress(text, NAME);
  useEffect(() => { void cache.allDrafts().then((d) => setUnsent(d.length), () => {}); }, []);
  return (
    <Card title={returning ? 'Welcome back' : 'Open your vault'}>
      <p>{returning ? 'Which vault should Flint open? Enter its address once, and Flint remembers it.' : "Enter your vault's address. On a device that already uses it, it's in Settings > Connection."}</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (url) submit(() => useServer(url)); }}>
        <label className="field"><span>Vault address</span><input type="text" inputMode="url" value={text} autoFocus autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={`${NAME}.name.workers.dev`} onChange={(e) => setText(e.target.value)} />
          <small>{url ? `Opens ${url.replace('https://', '')}` : 'You can type just the name in the middle.'}</small></label>
        {unsent > 0 && <p className="gate-message">This device still has {unsent} {unsent === 1 ? 'change' : 'changes'} that never reached the server. Opening a different vault than last time deletes them.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button is-primary is-wide" disabled={!url || busy}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
      <button className="text-button" disabled={busy} onClick={onBack}>{backLabel}</button>
    </Card>
  );
}

type Screen = 'start' | 'address' | 'key' | 'account' | 'full' | 'found' | 'name' | 'build';

export function Welcome({ returning }: { returning: boolean }) {
  const [screen, setScreen] = useState<Screen>(returning ? 'address' : 'start');
  const [cloudflare, setCloudflare] = useState<Cloudflare | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [name, setName] = useState(suggestSubdomain);
  const [r2, setR2] = useState(false);
  const [progress, setProgress] = useState<{ step: Step; done: number; total: number }>({ step: 'address', done: 0, total: 1 });
  const { busy, error, submit, done, clear } = useSubmit();

  const build = (cf: Cloudflare, a: Account, wanted: string) => {
    setScreen('build');
    submit(async () => {
      try { await moveIn(await cf.build(a.id, wanted, (step, n, total) => setProgress({ step, done: n, total }), r2)); }
      catch (err) { if (err instanceof AddressTaken) setScreen('name'); throw err; }
    });
  };
  const next = (cf: Cloudflare, a: Account, f: Found) => {
    if (!f.subdomain) setScreen('name');
    else build(cf, a, f.subdomain);
  };
  const choose = async (cf: Cloudflare, a: Account) => {
    const f = await cf.look(a.id);
    setAccount(a); setFound(f); done();
    if (f.vault && f.subdomain) setScreen('found');
    else if (f.others > 0) setScreen('full');
    else next(cf, a, f);
  };
  const useKey = (key: string) => submit(async () => {
    const cf = new Cloudflare(key, await Cloudflare.pack());
    const list = await cf.accounts();
    setCloudflare(cf); setAccounts(list);
    if (list.length === 1) await choose(cf, list[0]!);
    else { done(); setScreen('account'); }
  });

  switch (screen) {
    case 'start': return (
      <Card title="Welcome to Flint">
        <p>Your notes are kept in your own free Cloudflare account and encrypted before they leave this device. Nobody else can read them, including whoever gave you this app.</p>
        <button className="button is-primary is-wide" onClick={() => setScreen('key')}>Create my vault</button>
        <button className="button is-wide" onClick={() => setScreen('address')}>I already have a vault</button>
      </Card>
    );
    case 'address': return <VaultAddress returning={returning} onBack={() => setScreen(returning ? 'key' : 'start')} backLabel={returning ? 'Create a new vault instead' : 'Back'} />;
    case 'key': return (
      <Card title="Connect Cloudflare">
        <KeySteps busy={busy} error={error} action="Continue" onKey={useKey} r2={r2} before={<R2Switch on={r2} onChange={setR2} />} />
        <button className="text-button" disabled={busy} onClick={() => setScreen(returning ? 'address' : 'start')}>Back</button>
      </Card>
    );
    case 'account': return (
      <Card title="Which account?">
        <p>Your key opens more than one Cloudflare account. Choose where your vault should live.</p>
        {accounts.map((a) => <button key={a.id} className="button is-wide" disabled={busy} onClick={() => submit(() => choose(cloudflare!, a))}>{a.name}</button>)}
        {error && <p className="form-error" role="alert">{error}</p>}
      </Card>
    );
    case 'full': return (
      <Card title="This account is already in use">
        <p>It has {found!.others} {found!.others === 1 ? 'database' : 'databases'} for something else. The free plan allows 10, and Flint uses all 10. Use another free Cloudflare account for Flint.</p>
        <button className="button is-primary is-wide" onClick={() => setScreen('key')}>Use another account</button>
        <button className="text-button" onClick={() => next(cloudflare!, account!, found!)}>I have a paid plan, continue</button>
      </Card>
    );
    case 'found': {
      const host = found!.host ?? vaultHost(NAME, found!.subdomain!);
      return (
        <Card title="You already have a vault">
          <p>This Cloudflare account has a Flint vault at <b>{host}</b>. Open it with the Master Password you chose there.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button is-primary is-wide" disabled={busy} onClick={() => submit(() => useServer(`https://${host}`))}>Open it</button>
          <button className="text-button" onClick={() => setScreen('key')}>Use another account</button>
        </Card>
      );
    }
    case 'name': return (
      <Card title="Choose an address">
        <p>You'll type it once on each of your devices. Anyone could see this name, but not your notes.</p>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (validSubdomain(name)) build(cloudflare!, account!, name); }}>
          <label className="field"><span>Name</span>
            <span className="field-with-suffix"><input value={name} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={63} onChange={(e) => { clear(); setName(e.target.value.toLowerCase().replace(/[\s_]/g, '-').replace(/[^a-z0-9-]/g, '')); }} /><span>.workers.dev</span></span>
            <small>Your vault will be at {vaultHost(NAME, name || 'name')}</small></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button is-primary is-wide" disabled={!validSubdomain(name)}>Create my server</button>
        </form>
      </Card>
    );
    case 'build': return (
      <Card title={error ? 'Not finished yet' : 'Creating your server'}>
        {!error && <p>This takes about a minute. Keep Flint open.</p>}
        <BuildProgress {...progress} />
        {error && <><p className="form-error" role="alert">{error}</p>
          <button className="button is-primary is-wide" onClick={() => build(cloudflare!, account!, found?.subdomain ?? name)}>Continue where it stopped</button>
          <button className="text-button" onClick={() => setScreen('key')}>Change the key or the storage</button></>}
      </Card>
    );
  }
}
