import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AddressTaken, Cloudflare, type Package, type Transport, keyPage, readAddress, sameOwner, suggestSubdomain, validSubdomain } from '../../src/lib/cloudflare';
import { describeServer } from '../../scripts/apps.mjs';
import { FakeCloudflare, KEY } from '../fakeCloudflare.mjs';

const TEXT: Record<string, string> = { '/index.html': '<!doctype html><head></head>', '/assets/app.js': 'console.log("žluťoučký")', '/icons/icon.svg': '<svg/>', '/server/index.js': 'export default {} // ünïcode' };
const bytes = (path: string) => new TextEncoder().encode(TEXT[path]);
const files = Object.fromEntries(Object.keys(TEXT).filter((p) => !p.startsWith('/server')).map((path) => {
  const data = Buffer.from(bytes(path));
  return [path, { hash: createHash('sha256').update(data.toString('base64')).update(path.split('.').at(-1)!).digest('hex').slice(0, 32), size: data.length, type: 'text/plain' }];
}));
const pack = describeServer(files, '/*\n  X-Test: 1\n') as Package;

/** `fault` decides what happens to each request: nothing, never arriving, or arriving with the answer lost. */
function open(fake: FakeCloudflare, fault: (n: number) => 'lost' | 'unanswered' | null = () => null, key = KEY) {
  let n = 0;
  const via: Transport = {
    send: async (r) => {
      const what = fault(++n);
      if (what === 'lost') return { status: 0, body: '' };
      const reply = await fake.handle({ method: r.method, path: r.path, authorization: `Bearer ${r.token}`, type: r.type, body: Buffer.from(r.body ?? '', 'utf8') });
      return what === 'unanswered' ? { status: 0, body: '' } : reply;
    },
    file: async (path) => bytes(path),
    wait: async () => {},
  };
  return { cloudflare: new Cloudflare(key, pack, via), count: () => n };
}
const ACCOUNT = 'a'.repeat(32);
const tables = (fake: FakeCloudflare, name: string) => fake.db(name)!.sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
const complete = (fake: FakeCloudflare) => {
  expect(fake.databases.map((d) => d.name).sort()).toEqual(['flint-files-1', 'flint-files-2', 'flint-files-3', 'flint-files-4', 'flint-files-5', 'flint-files-6', 'flint-files-7', 'flint-files-8', 'flint-files-9', 'flint-main']);
  expect(tables(fake, 'flint-main')).toEqual(['blobs', 'bucket', 'd1_migrations', 'items', 'login_guard', 'sessions', 'shards', 'vault']);
  for (let i = 1; i <= 9; i++) expect(tables(fake, `flint-files-${i}`)).toEqual(['chunks', 'd1_migrations']);
  expect(fake.onAddress).toBe(true);
  expect(fake.schedules).toEqual([{ cron: '17 3 * * *' }]);
  expect(fake.script!.tag).toBe('v1');
};
const addVault = (fake: FakeCloudflare) => fake.db('flint-main')!.sql.exec("INSERT INTO vault VALUES (1,'v','{}','a','w','r','rw',1,1)");

