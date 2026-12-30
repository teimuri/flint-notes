/**
 * First-time setup: signs in to Cloudflare, creates the 10 databases, and publishes the app.
 * Safe to run again: it reuses what already exists and never touches stored notes.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { DATABASES, account, bold, build, connectBucket, dim, interactive, migrate, parseJson, publish, quiet, step, stop, useBucket, writeIds } from './cloudflare.mjs';

if (Number(process.versions.node.split('.')[0]) < 22) stop('Node.js 22 or newer is needed.');
if (!existsSync('node_modules/wrangler')) stop('Run "npm install" first.');

step('1. Cloudflare account');
let who = await account();
if (!who) {
  console.log('Your browser will open so you can sign in to Cloudflare, or create a free account. No card is needed.');
  if (interactive(['login']) !== 0) stop('The sign-in was not completed.');
  who = await account();
  if (!who) stop('Cloudflare still reports that you are signed out. Try "npx wrangler login", then run this again.');
}
const accounts = who.accounts ?? [];
let chosen = accounts[0];
if (process.env.CLOUDFLARE_ACCOUNT_ID) chosen = accounts.find((a) => a.id === process.env.CLOUDFLARE_ACCOUNT_ID) ?? { id: process.env.CLOUDFLARE_ACCOUNT_ID, name: 'chosen account' };
else if (accounts.length > 1) {
  accounts.forEach((a, i) => console.log(`  ${i + 1}. ${a.name}`));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = Number(await rl.question(`Which account should hold your notes? [1-${accounts.length}] `));
  rl.close();
  chosen = accounts[answer - 1];
  if (!chosen) stop('That is not one of the listed accounts.');
}
if (!chosen) stop('No Cloudflare account was found for this sign-in.');
process.env.CLOUDFLARE_ACCOUNT_ID = chosen.id;
console.log(`  Using ${chosen.name}`);

step('2. Databases');
const listed = await quiet(['d1', 'list', '--json']);
if (!listed.ok) stop(`Cloudflare would not list your databases:\n${listed.all}`);
const existing = parseJson(listed.out);
const ids = Object.fromEntries(existing.filter((d) => DATABASES.includes(d.name)).map((d) => [d.name, d.uuid]));
const others = existing.length - Object.keys(ids).length;
if (others > 0 && !process.argv.includes('--force')) {
  stop(`This account already has ${others} other D1 database${others === 1 ? '' : 's'}. The free plan allows 10 in total and Flint uses all 10.\nUse another free Cloudflare account, or remove databases you no longer need.\nOn a paid plan you can continue with: npm run setup -- --force`);
}
for (const name of DATABASES) {
  if (ids[name]) { console.log(`  ${name} already exists`); continue; }
  const made = await quiet(['d1', 'create', name, '--update-config=false']);
  if (!made.ok) stop(`${name} could not be created. It is safe to run this again.\n${made.all.slice(-800)}`);
  const again = parseJson((await quiet(['d1', 'list', '--json'])).out).find((d) => d.name === name);
  if (!again) stop(`${name} was created but is not listed yet. Wait a minute and run this again.`);
  ids[name] = again.uuid;
  console.log(`  ${name} created`);
}
writeIds(ids, chosen.id);

// Off unless it is asked for, because R2 needs a payment card. `npm run storage on` and `npm run storage off` change it later.
let r2 = null;
if (process.stdin.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  r2 = /^y/i.test(await rl.question('\nStore files in R2? It is faster and has room for 9.5 GB, but R2 must be switched on in your Cloudflare account, which asks for a payment card. [y/N] '));
  rl.close();
  if (r2) await connectBucket();
}

step('3. Tables');
await migrate();
if (r2 !== null) await useBucket(r2);

step('4. App');
build();
const SECRETS = '.setup-secrets.json';
// The setup code proves that whoever creates the vault is the person who deployed it. It stops working after that.
const token = existsSync(SECRETS) ? JSON.parse(readFileSync(SECRETS, 'utf8')).SETUP_TOKEN : randomBytes(24).toString('base64url');
writeFileSync(SECRETS, `${JSON.stringify({ SETUP_TOKEN: token })}\n`, { mode: 0o600 });
const url = publish({ SETUP_TOKEN: token });
if (!url) stop('The app was published, but its address could not be read. Find it in the Cloudflare dashboard under Workers, then add /#setup= and the code from .setup-secrets.json.');

const link = `${url.replace(/\/$/, '')}/#setup=${token}`;
console.log(`\n${bold('Done. Create your vault here:')}\n\n  ${link}\n\n${dim(`This link works once. Afterwards, use ${url} on every device. A new address can take a minute to respond.`)}`);
if (process.platform === 'darwin' && process.stdout.isTTY && !process.env.FLINT_WRANGLER) spawn('open', [link], { stdio: 'ignore', detached: true }).unref();
