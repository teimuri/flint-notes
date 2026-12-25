import assert from 'node:assert/strict';
import { createVault, newPage, openNote, saved, source, suite, unlock, until, writeNote } from './harness.mjs';

export const name = 'Offline and several devices';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  await writeNote(page, 'Shared', 'line one');
  await saved(page);

  await test('a second device sees changes without a manual refresh', async () => {
    const other = await newPage(browser);
    await other.goto(url); await unlock(other);
    await openNote(other, 'Shared');
    await other.locator('.cm-content').click(); await other.keyboard.press('ControlOrMeta+End'); await other.keyboard.type(' plus two');
    // Nothing touches the first device: it has to notice by itself.
    const times = [];
    let text = 'line one plus two';
    for (let i = 0; i < 6; i++) {
      if (i) { await other.waitForTimeout(400 * i); await other.keyboard.type(` ${i}`); text += ` ${i}`; }
      const from = Date.now();
      await until(async () => (await source(page)) === text, 'the first device follows', 12_000);
      times.push(Date.now() - from);
    }
    assert.ok(times.toSorted((a, b) => a - b)[3] < 2500, `the live connection is used: ${times}`);
    console.log('  time from last key press to the other device (ms):', times.join(', '));
    await other.context().close();
  });

  await test('typing while offline is kept, survives a restart, and is sent later', async () => {
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload(); await unlock(page); // now served by the service worker
    await openNote(page, 'Shared');
    await page.context().setOffline(true);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type(' offline words');
    await page.locator('.sync.is-offline').waitFor();
    await page.waitForTimeout(400);
    await page.reload();
    await unlock(page);
    await openNote(page, 'Shared');
    assert.match(await source(page), /offline words/);
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.locator('.sync.is-saved').waitFor({ timeout: 40_000 });
    const other = await newPage(browser);
    await other.goto(url); await unlock(other); await openNote(other, 'Shared');
    assert.match(await source(other), /plus two.* offline words/);
    await other.context().close();
  });

  await test('in a conflict the later edit wins, whichever device connects last', async () => {
    const add = async (p, text) => { await p.locator('.cm-content').click(); await p.keyboard.press('ControlOrMeta+End'); await p.keyboard.type(text); };
    const reconnect = async (p) => { await p.context().setOffline(false); await p.evaluate(() => window.dispatchEvent(new Event('online'))); };
    const other = await newPage(browser);
    await other.goto(url); await unlock(other); await openNote(other, 'Shared');
    const start = await source(page);
    // This device edits first but connects last: its older edit is discarded.
    await page.context().setOffline(true);
    await add(page, ' OLDER'); await page.locator('.sync.is-offline').waitFor();
    await add(other, ' NEWER'); await other.waitForTimeout(500); await saved(other);
    await reconnect(page);
    await until(async () => (await source(page)) === `${start} NEWER`, 'the newer edit replaces the older one', 40_000);
    // This device edits last and connects last: its edit replaces the other one.
    await page.context().setOffline(true);
    await add(other, ' EARLY'); await other.waitForTimeout(500); await saved(other);
    await add(page, ' LAST'); await page.locator('.sync.is-offline').waitFor();
    await reconnect(page);
    await until(async () => (await source(other)) === `${start} NEWER LAST`, 'the other device follows', 40_000);
    assert.equal(await source(page), `${start} NEWER LAST`);
    for (const p of [page, other]) assert.equal(await p.locator('.side.is-left .tree-row', { hasText: 'Shared' }).count(), 1);
    await other.context().close();
  });

  await test('saving an edit costs only a few database rows', async () => {
    await openNote(page, 'Shared');
    await page.waitForTimeout(1500); await saved(page);
    const costs = [];
    const record = (r) => { const u = r.headers()['x-d1-usage']; if (u) costs.push([new URL(r.url()).pathname, ...u.split(',').map(Number)]); };
    page.on('response', record);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' and one more sentence', { delay: 15 });
    await page.waitForTimeout(500); await saved(page); await page.waitForTimeout(300);
    page.off('response', record);
    console.log('  database rows for one edit [path, read, written]:', JSON.stringify(costs));
    const total = (i) => costs.reduce((n, c) => n + c[i], 0);
    assert.ok(costs.length >= 1 && total(2) >= 1 && total(2) <= 10 && total(1) <= 30, JSON.stringify(costs));
  });

  await test('is served with strict security headers', async () => {
    const headers = (await page.request.get(url)).headers();
    assert.match(headers['content-security-policy'], /^default-src 'none'; script-src 'self' 'wasm-unsafe-eval';/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['referrer-policy'], 'no-referrer');
  });

  await test('can be installed as an app', async () => {
    const manifest = await (await page.request.get(`${url}/manifest.webmanifest`)).json();
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) assert.equal((await page.request.get(url + icon.src)).status(), 200);
    const client = await page.context().newCDPSession(page);
    const { installabilityErrors } = await client.send('Page.getInstallabilityErrors');
    // Test browsers use a private profile, which is the only thing that may block installing.
    assert.deepEqual(installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito'), []);
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
