/** The built plugin makes and updates a server in a stand-in for Cloudflare, which then really runs. node tests/obsidian/setup.mjs [--no-build] */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addServer, packRelease, version } from '../../scripts/apps.mjs';
import { OUT, PASSWORD, launch, newPage, suite, until } from '../e2e/harness.mjs';
import { KEY, startCloudflare, startReleases, testKey } from '../services.mjs';

const dir = mkdtempSync(join(tmpdir(), 'flint-plugin-setup-'));
const env = { ...process.env, VITE_RELEASE_KEY: testKey().publicKey };
if (!process.argv.includes('--no-build')) execFileSync('npx', ['vite', 'build', '--logLevel', 'error'], { env, stdio: 'inherit' });
execFileSync('node', ['obsidian-plugin/build.mjs', join(dir, 'plugin')], { env });
cpSync('dist', join(dir, 'web'), { recursive: true }); addServer(join(dir, 'web'));
const [cloud, releases, browser] = [await startCloudflare(), await startReleases(join(dir, 'web')), await launch()];
let zip = null;
const host = createServer((req, res) => {
  if (req.url === '/server.zip') { res.writeHead(zip ? 200 : 404).end(zip); return; }
  const js = { '/fake.js': new URL('./fakeObsidian.js', import.meta.url), '/main.js': join(dir, 'plugin/main.js') }[req.url];
  res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html');
  res.end(js ? readFileSync(js) : '<!doctype html><meta charset=utf-8><title>Stand-in for Obsidian</title><style>body{font:14px system-ui;margin:20px}.setting{display:flex;gap:12px;padding:8px 0;border-bottom:1px solid #ddd}.setting small{flex:1}.modal{border:1px solid #888;padding:16px;margin:16px 0}</style><script src=/fake.js></script>');
}).listen(0, 'localhost');
await new Promise((r) => host.once('listening', r));

const { test: step, results, state } = suite('Flint Sync makes a server');
const test = async (title, work) => { if (results.every((r) => r.ok)) await step(title, work); };
const withKey = new Set();
/** Every address ends at the one real server, but only while Cloudflare has a server of that name. */
const SITE = /^(?:https|wss):\/\/(flint-notes(?:-[a-z0-9]{10})?)\.[a-z0-9-]+\.workers\.dev/;
async function device(size) {
const page = await newPage(browser, { viewport: size });
await page.context().exposeFunction('nodeRequest', async ({ url, method, headers, body }) => {
  const name = SITE.exec(url)?.[1];
  if (name && !cloud.fake.scripts.has(name)) return { status: 404, base64: Buffer.from('There is nothing here yet').toString('base64') };
  if (JSON.stringify([url, headers, body]).includes(KEY)) withKey.add(new URL(url).host);
  const to = url.replace('https://api.cloudflare.com/client/v4', cloud.api).replace('https://raw.githubusercontent.com/teimuri/flint-notes', releases.base).replace(SITE, cloud.site);
  if (!to.startsWith('http://127.0.0.1')) throw new Error(`Not expected: ${url}`);
  const res = await fetch(to, { method, headers, body: body ? (body.text ?? Buffer.from(body.base64, 'base64')) : undefined });
  return { status: res.status, base64: Buffer.from(await res.arrayBuffer()).toString('base64') };
});
await page.addInitScript((site) => {
  window.opened = []; window.open = (url) => { window.opened.push(url); return null; };
  const Real = window.WebSocket; window.WebSocket = class extends Real { constructor(url, p) { super(url.replace(/^wss:\/\/flint-notes(-[a-z0-9]{10})?\.[a-z0-9-]+\.workers\.dev/, site), p); } };
}, cloud.site.replace('http', 'ws'));
return page;
}
const page = state.page = await device({ width: 900, height: 800 });
const start = async () => { await page.evaluate(() => window.person.start()); await page.evaluate(() => window.person.settings()); };
const modal = page.locator('.modal');
const press = (name) => modal.getByRole('button', { name, exact: true }).click();
const says = (text) => modal.getByText(text).waitFor({ timeout: 30_000 });
const bindings = () => cloud.fake.script.metadata.bindings.filter((b) => b.type === 'r2_bucket').length;

