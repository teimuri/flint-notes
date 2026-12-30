/** Builds what the apps carry and what releases contain. */
import { spawnSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
import { zipSync } from 'fflate';
import { readIds, root, stop } from './cloudflare.mjs';

export const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

/** RELEASES, RELEASE_KEY and SHELL, as shared/release.ts has them. */
export const releaseSettings = Object.fromEntries([...readFileSync(join(root, 'shared/release.ts'), 'utf8').matchAll(/^export const (RELEASES|RELEASE_KEY|SHELL|NEEDS_SHELL) = (?:'([^']+)'|(\d+));/gm)].map(([, name, text, number]) => [name, text ?? Number(number)]));

/** Runs a tool and stops the build with its own message if it fails. */
export function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
  if (r.status !== 0) stop(`${cmd.split('/').pop()} did not succeed.`);
}

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png',
  json: 'application/json', txt: 'text/plain; charset=utf-8', webmanifest: 'application/manifest+json', wasm: 'application/wasm', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf',
};
const listFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)]));

/** wrangler.jsonc without its comments. Only whole-line comments are used there. */
const readConfig = () => JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''));

/**
 * Builds the interface into a folder, together with everything the apps need to set up a server in someone's own Cloudflare account:
 *   server/index.js    the server program
 *   server/setup.json  its settings, tables, and the list of files for the web version
 * Nothing in it says anything about your own account.
 */
export function buildInterface(outDir, testKey = '') {
  // Only tests may use another key than the real one to check updates with.
  const built = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn', '--outDir', outDir, '--emptyOutDir'], { stdio: 'inherit', env: { ...process.env, VITE_RELEASE_KEY: testKey } });
  if (built.status !== 0) stop('The interface could not be built.');
  addServer(outDir);
}

/** How Cloudflare tells files apart. */
export const fileHash = (file) => createHash('sha256').update(readFileSync(file).toString('base64')).update(extname(file).slice(1)).digest('hex').slice(0, 32);

/** Adds the server and its settings to a folder with the built interface. */
export function addServer(outDir) {
  // The apps show the interface under the same security rules as the web version, plus the one server they belong to.
  const headers = readFileSync(join(outDir, '_headers'), 'utf8');
  rmSync(join(outDir, '_headers'));
  const files = Object.fromEntries(listFiles(outDir).sort().map((file) => {
    const ext = extname(file).slice(1);
    if (!TYPES[ext]) stop(`The type of ${file} is not known. Add it to scripts/apps.mjs.`);
    return [`/${relative(outDir, file)}`, { hash: fileHash(file), size: statSync(file).size, type: TYPES[ext] }];
  }));
  writeFileSync(join(outDir, 'csp.txt'), /Content-Security-Policy: (.+)/.exec(headers)[1]);

  const server = join(outDir, 'server'); mkdirSync(server);
  const work = mkdtempSync(join(tmpdir(), 'flint-server-'));
  try {
    const packed = spawnSync('node', ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--dry-run', '--outdir', work], { encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_HIDE_BANNER: 'true' } });
    if (packed.status !== 0) stop(`The server program could not be packed:\n${packed.stderr}`);
    writeFileSync(join(server, 'index.js'), readFileSync(join(work, 'index.js'), 'utf8').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n'));
  } finally { rmSync(work, { recursive: true, force: true }); }
  writeFileSync(join(server, 'setup.json'), JSON.stringify(describeServer(files, headers)));
  const text = listFiles(outDir).filter((f) => /\.(js|json|html|txt|css)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  const own = readIds();
  for (const secret of own ? [own.account, ...Object.values(own.databases)] : []) if (text.includes(secret)) stop('The build contains details of your own Cloudflare account. It was stopped so you cannot share them by accident.');
}

/** What the app needs to know to build a server like this one. See Package in src/lib/cloudflare.ts. */
export function describeServer(files, headers) {
  const c = readConfig();
  return {
    version, name: c.name, codes: true, compatibilityDate: c.compatibility_date, compatibilityFlags: c.compatibility_flags, vars: c.vars, crons: c.triggers.crons,
    classes: c.durable_objects.bindings.map((b) => ({ binding: b.name, className: b.class_name })), classMigrations: c.migrations,
    databases: c.d1_databases.map((d) => ({
      name: d.database_name, binding: d.binding,
      tables: readdirSync(d.migrations_dir).filter((f) => f.endsWith('.sql')).sort().map((name) => ({ name, sql: readFileSync(join(d.migrations_dir, name), 'utf8') })),
    })),
    assets: { not_found_handling: c.assets.not_found_handling, run_worker_first: c.assets.run_worker_first, _headers: headers },
    files,
  };
}

/**
 * What a release says about the Mac or Android app that comes with it. `source` stands for the code around the interface, and `since` is the first version with that code.
 * Apps from before `since` replace themselves. Newer ones only need the new interface.
 */
export const describeApp = (v, file, source = '', since = v) => ({ version: v, since, sha256: createHash('sha256').update(file).digest('hex'), size: file.length, source });

/** Changes when one of these files does, or something from shared/release.ts that is built into the apps. */
export function sourceOf(paths) {
  const sum = createHash('sha256').update(JSON.stringify(releaseSettings));
  for (const path of paths) for (const file of statSync(path).isDirectory() ? listFiles(path).sort() : [path]) if (!file.endsWith('.DS_Store')) sum.update(file).update(readFileSync(file));
  return sum.digest('hex').slice(0, 16);
}

/** Turns a folder from buildInterface into a release: one zip, and a signed note that says what is in it. src/lib/release.ts reads both. */
export function packRelease(dir, { version: v, notes, date, shell = releaseSettings.NEEDS_SHELL, apps, history }, privateKey) {
  const files = Object.fromEntries(listFiles(dir).map((f) => [relative(dir, f), readFileSync(f)]).sort(([a], [b]) => (a < b ? -1 : 1)));
  // A fixed date, so the same files always give the same zip.
  const zip = zipSync(files, { level: 9, mtime: new Date(2026, 0, 1) });
  const release = JSON.stringify({ format: 1, version: v, sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length, shell, apps, date, notes, history });
  const signature = sign('sha256', Buffer.from(release), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  return { zip, latest: `${JSON.stringify({ release, signature }, null, 2)}\n` };
}