describe('building a server in a Cloudflare account', () => {
  it('creates everything in an empty account', async () => {
    const fake = new FakeCloudflare(); const { cloudflare } = open(fake);
    expect(await cloudflare.accounts()).toEqual([{ id: ACCOUNT, name: "Friend's Account" }]);
    expect(await cloudflare.look(ACCOUNT)).toEqual({ subdomain: null, host: null, vault: null, others: 0 });
    const steps: string[] = [];
    const made = await cloudflare.build(ACCOUNT, 'sara', (s, n, t) => steps.push(`${s} ${n}/${t}`));
    expect(made.url).toMatch(/^https:\/\/flint-notes-[a-hj-km-np-z2-9]{10}\.sara\.workers\.dev$/);
    expect(made.freshAddress).toBe(true);
    complete(fake);
    expect(made.code).toMatch(/^[0-9a-f]{48}$/);
    expect(fake.script!.secrets).toEqual({ SETUP_TOKEN: made.code });
    expect(fake.script!.code).toBe(TEXT['/server/index.js']);
    expect(fake.script!.metadata.bindings.filter((b: { type: string }) => b.type === 'd1')).toHaveLength(10);
    expect(fake.script!.metadata.assets.config).toMatchObject({ not_found_handling: 'single-page-application', run_worker_first: ['/api/*'], _headers: '/*\n  X-Test: 1\n' });
    expect(fake.stored.get(files['/assets/app.js']!.hash)!.bytes.toString('utf8')).toBe(TEXT['/assets/app.js']);
    expect(steps[0]).toBe('address 0/1');
    expect(steps).toContain('databases 10/10');
    expect(steps.at(-1)).toBe('start 1/1');
  });

  it('R2 is used only if it is chosen, and can be turned off later without losing its files', async () => {
    const fake = new FakeCloudflare();
    const buckets = () => fake.script!.metadata.bindings.filter((b: { type: string }) => b.type === 'r2_bucket');
    const enabled = () => fake.db('flint-main')!.sql.prepare('SELECT enabled FROM bucket').get()!.enabled;
    await expect(open(fake).cloudflare.build(ACCOUNT, 'sara', () => {}, true)).rejects.toThrow(/R2 isn't switched on/);
    expect(fake.databases).toHaveLength(0);
    expect(fake.subdomain).toBeNull();
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {}, false);
    expect(buckets()).toEqual([]);
    fake.r2 = [];
    for (let i = 0; i < 2; i++) {
      await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {}, true);
      expect(fake.r2).toEqual(['flint-files']);
      expect(buckets()).toEqual([{ type: 'r2_bucket', name: 'FILES', bucket_name: 'flint-files' }]);
      expect(enabled()).toBe(1);
    }
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {}, false);
    expect(buckets()).toHaveLength(1);
    expect(enabled()).toBe(0);
    addVault(fake);
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
    expect(buckets()).toHaveLength(1);
    expect(enabled()).toBe(0);
  });

  it('an update leaves R2 connected', async () => {
    const fake = new FakeCloudflare();
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
    expect(fake.script!.metadata.keep_bindings).toBeUndefined();
    addVault(fake);
    const r2 = { type: 'r2_bucket', name: 'FILES', bucket_name: 'flint-files' };
    fake.script!.metadata.bindings.push(r2);
    await open(fake).cloudflare.build(ACCOUNT, 'ignored', () => {});
    expect(fake.script!.uploads).toBe(2);
    expect(fake.script!.metadata.bindings.filter((b: { type: string }) => b.type === 'r2_bucket')).toEqual([r2]);
  });

  it('an update connects R2 again if files are in it, after an older Flint disconnected it', async () => {
    const fake = new FakeCloudflare(); fake.r2 = [];
    const buckets = () => fake.script!.metadata.bindings.filter((b: { type: string }) => b.type === 'r2_bucket').length;
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {}, true);
    addVault(fake);
    const disconnect = () => { fake.script!.metadata.bindings = fake.script!.metadata.bindings.filter((b: { type: string }) => b.type !== 'r2_bucket'); };
    disconnect();
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
    expect(buckets()).toBe(0);
    fake.db('flint-main')!.sql.exec('UPDATE bucket SET files = 1');
    await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
    expect(buckets()).toBe(1);
  });

  it('updates a server in use without touching the vault, its code or its storage', async () => {
    const fake = new FakeCloudflare();
    const first = await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
    addVault(fake);
    expect(await open(fake).cloudflare.look(ACCOUNT)).toEqual({ subdomain: 'sara', host: first.url.slice(8), vault: 'v', others: 0 });
    const again = await open(fake).cloudflare.build(ACCOUNT, 'ignored', () => {});
    expect(again).toEqual({ url: first.url, code: null, freshAddress: false });
    complete(fake);
    expect(fake.script!.uploads).toBe(2);
    expect(fake.script!.secrets).toEqual({ SETUP_TOKEN: first.code });
    expect(fake.script!.metadata.migrations).toBeUndefined();
    expect(fake.db('flint-main')!.sql.prepare('SELECT vault_id FROM vault').all()).toEqual([{ vault_id: 'v' }]);
  });

  it('continues after being cut off at any point', async () => {
    const whole = open(new FakeCloudflare()); await whole.cloudflare.build(ACCOUNT, 'sara', () => {});
    expect(whole.count()).toBeGreaterThan(40);
    for (let cut = 1; cut <= whole.count(); cut++) {
      const fake = new FakeCloudflare();
      await expect(open(fake, (n) => (n >= cut ? 'lost' : null)).cloudflare.build(ACCOUNT, 'sara', () => {})).rejects.toThrow("Can't reach Cloudflare");
      const made = await open(fake).cloudflare.build(ACCOUNT, 'sara', () => {});
      complete(fake);
      expect(fake.script!.secrets).toEqual({ SETUP_TOKEN: made.code });
    }
  });

  it('is not confused when a request arrives but its answer is lost', async () => {
    const whole = open(new FakeCloudflare()); await whole.cloudflare.build(ACCOUNT, 'sara', () => {});
    for (let at = 1; at <= whole.count(); at++) {
      const fake = new FakeCloudflare();
      const made = await open(fake, (n) => (n === at ? 'unanswered' : null)).cloudflare.build(ACCOUNT, 'sara', () => {});
      complete(fake);
      expect(fake.script!.secrets).toEqual({ SETUP_TOKEN: made.code });
    }
  });

  /** A server from before names had a code, in use and with R2. */
  const older = async () => {
    const fake = new FakeCloudflare(); fake.r2 = [];
    const { codes: _codes, ...before } = pack;
    const via: Transport = { send: (r) => fake.handle({ method: r.method, path: r.path, authorization: `Bearer ${r.token}`, type: r.type, body: Buffer.from(r.body ?? '', 'utf8') }), file: async (p) => bytes(p), wait: async () => {} };
    const made = await new Cloudflare(KEY, before, via).build(ACCOUNT, 'sara', () => {}, true);
    addVault(fake);
    return { fake, old: made.url };
  };
  const names = (fake: FakeCloudflare) => [...fake.scripts.keys()];

  it('an update stays at the address in use, whatever it is called', async () => {
    const { fake, old } = await older();
    expect(old).toBe('https://flint-notes.sara.workers.dev');
    expect((await open(fake).cloudflare.build(ACCOUNT, '', () => {}, undefined, old)).url).toBe(old);
    const name = open(fake).cloudflare.nextName();
    const url = await open(fake).cloudflare.move(ACCOUNT, name, () => {});
    // While there are two, the address says which one is meant.
    for (const at of [old, url]) {
      expect(await open(fake).cloudflare.look(ACCOUNT, at)).toMatchObject({ host: at.slice(8), vault: 'v' });
      expect((await open(fake).cloudflare.build(ACCOUNT, '', () => {}, undefined, at)).url).toBe(at);
    }
    await open(fake).cloudflare.retire(ACCOUNT, name);
    expect((await open(fake).cloudflare.build(ACCOUNT, '', () => {})).url).toBe(url);
    expect(names(fake)).toEqual([name]);
  });

  it('moves to a new address with the same data and R2, and the old one goes last', async () => {
    const { fake, old } = await older();
    const ids = fake.databases.map((d) => d.uuid);
    const name = open(fake).cloudflare.nextName();
    const url = await open(fake).cloudflare.move(ACCOUNT, name, () => {});
    expect(url).toBe(`https://${name}.sara.workers.dev`);
    expect(names(fake)).toEqual([old.slice(8).split('.')[0], name]);
    const [was, is] = [...fake.scripts.values()].map((x) => (x as { metadata: { bindings: { type: string }[] } }).metadata.bindings.filter((b) => ['d1', 'r2_bucket'].includes(b.type)));
    expect(is).toEqual(was);
    expect(fake.databases.map((d) => d.uuid)).toEqual(ids);
    // Something of the person's own with a similar name, and a Flint server with other databases, are left alone.
    fake.scripts.set('flint-notes-blog', { metadata: { bindings: [] } });
    await open(fake).cloudflare.retire(ACCOUNT, name);
    expect(names(fake)).toEqual([name, 'flint-notes-blog']);
    expect(fake.db('flint-main')!.sql.prepare('SELECT vault_id FROM vault').all()).toEqual([{ vault_id: 'v' }]);
    // And once more, from a name with a code to the next.
    const next = open(fake).cloudflare.nextName();
    await open(fake).cloudflare.move(ACCOUNT, next, () => {}); await open(fake).cloudflare.retire(ACCOUNT, next);
    expect(names(fake)).toEqual(['flint-notes-blog', next]);
  });

  it('never removes anything unless the new server is there', async () => {
    const { fake } = await older();
    await expect(open(fake).cloudflare.retire(ACCOUNT, open(fake).cloudflare.nextName())).rejects.toThrow('old address was kept');
    expect(names(fake)).toEqual(['flint-notes']);
  });

  it('a move that is cut off anywhere leaves the old address working, and can be finished', async () => {
    const count = async () => { const { fake } = await older(); const c = open(fake); const n = c.cloudflare.nextName(); await c.cloudflare.move(ACCOUNT, n, () => {}); await c.cloudflare.retire(ACCOUNT, n); return c.count(); };
    const total = await count();
    for (const how of ['lost', 'unanswered'] as const) for (let cut = 1; cut <= total; cut++) {
      const { fake } = await older();
      const broken = open(fake, (n) => (how === 'lost' ? (n >= cut ? how : null) : n === cut ? how : null)).cloudflare;
      const name = broken.nextName();
      const go = async (c: Cloudflare) => { await c.move(ACCOUNT, name, () => {}); await c.retire(ACCOUNT, name); };
      await go(broken).catch(() => {});
      expect(names(fake).length).toBeGreaterThan(0);
      if (!names(fake).includes(name)) expect(names(fake)).toEqual(['flint-notes']);
      await go(open(fake).cloudflare);
      expect(names(fake)).toEqual([name]);
    }
  });

  it('knows which addresses belong to the same account', () => {
    expect(sameOwner('https://flint-notes.sara.workers.dev', 'https://flint-notes-abcdefghjk.sara.workers.dev')).toBe(true);
    for (const other of ['https://flint-notes.mallory.workers.dev', 'http://flint-notes.sara.workers.dev', 'https://sara.workers.dev', 'https://x.sara.workers.dev.evil.com', 'https://a.b.sara.workers.dev', 'https://sara.workers.dev@evil.com', 'nonsense']) expect(sameOwner('https://flint-notes.sara.workers.dev', other)).toBe(false);
    expect(sameOwner('https://notes.example.com', 'https://notes.example.com')).toBe(false);
  });

  it('says in plain words what is wrong', async () => {
    const build = (set: (f: FakeCloudflare) => void, key?: string) => { const f = new FakeCloudflare(); set(f); return open(f, undefined, key).cloudflare; };
    for (const key of ['cut-off-key-0123456789', 'a-key-that-was-deleted-0123456789-0123456789-0123456789']) await expect(build(() => {}, key).accounts()).rejects.toThrow("doesn't recognise this key");
    await expect(build((f) => { f.accounts = []; }).accounts()).rejects.toThrow('missing a permission');
    await expect(build((f) => { f.permissions = ['workers']; }).look(ACCOUNT)).rejects.toThrow('missing a permission');
    await expect(build((f) => { f.permissions = ['d1']; }).look(ACCOUNT)).rejects.toThrow('missing a permission');
    await expect(build((f) => { f.emailConfirmed = false; }).build(ACCOUNT, 'sara', () => {})).rejects.toThrow('confirm your email');
    await expect(build(() => {}).build(ACCOUNT, 'taken', () => {})).rejects.toBeInstanceOf(AddressTaken);
    await expect(build((f) => { f.addDatabase('shop'); }).build(ACCOUNT, 'sara', () => {})).rejects.toThrow('no room for more databases');
  });

  it('notices other databases, and a program of the same name that is not Flint', async () => {
    const busy = new FakeCloudflare(); busy.addDatabase('shop'); busy.addDatabase('blog');
    expect(await open(busy).cloudflare.look(ACCOUNT)).toEqual({ subdomain: null, host: null, vault: null, others: 2 });
    const other = new FakeCloudflare(); (other as unknown as { script: object }).script = { tag: undefined, classes: new Set() };
    await expect(open(other).cloudflare.look(ACCOUNT)).rejects.toThrow('did not make');
  });
});

