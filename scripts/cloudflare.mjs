/** Shared helpers for setting up and deploying. Everything goes through the project's own copy of wrangler. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const WRANGLER = process.env.FLINT_WRANGLER ?? 'node_modules/wrangler/bin/wrangler.js';
/** Your own account and database IDs. Kept out of wrangler.jsonc, so that the code can be shared. */
const IDS = process.env.FLINT_IDS ?? 'cloudflare-ids.json';
export const readIds = () => (existsSync(IDS) ? JSON.parse(readFileSync(IDS, 'utf8')) : null);
export const isSetUp = () => readIds() !== null;
export function writeIds(databases, account) {
  const old = readIds();
  const bucket = old?.account === account ? old.bucket : undefined;
  writeFileSync(IDS, `${JSON.stringify({ account, databases, bucket }, null, 2)}\n`, { mode: 0o600 });
}
/** The R2 bucket for attachments. Optional, because R2 has to be switched on for an account and asks for a payment card. */
export const BUCKET = 'flint-files';
const setBucket = (bucket) => writeFileSync(IDS, `${JSON.stringify({ ...readIds(), bucket }, null, 2)}\n`, { mode: 0o600 });
export const DATABASES = ['flint-main', ...Array.from({ length: 9 }, (_, i) => `flint-files-${i + 1}`)];

const color = (n) => (text) => (process.stdout.isTTY ? `\u001b[${n}m${text}\u001b[0m` : text);
export const bold = color(1);
export const dim = color(2);
export const step = (text) => console.log(`\n${bold(text)}`);
export function stop(message) { console.error(`\n${color(31)(message)}`); process.exit(1); }

/** Once there are IDs, wrangler works from a copy of its settings that has them filled in. */
function configArgs() {
  const ids = readIds();
  if (!ids) return [];
  let text = readFileSync('wrangler.jsonc', 'utf8').replace(/("name":\s*"flint-notes",)/, `$1\n  "account_id": "${ids.account}",`);
  for (const [name, id] of Object.entries(ids.databases)) {
    const at = new RegExp(`("database_name":\\s*"${name}",\\s*"database_id":\\s*")[^"]*(")`);
    if (!at.test(text)) stop(`wrangler.jsonc has no entry for ${name}. Restore the original file and try again.`);
    text = text.replace(at, `$1${id}$2`);
  }
  if (ids.bucket) {
    if (!text.includes('  "d1_databases": [')) stop('wrangler.jsonc has no list of databases. Restore the original file and try again.');
    text = text.replace('  "d1_databases": [', `  "r2_buckets": [{ "binding": "FILES", "bucket_name": "${ids.bucket}" }],\n  "d1_databases": [`);
  }
  writeFileSync('wrangler.live.jsonc', text, { mode: 0o600 });
  return ['--config', 'wrangler.live.jsonc'];
}
/** Runs wrangler attached to the terminal, so it can ask questions. */
export function interactive(args, env = {}) {
  return spawnSync('node', [WRANGLER, ...args, ...configArgs()], { stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1;
}
/** Runs wrangler quietly and returns its output. */
export function quiet(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn('node', [WRANGLER, ...args, ...configArgs()], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_HIDE_BANNER: 'true', ...env } });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ ok: code === 0, out, err, all: `${out}\n${err}`.trim() }));
  });
}
export function parseJson(text) {
  const start = text.search(/[[{]/);
  return JSON.parse(text.slice(start));
}

export async function account() {
  const r = await quiet(['whoami', '--json']);
  if (!r.ok) return null;
  try { return parseJson(r.out); } catch { return null; }
}

/** Creates the bucket if there is none, and connects it from the next publishing on. */
export async function connectBucket() {
  const info = () => quiet(['r2', 'bucket', 'info', BUCKET]);
  if ((await info()).ok) console.log(`  ${BUCKET} already exists`);
  else {
    const made = await quiet(['r2', 'bucket', 'create', BUCKET, '--update-config=false']);
    if (!made.ok && !(await info()).ok) stop(`The R2 bucket could not be created. Switch R2 on in the Cloudflare dashboard first, or answer no to R2.\n${made.all.slice(-800)}`);
    console.log(`  ${BUCKET} created`);
  }
  setBucket(BUCKET);
}
/** Where new files go. After migrate(), which makes the table. */
export async function useBucket(on) {
  const r = await quiet(['d1', 'execute', 'flint-main', '--remote', '--yes', '--command', `UPDATE bucket SET enabled = ${on ? 1 : 0}`]);
  if (!r.ok) stop(`The choice of storage could not be saved. It is safe to run this again.\n${r.all.slice(-600)}`);
}

export async function migrate() {
  const queue = [...DATABASES];
  const failures = [];
  const worker = async () => {
    for (let name; (name = queue.shift()); ) {
      const r = await quiet(['d1', 'migrations', 'apply', name, '--remote']);
      if (r.ok) console.log(`  ${name} is ready`);
      else failures.push(`${name}: ${r.all.slice(-600)}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (failures.length) stop(`Some databases could not be prepared. It is safe to run this again.\n\n${failures.join('\n\n')}`);
}

export function build() {
  const r = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn'], { stdio: 'inherit', env: { ...process.env, VITE_RELEASE_KEY: '' } });
  if (r.status !== 0) stop('The app could not be built.');
}

/** Publishes the Worker and the app. Returns the address. */
export function publish(secrets) {
  const dir = mkdtempSync(join(tmpdir(), 'flint-deploy-'));
  try {
    const args = ['deploy'];
    if (secrets) {
      writeFileSync(join(dir, 'secrets.json'), JSON.stringify(secrets), { mode: 0o600 });
      args.push('--secrets-file', join(dir, 'secrets.json'));
    }
    const code = interactive(args, { WRANGLER_OUTPUT_FILE_PATH: join(dir, 'out.ndjson') });
    if (code !== 0) stop('Cloudflare did not accept the deployment. The message above says why. It is safe to run this again.');
    const lines = readFileSync(join(dir, 'out.ndjson'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const target = lines.filter((l) => l.type === 'deploy').flatMap((l) => l.targets ?? []).find((t) => /\.workers\.dev|^https?:/.test(t));
    return target ? (target.startsWith('http') ? target : `https://${target}`).replace(/\/$/, '') : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