try {
  await page.goto(`http://localhost:${host.address().port}/`);
  await page.evaluate(() => { for (let i = 0; i < 5; i++) window.person.write(`Notes/${i}.md`, `note ${i}`); window.person.write('Files/picture.png', 'x'.repeat(5000)); });
  await start();

  await test('explains a wrong key, a version without R2, and an account without R2', async () => {
    await page.getByRole('button', { name: 'Create my server' }).click();
    await page.screenshot({ path: `${OUT}/plugin-create.png`, fullPage: true });
    assert.equal(await modal.getByLabel('Store files in R2').isChecked(), false);
    await press('Open the key page');
    await modal.getByLabel('Store files in R2').check();
    await press('Open the key page');
    const [without, withR2] = await page.evaluate(() => window.opened);
    assert.ok(!without.includes('workers_r2') && withR2.includes('workers_r2'));
    await modal.getByLabel('Cloudflare key').fill('hello'); await press('Continue');
    await says(/doesn't look like a Cloudflare key/);
    await modal.getByLabel('Cloudflare key').fill(KEY); await press('Continue');
    await says(/Can't reach the place where Flint is published/);
    // Nothing is published, but there is a server.zip next to the plugin.
    zip = Buffer.from(packRelease(join(dir, 'web'), { version, notes: ['x'], date: '2026-12-30' }, testKey().privateKey).zip);
    await modal.getByLabel('Cloudflare key').fill('not-the-right-key-0123456789-0123456789-abcdef'); await press('Continue');
    await says(/doesn't recognise this key/);
    await modal.getByLabel('Cloudflare key').fill(KEY); await press('Continue');
    await says('Choose an address');
    await modal.getByLabel('Name', { exact: true }).fill('sara'); await press('Create my server');
    await says(/R2 isn't switched on/);
    assert.equal(cloud.fake.databases.length, 0);
  });
  await test('a taken name is asked for again, then the server is built with R2', async () => {
    cloud.fake.r2 = [];
    cloud.fake.taken.add('sara');
    await press('Continue where it stopped');
    await says(/is already taken/);
    await modal.getByLabel('Name', { exact: true }).fill('sara-notes'); await press('Create my server');
    await says('Choose a Master Password');
    if (cloud.failures.length) throw cloud.failures[0];
    assert.equal(cloud.fake.databases.length, 10);
    assert.equal(bindings(), 1);
  });
  await test('closing Obsidian in between loses nothing', async () => {
    await page.evaluate(() => { const id = 'secret:flint-sync-new-server'; localStorage.setItem(id, JSON.stringify({ ...JSON.parse(localStorage.getItem(id)), notBefore: 0 })); });
    await page.reload(); await start();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await modal.getByLabel('New Master Password').fill('short'); await press('Continue');
    await says(/too easy to guess/);
    await modal.getByLabel('New Master Password').fill(PASSWORD); await modal.getByLabel('Repeat it').fill('something else'); await press('Continue');
    await says(/not the same/);
    await modal.getByLabel('Repeat it').fill(PASSWORD); await press('Continue');
    await says('Save your recovery key');
    await page.screenshot({ path: `${OUT}/plugin-recovery.png`, fullPage: true });
    await press('Start using it');
    await says(/Download the recovery key first/);
    await modal.getByLabel('I saved my recovery key').check(); await press('Start using it');
    await says(/Download the recovery key first/);
    await modal.getByLabel('I saved my recovery key').uncheck();
    const [file] = await Promise.all([page.waitForEvent('download'), press('Download')]);
    assert.equal(file.suggestedFilename(), 'flint-recovery-key.txt');
    assert.ok(readFileSync(await file.path(), 'utf8').includes(await modal.locator('code').innerText()));
    await press('Start using it');
    await says(/turn on the switch above/);
    await modal.getByLabel('I saved my recovery key').check(); await press('Start using it');
    await says('This vault has 6 files. Your Flint server has 0 files.');
    await press('Combine and start');
    await until(async () => (await page.locator('.status').innerText()) === 'Flint: synced', 'it is synced');
    assert.equal(await page.evaluate(() => localStorage.getItem('secret:flint-sync-new-server')), '');
  });
  await test('the website opens with the same password, and files are in R2', async () => {
    const web = await newPage(browser);
    await web.goto(cloud.site);
    await web.getByLabel('Master Password').fill(PASSWORD); await web.keyboard.press('Enter');
    await web.getByText('Notes', { exact: true }).first().waitFor({ timeout: 20_000 });
    const files = await cloud.fake.liveSelect(cloud.fake.db('flint-main'), 'SELECT shard, state FROM blobs');
    assert.deepEqual(files.map((f) => [f.shard, f.state]), [[0, 1]]);
    assert.deepEqual(web.problems, []);
  });
  await test('says when the server is up to date, and updates it with R2 still connected', async () => {
    await page.evaluate(() => window.person.settings());
    await page.getByText(`${version}, up to date`).waitFor();
    releases.publish('9.9.9', ['Diagrams follow the theme']);
    await page.reload(); await start();
    await page.getByText('Version 9.9.9 is ready').waitFor({ timeout: 15_000 });
    await page.screenshot({ path: `${OUT}/plugin-update.png`, fullPage: true });
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await says('• Diagrams follow the theme');
    await press('Open the key page');
    assert.ok((await page.evaluate(() => window.opened.at(-1))).includes('workers_r2'));
    await modal.getByLabel('Cloudflare key').fill(KEY); await modal.getByLabel('Remember this key').check();
    await press('Update now');
    await modal.getByText('Update finished').waitFor({ timeout: 40_000 });
    if (cloud.failures.length) throw cloud.failures[0];
    assert.equal((await (await fetch(`${cloud.site}/api/status`)).json()).version, '9.9.9');
    assert.equal(bindings(), 1);
    await press('Done');
    await page.getByText('9.9.9, up to date').waitFor();
    await until(async () => (await page.locator('.status').innerText()) === 'Flint: synced', 'it still syncs');
  });
  await test('a new address: the same notes, the old address gone, and other devices follow without a password', async () => {
    const at = (p) => p.evaluate(() => window.plugin.account?.server ?? window.plugin.saved.server);
    const status = (p) => p.locator('.status').innerText();
    const old = await at(page);
    assert.match(old, /^https:\/\/flint-notes-[a-z2-9]{10}\.sara-notes\.workers\.dev$/);
    // Two more devices: one follows with the code, the other one by typing.
    const others = [await device({ width: 420, height: 800 }), await device({ width: 420, height: 800 })];
    for (const p of others) {
      await p.goto(`http://localhost:${host.address().port}/`);
      await p.evaluate(() => window.person.start());
      // Not connected yet: a scanned code fills in the address.
      await p.evaluate((server) => window.plugin.links['flint-sync']({ action: 'flint-sync', server }), new URL(old).host);
      await p.getByText('is filled in').waitFor();
      await p.evaluate(() => window.person.settings());
      assert.equal(await p.getByLabel('Address', { exact: true }).inputValue(), old);
      await p.getByLabel('Master Password').fill(PASSWORD);
      await p.getByRole('button', { name: 'Connect', exact: true }).click();
      await p.getByRole('button', { name: 'Combine and start' }).click();
      await until(async () => (await status(p)) === 'Flint: synced', 'another device is connected');
    }
    await page.evaluate(() => window.person.settings());
    await page.getByRole('button', { name: 'Show address' }).click();
    await modal.getByRole('img', { name: 'QR code with the address' }).waitFor();
    await page.evaluate(() => document.querySelector('.modal').remove());
    await page.getByRole('button', { name: 'Get a new address' }).click();
    await page.screenshot({ path: `${OUT}/plugin-address.png`, fullPage: true });
    await press('Get a new address');
    await says('Your server has a new address');
    if (cloud.failures.length) throw cloud.failures[0];
    await page.screenshot({ path: `${OUT}/plugin-address-done.png`, fullPage: true });
    const now = await at(page);
    assert.notEqual(now, old);
    assert.deepEqual([...cloud.fake.scripts.keys()], [new URL(now).host.split('.')[0]]);
    assert.equal(bindings(), 1);
    assert.equal(await page.evaluate(() => localStorage.getItem('secret:flint-sync-next-address')), '');
    await press('Done');
    await page.evaluate(() => window.person.write('After the move.md', 'still syncing'));

    const [scans, types] = others;
    for (const p of others) { await p.evaluate(() => window.person.write(`Meanwhile ${innerHeight}.md`, 'written while the address was old')); await p.evaluate(() => window.plugin.runner.now()); }
    await types.evaluate(() => window.person.settings());
    await types.getByText('There is no Flint server at this address any more').first().waitFor({ timeout: 15_000 });
    const field = types.getByLabel('Did you change the address on another device?');
    await field.fill('flint-notes-abcdefghjk.mallory.workers.dev'); await types.getByRole('button', { name: 'Use it' }).click();
    await types.getByText('belongs to a different Cloudflare account').waitFor();
    assert.equal(await at(types), old);
    await field.fill(now); await types.getByRole('button', { name: 'Use it' }).click();
    await scans.evaluate((server) => window.plugin.links['flint-sync']({ action: 'flint-sync', server }), 'flint-notes-abcdefghjk.mallory.workers.dev');
    await scans.getByText('belongs to a different Cloudflare account').waitFor();
    assert.equal(await at(scans), old);
    await scans.evaluate((server) => window.plugin.links['flint-sync']({ action: 'flint-sync', server }), new URL(now).host);
    for (const p of others) {
      await until(async () => (await at(p)) === now && (await p.evaluate(() => window.person.files()))['After the move.md'] === 'still syncing', 'it follows and syncs');
      await until(async () => (await status(p)) === 'Flint: synced', 'it is synced');
    }
  });
  await test('the next update needs one press, and a deleted key is asked for again', async () => {
    releases.publish('9.9.10');
    await page.reload(); await start();
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    const { permissions } = cloud.fake; cloud.fake.permissions = [];
    await press('Update now');
    await says(/missing a permission/);
    assert.equal(await modal.getByLabel('Cloudflare key').count(), 1);
    cloud.fake.permissions = permissions;
    await modal.getByLabel('Cloudflare key').fill(KEY); await press('Update now');
    await modal.getByText('Update finished').waitFor({ timeout: 40_000 });
  });
  await test('the key went only to Cloudflare, and nothing went wrong in the background', async () => {
    assert.deepEqual([...withKey], ['api.cloudflare.com']);
    assert.deepEqual(page.problems, []);
    const vault = await page.evaluate(() => (localStorage.getItem('disk') ?? '') + (localStorage.getItem('data.json') ?? ''));
    assert.ok(!vault.includes(KEY) && !vault.includes(PASSWORD));
    assert.equal(await page.evaluate(() => localStorage.getItem('secret:flint-sync-cloudflare')), '');
  });
} finally {
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.title} (${r.ms} ms)${r.ok ? '' : `\n${r.error}`}`);
  await browser.close(); host.close(); releases.stop(); await cloud.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
