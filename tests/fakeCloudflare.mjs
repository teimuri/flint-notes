/**
 * Stands in for the parts of Cloudflare's service that the in-app setup uses, and refuses what the real one refuses.
 * The rules follow Cloudflare's documentation and its own command line tool. Databases are real SQLite, in memory.
 */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** Splits SQL into statements, keeping triggers whole. */
export function statements(sql) {
  const out = []; let now = '';
  for (const part of sql.replace(/^\s*--.*$/gm, '').split(/(?<=;)/)) {
    now += part;
    if (!part.trimEnd().endsWith(';') || (/\bBEGIN\b/i.test(now) && !/\bEND\s*;\s*$/i.test(now))) continue;
    out.push(now.trim()); now = '';
  }
  if (now.trim()) out.push(now.trim());
  return out;
}
/** Reads a multipart form the way a server does, as raw bytes. */
export function readForm(type, body) {
  const edge = /boundary=([^;]+)/.exec(type ?? '')?.[1];
  if (!edge) return null;
  const parts = body.toString('latin1').split(`--${edge}`);
  if (parts[0] !== '' || !parts.at(-1).startsWith('--')) return null;
  return parts.slice(1, -1).map((p) => {
    const at = p.indexOf('\r\n\r\n'); const head = p.slice(2, at);
    return { name: /[; ]name="([^"]*)"/.exec(head)?.[1], filename: /filename="([^"]*)"/.exec(head)?.[1], type: /Content-Type: (.+)/i.exec(head)?.[1], body: Buffer.from(p.slice(at + 4, -2), 'latin1') };
  });
}

export const KEY = 'test-key-that-is-long-enough-0123456789';
const no = (status, code, message) => ({ status, body: JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null }) });
const yes = (result, status = 200) => ({ status, body: JSON.stringify({ success: true, errors: [], messages: [], result }) });

export class FakeCloudflare {
  accounts = [{ id: 'a'.repeat(32), name: "Friend's Account" }];
  subdomain = null; taken = new Set(['taken']); databases = []; scripts = new Map(); schedules = null; onAddress = false;
  stored = new Map(); sessions = new Map(); log = []; limit = 10; emailConfirmed = true; permissions = ['d1', 'workers']; n = 0;
  /** Names of the buckets in R2. Nothing while R2 is not switched on. */
  r2 = null;
  /** Called with the finished server, so a test can really run it. */
  onStart = null;
  /** Once the server runs, questions about its data go to its own databases. */
  liveSelect = null;

  /** The server that was sent last. */
  get script() { return [...this.scripts.values()].at(-1) ?? null; }
  set script(s) { this.scripts.clear(); if (s) this.scripts.set('flint-notes', s); }
  get name() { return [...this.scripts.keys()].at(-1); }

  addDatabase(name) { const d = { uuid: `db-${++this.n}`, name, sql: new DatabaseSync(':memory:'), ran: [] }; this.databases.push(d); return d; }
  db(name) { return this.databases.find((d) => d.name === name); }