describe('what people type and paste', () => {
  it('reads addresses in any form', () => {
    const full = 'https://flint-notes.sara.workers.dev';
    for (const t of ['sara', ' Sara ', 'flint-notes.sara.workers.dev', full, `${full}/`, `${full}/#setup=abc`, 'HTTPS://Flint-Notes.sara.workers.dev/']) expect(readAddress(t)).toBe(full);
    expect(readAddress('notes.example.com')).toBe('https://notes.example.com');
    for (const t of ['', '   ', 'http://notes.example.com', 'javascript:alert(1)', 'two words', '-sara']) expect(readAddress(t)).toBeNull();
  });
  it('reads keys, and rejects other text', () => {
    expect(Cloudflare.cleanKey(`  ${KEY}\n`)).toBe(KEY);
    expect(Cloudflare.cleanKey(`Bearer ${KEY}`)).toBe(KEY);
    for (const t of ['', 'short', 'curl -X GET "https://api.cloudflare.com" -H "x"']) expect(Cloudflare.cleanKey(t)).toBeNull();
  });
  it('suggests valid names', () => { for (let i = 0; i < 50; i++) expect(validSubdomain(suggestSubdomain())).toBe(true); });
  it('asks Cloudflare for exactly three permissions, and for R2 only if it is used', () => {
    expect(JSON.parse(new URL(keyPage(true)).searchParams.get('permissionGroupKeys')!).at(-1)).toEqual({ key: 'workers_r2', type: 'edit' });
    const q = new URL(keyPage(false)).searchParams;
    expect(JSON.parse(q.get('permissionGroupKeys')!)).toEqual([{ key: 'workers_scripts', type: 'edit' }, { key: 'd1', type: 'edit' }, { key: 'account_settings', type: 'read' }]);
    expect(q.get('accountId')).toBe('*');
  });
});
