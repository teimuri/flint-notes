/** Local stand-ins for the outside world, so Flint can be tested without touching a real Cloudflare account or the internet. */
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { describeApp, fileHash, packRelease, version } from '../scripts/apps.mjs';
import { FakeCloudflare } from './fakeCloudflare.mjs';

export { KEY } from './fakeCloudflare.mjs';
export const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const freePort = async () => { const s = net.createServer(); const port = await listen(s); await new Promise((r) => s.close(r)); return port; };

/** Signs releases in tests. Builds made for tests accept this key and not the real one. */
export function testKey() {
  const file = 'tests/e2e/out/release-test-key.json';
  if (!existsSync(file)) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ publicKey: pair.publicKey.toString('base64'), privateKey: pair.privateKey }));
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The place where releases are published. `dir` comes from buildInterface; the server and the interface in each release report that release's version. */
export async function startReleases(dir) {
  const files = new Map(); const past = []; const asked = []; const state = { redirect: false };
  const server = createServer((req, res) => {
    const path = req.url.replace('/teimuri/flint-notes/', ''); asked.push(path);
    const file = files.get(path);
    if (state.redirect && path !== 'elsewhere') res.writeHead(302, { location: '/teimuri/flint-notes/elsewhere' }).end();
    else if (file) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file); else res.writeHead(404).end('404: Not Found');
  });
  const port = await listen(server);
  return {
    port, asked, files, state, origin: `http://127.0.0.1:${port}`, base: `http://127.0.0.1:${port}/teimuri/flint-notes`,
    /** `shell` is what the release needs from an app. A `broken` one shows nothing. `app` makes the file of a new Mac or Android app from a folder with the interface. */
    publish(v, notes = ['Something new'], { shell, broken = false, kind, app } = {}) {
      const work = mkdtempSync(join(tmpdir(), 'flint-release-'));
      try {
        cpSync(dir, work, { recursive: true });
        for (const name of ['server/index.js', 'server/setup.json']) {
          const text = readFileSync(join(work, name), 'utf8');
          if (!text.includes(`"${version}"`)) throw new Error(`${name} does not say its version`);
          writeFileSync(join(work, name), text.replaceAll(`"${version}"`, `"${v}"`));
        }
        const setup = JSON.parse(readFileSync(join(work, 'server/setup.json'), 'utf8')); let named = 0;
        const own = new RegExp(`(?<![\\d.])${version.replaceAll('.', '\\.')}(?!\\.?\\d)`, 'g');
        const main = /<script type="module"[^>]* src="\/([^"]+)"/.exec(readFileSync(join(work, 'index.html'), 'utf8'))[1];
        for (const name of readdirSync(join(work, 'assets')).filter((f) => f.endsWith('.js')).map((f) => `assets/${f}`)) {
          const text = readFileSync(join(work, name), 'utf8');
          const changed = broken && name === main ? 'throw new Error("broken on purpose");' : text.replace(own, v);
          if (text.search(own) >= 0) named++;
          if (changed === text) continue;
          writeFileSync(join(work, name), changed);
          Object.assign(setup.files[`/${name}`], { hash: fileHash(join(work, name)), size: statSync(join(work, name)).size });
        }
        if (!named) throw new Error('the interface does not say its version');
        writeFileSync(join(work, 'server/setup.json'), JSON.stringify(setup));
        const name = kind === 'mac' ? 'Flint-mac.zip' : 'Flint.apk';
        if (app) files.set(`web-${v}/${name}`, app(work, v));
        const history = past.filter((p) => p.version !== v).reverse();
        past.splice(0, past.length, ...past.filter((p) => p.version !== v), { version: v, date: '2026-12-26', notes });
        const { zip, latest } = packRelease(work, { version: v, notes, history, date: '2026-12-26', shell, apps: app && { [kind]: describeApp(v, files.get(`web-${v}/${name}`)) } }, testKey().privateKey);
        files.set(`web-${v}/flint-web.zip`, Buffer.from(zip)); files.set('release/latest.json', latest);
      } finally { rmSync(work, { recursive: true, force: true }); }
    },
    stop: () => { server.close(); server.closeAllConnections(); },
  };
}

/** Cloudflare's service on a local port. When an app finishes setting up, the server it uploaded really runs, on `site`. */
export async function startCloudflare() {
  const fake = new FakeCloudflare();
  const dir = mkdtempSync(join(tmpdir(), 'flint-cloudflare-'));
  const sitePort = await freePort();
  let running = null; const failures = [];
  fake.onStart = async () => {
    const { metadata: m, code, files, secrets } = fake.script;
    const web = join(dir, `web-${fake.script.uploads}`);
    for (const [path, f] of Object.entries(files)) { mkdirSync(dirname(join(web, path)), { recursive: true }); writeFileSync(join(web, path), fake.stored.get(f.hash).bytes); }
    writeFileSync(join(web, '_headers'), m.assets.config._headers);
    const of = (type) => m.bindings.filter((b) => b.type === type);
    const options = convertV4MiniflareOptions({
      host: '127.0.0.1', port: sitePort, workers: [{ name: 'flint-notes', modules: [{ type: 'ESModule', path: 'index.js', contents: code }],
      compatibilityDate: m.compatibility_date, compatibilityFlags: m.compatibility_flags,
      d1Databases: Object.fromEntries(of('d1').map((b) => [b.name, b.id])),
      r2Buckets: Object.fromEntries(of('r2_bucket').map((b) => [b.name, b.bucket_name])),
      durableObjects: Object.fromEntries(of('durable_object_namespace').map((b) => [b.name, { className: b.class_name, useSQLite: true }])),
      bindings: { ...Object.fromEntries(of('plain_text').map((b) => [b.name, b.text])), ...secrets },
      assets: { directory: web, binding: of('assets')[0].name, run_worker_first: m.assets.config.run_worker_first, assetConfig: { not_found_handling: m.assets.config.not_found_handling }, routerConfig: { has_user_worker: true } },
      }],
    });
    if (running) { await running.setOptions(options); return; }
    running = new Miniflare(options);
    // The tables made during setup, now in the databases the running server uses.
    fake.liveSelect = async (d, sql) => (await (await running.getD1Database(of('d1').find((b) => b.id === d.uuid).name)).prepare(sql).all()).results;
    for (const b of of('d1')) { const db = await running.getD1Database(b.name); await db.batch(fake.databases.find((d) => d.uuid === b.id).ran.map((s) => db.prepare(s))); }
  };
  const server = createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      try {
        const reply = await fake.handle({ method: req.method, path: req.url.replace('/client/v4', ''), authorization: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(chunks) });
        res.writeHead(reply.status, { 'content-type': 'application/json' }).end(reply.body);
      } catch (e) { failures.push(e); res.writeHead(500).end(e.stack); }
    });
  });
  const port = await listen(server);
  return {
    fake, failures, port, sitePort, api: `http://127.0.0.1:${port}/client/v4`, site: `http://127.0.0.1:${sitePort}`,
    stop: async () => { server.close(); server.closeAllConnections(); await running?.dispose(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}