  /** One request. `path` includes the query, `body` is a Buffer. */
  async handle({ method, path, authorization, type, body = Buffer.alloc(0) }) {
    const url = new URL(path, 'http://x'); const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    this.log.push(`${method} ${url.pathname}`);
    if (url.pathname === '/ips') return yes({ ipv4_cidrs: [] });
    const json = () => JSON.parse(body.toString('utf8'));
    const inAccount = /^\/accounts\/([^/]+)\/(.+)$/.exec(url.pathname);

    if (method === 'POST' && inAccount?.[2] === 'workers/assets/upload') return this.receive(token, url, type, body);
    if (token !== KEY) { // These three replies were copied from the real service.
      if (url.pathname !== '/accounts') return no(401, 10000, 'Authentication error');
      return /^[\w-]{40,}$/.test(token ?? '') ? no(403, 9109, 'Invalid access token') : no(400, 6003, 'Invalid request headers');
    }
    if (method === 'GET' && url.pathname === '/accounts') return yes(this.accounts.map((a) => ({ ...a, type: 'standard', settings: {} })));
    if (!inAccount || !this.accounts.some((a) => a.id === inAccount[1])) return no(403, 9109, 'Unauthorized to access requested resource');
    const at = inAccount[2];

    if (at === 'r2/buckets' && method === 'POST') {
      const { name } = json();
      if (!this.r2) return no(403, 10042, 'Please enable R2 through the Cloudflare Dashboard.');
      if (this.r2.includes(name)) return no(409, 10004, 'The bucket you tried to create already exists, and you own it.');
      this.r2.push(name); return yes({ name });
    }
    if (at.startsWith('d1/')) {
      if (!this.permissions.includes('d1')) return no(403, 10000, 'Authentication error');
      if (at === 'd1/database' && method === 'GET') {
        const size = Number(url.searchParams.get('per_page') ?? 10); const page = Number(url.searchParams.get('page') ?? 1);
        return yes(this.databases.slice((page - 1) * size, page * size).map(({ uuid, name }) => ({ uuid, name, version: 'production' })));
      }
      if (at === 'd1/database' && method === 'POST') {
        const { name } = json();
        if (this.db(name)) return no(400, 7502, `Database with name '${name}' already exists`);
        if (this.databases.length >= this.limit) return no(400, 7406, 'You have reached the maximum number of databases');
        const { uuid } = this.addDatabase(name);
        return yes({ uuid, name });
      }
      const query = /^d1\/database\/([^/]+)\/query$/.exec(at); const d = query && this.databases.find((x) => x.uuid === query[1]);
      if (method !== 'POST' || !d) return no(404, 7404, 'The database could not be found');
      const { sql } = json(); const results = [];
      if (this.liveSelect && /^SELECT/i.test(sql)) return yes([{ results: await this.liveSelect(d, sql), success: true, meta: {} }]);
      d.sql.exec('BEGIN');
      try {
        for (const s of statements(sql)) results.push({ results: d.sql.prepare(s).all(), success: true, meta: {} });
        d.sql.exec('COMMIT'); d.ran.push(...statements(sql).filter((s) => !/^SELECT/i.test(s)));
        return yes(results);
      } catch (e) { d.sql.exec('ROLLBACK'); return no(400, 7500, e.message); }
    }

    if (!this.permissions.includes('workers')) return no(403, 10000, 'Authentication error');
    if (at === 'workers/subdomain' && method === 'GET') return this.subdomain ? yes({ subdomain: this.subdomain }) : no(404, 10007, 'This account does not have a subdomain');
    if (at === 'workers/subdomain' && method === 'PUT') {
      if (!this.emailConfirmed) return no(403, 10034, 'You need to verify your email address to use Workers.');
      const { subdomain } = json();
      if (this.taken.has(subdomain)) return no(409, 10031, 'Subdomain is unavailable');
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) return no(400, 10033, 'Invalid subdomain');
      this.subdomain = subdomain; return yes({ subdomain });
    }
    if (at === 'workers/scripts' && method === 'GET') return yes([...this.scripts].map(([id, x]) => ({ id, migration_tag: x.tag, created_on: '2026-01-01T00:00:00Z' })));
    const service = /^workers\/services\/([a-z0-9_-]+)$/.exec(at)?.[1];
    if (service && method === 'GET') { const x = this.scripts.get(service); return x ? yes({ id: service, default_environment: { script: { id: service, ...(x.tag ? { migration_tag: x.tag } : {}) } } }) : no(404, 10090, 'workers.api.error.service_not_found'); }
    const [, name, what = ''] = /^workers\/scripts\/([a-z0-9_][a-z0-9_-]*)(?:\/(.+))?$/.exec(at) ?? [];
    if (name && what === 'assets-upload-session' && method === 'POST') return this.openSession(json().manifest);
    if (name && !what && method === 'PUT') return this.accept(name, type, body);
    if (name && !this.scripts.has(name)) return no(404, 10007, 'This Worker does not exist on your account');
    if (name && !what && method === 'DELETE') { this.scripts.delete(name); return yes(null); }
    if (name && what === 'bindings' && method === 'GET') return yes(this.scripts.get(name).metadata.bindings.map(({ text: _secret, ...b }) => b));
    if (name && what === 'subdomain' && method === 'POST') {
      if (!this.subdomain) return no(404, 10007, 'This account does not have a subdomain');
      this.onAddress = json().enabled; await this.onStart?.(this);
      return yes({ enabled: true, previews_enabled: false });
    }
    if (name && what === 'schedules' && method === 'PUT') { this.schedules = json(); return Array.isArray(this.schedules) ? yes({ schedules: this.schedules }) : no(400, 10026, 'Could not parse request body'); }
    return no(404, 7003, `No route for ${method} ${url.pathname}`);
  }

  openSession(manifest) {
    for (const [path, f] of Object.entries(manifest)) if (!path.startsWith('/') || !/^[0-9a-f]{32}$/.test(f.hash) || !(f.size >= 0)) return no(400, 10304, `Invalid manifest entry ${path}`);
    const missing = [...new Set(Object.values(manifest).map((f) => f.hash))].filter((h) => !this.stored.has(h));
    const id = `session-${++this.n}`; const buckets = [];
    for (let i = 0; i < missing.length; i += 90) buckets.push(missing.slice(i, i + 90));
    this.sessions.set(id, { manifest, waiting: new Set(missing) });
    return yes({ jwt: missing.length ? id : `receipt-${id}`, buckets });
  }
  receive(token, url, type, body) {
    const session = this.sessions.get(token);
    if (!session) return no(401, 10000, 'Authentication error: the upload token is not valid');
    if (url.searchParams.get('base64') !== 'true') return no(400, 10300, 'Expected base64=true');
    const form = readForm(type, body);
    if (!form?.length) return no(400, 10301, 'Could not read the form');
    for (const part of form) {
      const [path, file] = Object.entries(session.manifest).find(([, f]) => f.hash === part.name) ?? [];
      if (!file) return no(400, 10302, `Unexpected file ${part.name}`);
      const text = part.body.toString('latin1'); const bytes = Buffer.from(text, 'base64');
      const hash = createHash('sha256').update(text).update(path.split('.').at(-1)).digest('hex').slice(0, 32);
      if (bytes.length !== file.size || hash !== part.name) return no(400, 10303, `The content of ${path} does not match`);
      this.stored.set(part.name, { bytes, type: part.type }); session.waiting.delete(part.name);
    }
    return session.waiting.size ? yes({}, 202) : yes({ jwt: `receipt-${token}` }, 201);
  }
  /** Takes in the server program, checking what refers to what. */
  accept(name, type, body) {
    const old = this.scripts.get(name);
    const form = readForm(type, body); const meta = form?.find((p) => p.name === 'metadata');
    if (!meta) return no(400, 10021, 'Missing metadata');
    const m = JSON.parse(meta.body.toString('utf8')); const main = form.find((p) => p.name === m.main_module);
    if (!main || main.type !== 'application/javascript+module' || !main.filename) return no(400, 10021, 'No such module');
    const session = this.sessions.get(m.assets?.jwt?.replace(/^receipt-/, ''));
    if (!session || session.waiting.size || !m.assets.jwt.startsWith('receipt-')) return no(400, 10305, 'The asset upload is not complete');
    const tag = old?.tag; const steps = m.migrations?.steps ?? [];
    if (m.migrations && (m.migrations.old_tag ?? undefined) !== tag) return no(412, 10079, `Migration tag mismatch: expected ${tag}`);
    const classes = new Set([...(old?.classes ?? []), ...steps.flatMap((s) => s.new_sqlite_classes ?? [])]);
    if (steps.some((s) => s.new_sqlite_classes?.some((c) => old?.classes.has(c)))) return no(400, 10074, 'Class already exists');
    for (const b of m.bindings) {
      if (b.type === 'd1' && !this.databases.some((d) => d.uuid === b.id)) return no(400, 10181, `D1 binding '${b.name}' references a database which was not found`);
      if (b.type === 'durable_object_namespace' && !classes.has(b.class_name)) return no(400, 10061, `Class ${b.class_name} does not exist`);
      if (!['d1', 'durable_object_namespace', 'assets', 'plain_text', 'secret_text', 'r2_bucket'].includes(b.type)) return no(400, 10021, `Unknown binding type ${b.type}`);
    }
    // Bindings of these types are carried over from the version before.
    m.bindings.push(...(old?.metadata?.bindings ?? []).filter((b) => b.type === 'r2_bucket' && m.keep_bindings?.includes(b.type) && !m.bindings.some((n) => n.name === b.name)));
    const secrets = { ...(m.keep_bindings?.includes('secret_text') ? old?.secrets : {}), ...Object.fromEntries(m.bindings.filter((b) => b.type === 'secret_text').map((b) => [b.name, b.text])) };
    this.scripts.set(name, { metadata: m, code: main.body.toString('utf8'), tag: m.migrations?.new_tag ?? tag, classes, secrets, files: session.manifest, uploads: (old?.uploads ?? 0) + 1 });
    return yes({ id: name, startup_time_ms: 5 });
  }
}
