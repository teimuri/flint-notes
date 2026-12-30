import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addServer, version } from '../../scripts/apps.mjs';
import { KEY, startCloudflare, startReleases } from '../services.mjs';
import { OUT, createVault, newPage, saved, suite, unlock, until } from './harness.mjs';

export const name = 'Updating from a browser';
/** The server under test asks these instead of Cloudflare and GitHub. */
export async function prepare() {
  const dir = mkdtempSync(join(tmpdir(), 'flint-e2e-web-'));
  cpSync('dist', dir, { recursive: true }); addServer(dir);
  const [cloud, releases] = [await startCloudflare(), await startReleases(dir)];
  return { cloud, releases, vars: { CLOUDFLARE_API: cloud.api, RELEASES: releases.base }, stop: async () => { releases.stop(); await cloud.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
/** The person's Cloudflare account, as an earlier setup left it. */
async function fillAccount({ fake }, vaultId) {
  fake.subdomain = 'sara';
  fake.script = { tag: 'v1', classes: new Set(['Live']), secrets: { SETUP_TOKEN: 'kept' }, uploads: 0 };
  const run = async (d, sql) => { const r = await fake.handle({ method: 'POST', path: `/accounts/${fake.accounts[0].id}/d1/database/${d.uuid}/query`, authorization: `Bearer ${KEY}`, body: Buffer.from(JSON.stringify({ sql })) }); assert.equal(r.status, 200, r.body); };
  for (const [db, folder] of [['flint-main', 'main'], ...Array.from({ length: 9 }, (_, i) => [`flint-files-${i + 1}`, 'storage'])]) {
    const d = fake.addDatabase(db);
    await run(d, 'CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);');
    // As it was before R2, so the update has to add the newer tables.
    for (const f of readdirSync(`migrations/${folder}`).filter((n) => n.startsWith('0001'))) await run(d, `${readFileSync(`migrations/${folder}/${f}`, 'utf8')}\nINSERT INTO d1_migrations (name) VALUES ('${f}');`);
  }
  await run(fake.db('flint-main'), `INSERT INTO vault VALUES (1,'${vaultId}','{}','a','w','r','rw',1,1);`);
}

export async function run({ browser, url, outside: { cloud, releases } }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  const withKey = []; page.on('request', (r) => { if (JSON.stringify([r.url(), r.headers(), r.postDataBuffer()?.toString('latin1')]).includes(KEY)) withKey.push(new URL(r.url()).pathname); });
  const connection = async () => { await page.keyboard.press('ControlOrMeta+,'); await page.locator('.settings-nav button', { hasText: 'Connection' }).click(); };
  const settings = page.locator('.settings-page'); const dialog = page.locator('.dialog');
  const press = (text) => dialog.getByRole('button', { name: text, exact: true }).click();
  const live = async () => (await fetch(`${cloud.site}/api/status`)).json();

  await test('says when nothing can be found, and when everything is up to date', async () => {
    await createVault(page, url); await saved(page);
    await connection();
    await settings.getByText("Can't reach the place where updates are published").waitFor();
    releases.publish(version); releases.state.redirect = true;
    await press('Check for updates');
    await until(() => releases.asked.length > 0, 'the server looks');
    await settings.getByText("Can't reach the place where updates are published").waitFor();
    assert.ok(!releases.asked.includes('elsewhere'), 'the server follows no redirects');
    releases.state.redirect = false;
    await press('Check for updates');
    await settings.getByText(`up to date (${version})`).waitFor();
    await page.keyboard.press('Escape');
  });
  await test('offers a new version by itself, a little after the vault opens', async () => {
    releases.publish('9.9.7', ['Notes open faster', 'A calmer sidebar']); releases.publish('9.9.8', ['Tables can be printed']);
    releases.publish('9.9.9', ['Diagrams follow the theme']);
    await page.evaluate(() => localStorage.removeItem('flint.updateCheck'));
    await page.reload(); await unlock(page);
    await page.locator('.toast', { hasText: 'Flint 9.9.9 is ready' }).waitFor({ timeout: 15000 });
    await page.locator('.toast').getByRole('button', { name: 'Update' }).click();
    await dialog.getByText('Diagrams follow the theme').waitFor();
    // Every version that was missed, newest first, but not the one that is there already.
    assert.deepEqual(await dialog.locator('.missed-versions section').allInnerTexts().then((all) => all.map((s) => s.split(/\n+/))), [['9.9.9', 'Diagrams follow the theme'], ['9.9.8', 'Tables can be printed'], ['9.9.7', 'Notes open faster', 'A calmer sidebar']]);
    await page.screenshot({ path: `${OUT}/missed-versions.png` });
  });
  await test('refuses a wrong key, and a key for another account', async () => {
    const enter = async (key) => { await page.getByLabel('Cloudflare key').fill(key); await press('Update now'); };
    await enter('not-the-right-key-0123456789-0123456789-abcdef');
    await dialog.getByText(/recognise this key/).waitFor();
    await enter(KEY);
    await dialog.getByText('This key belongs to a different Cloudflare account').waitFor();
    assert.equal(cloud.fake.script, null);
  });
  await test('updates the server and the web version, and keeps the vault', async () => {
    await fillAccount(cloud, (await (await fetch(`${url}/api/status`)).json()).vaultId);
    await press('Update now');
    await dialog.getByRole('heading', { name: 'Update finished' }).waitFor({ timeout: 60000 });
    if (cloud.failures.length) throw cloud.failures[0];
    const now = await live();
    assert.equal(now.version, '9.9.9'); assert.equal(now.initialized, true);
    assert.equal(cloud.fake.script.secrets.SETUP_TOKEN, 'kept');
    assert.match(await (await fetch(cloud.site)).text(), /<title>Flint<\/title>/);
    assert.deepEqual([...new Set(withKey.map((p) => p.split('/').slice(0, 3).join('/')))], ['/api/cloudflare'], 'the key goes nowhere else');
    await press('Restart Flint');
    await unlock(page);
  });
  await test('remembers the key in the vault, so the next update is one press', async () => {
    releases.publish('9.9.10');
    await connection(); await settings.getByText('Version 9.9.10 is ready').waitFor();
    await press('Update'); await dialog.getByText('Something new').waitFor(); assert.equal(await dialog.locator('.missed-versions section').count(), 4); // the server of this page is still the first one
    await press('Update now');
    await dialog.getByRole('heading', { name: 'Update finished' }).waitFor({ timeout: 60000 });
    assert.equal((await live()).version, '9.9.10');
    assert.equal(await page.evaluate((k) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(k), KEY), false);
    await press('Restart Flint'); await unlock(page);
  });
  await test('asks for a new key when Cloudflare no longer accepts the remembered one', async () => {
    const accounts = cloud.fake.accounts; cloud.fake.handle = ((real) => async function (r) { return this.gone ? { status: 403, body: JSON.stringify({ success: false, errors: [{ code: 9109, message: 'Invalid access token' }] }) } : real.call(this, r); })(cloud.fake.handle);
    cloud.fake.gone = true; assert.ok(accounts.length);
    await connection(); await press('Update'); await press('Update now');
    await page.getByLabel('Cloudflare key').waitFor();
    await dialog.getByText(/recognise this key/).waitFor();
    cloud.fake.gone = false;
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
    await connection(); await settings.getByText('Version 9.9.10 is ready').waitFor();
    assert.equal(await settings.getByText('Flint remembers your Cloudflare key').count(), 0);
    await page.keyboard.press('Escape');
  });
  await test('refuses an update that was tampered with', async () => {
    const [latest, zip] = [releases.files.get('release/latest.json'), releases.files.get('web-9.9.10/flint-web.zip')];
    releases.files.set('release/latest.json', latest.replace('9.9.10', '9.9.99'));
    await connection(); await settings.getByText('not signed by the people who make Flint').waitFor();
    releases.files.set('release/latest.json', latest);
    const bad = Buffer.from(zip); bad[100] ^= 1; releases.files.set('web-9.9.10/flint-web.zip', bad);
    await press('Check for updates'); await press('Update');
    const uploads = cloud.fake.script.uploads;
    await page.getByLabel('Cloudflare key').fill(KEY); await press('Update now');
    await dialog.getByText('did not arrive in one piece').waitFor();
    assert.equal(cloud.fake.script.uploads, uploads);
    await page.keyboard.press('Escape');
  });
  await test('no errors were reported by the page', async () => { await until(() => true, 'settled'); assert.deepEqual(page.problems, []); });
  return results;
}
