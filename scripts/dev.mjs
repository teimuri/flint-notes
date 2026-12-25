/** Runs the API (with local databases) and the web app together for development. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const WRANGLER = 'node_modules/wrangler/bin/wrangler.js';

mkdirSync('dist', { recursive: true });
if (!existsSync('.dev.vars')) writeFileSync('.dev.vars', 'SETUP_TOKEN=local-dev\n');
const code = /SETUP_TOKEN\s*=\s*"?([^"\n]+)/.exec(readFileSync('.dev.vars', 'utf8'))?.[1] ?? '';
// Preparing the 10 local databases takes a while, so do it only the first time and when the tables change.
const STAMP = '.wrangler/flint-tables';
const tables = createHash('sha256').update(readFileSync('migrations/main/0001_init.sql')).update(readFileSync('wrangler.jsonc')).update(String(readdirSync('migrations/main'))).update(String(readdirSync('migrations/storage'))).digest('hex');
if (!existsSync(STAMP) || readFileSync(STAMP, 'utf8') !== tables) {
  console.log('Preparing 10 local databases. This happens once and takes about half a minute.');
  for (const name of ['flint-main', ...Array.from({ length: 9 }, (_, i) => `flint-files-${i + 1}`)]) {
    const r = spawnSync('node', [WRANGLER, 'd1', 'migrations', 'apply', name, '--local'], { encoding: 'utf8', env: { ...process.env, CI: '1' } });
    if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
  }
  writeFileSync(STAMP, tables);
}
console.log(`Open http://localhost:5173/#setup=${code}\n`);
const children = [
  spawn('node', [WRANGLER, 'dev', '--port', '8787', '--ip', '127.0.0.1'], { stdio: 'inherit' }),
  spawn('node', ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }),
];
const stop = (code) => { for (const c of children) c.kill(); process.exit(code ?? 0); };
for (const c of children) c.on('exit', stop);
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
