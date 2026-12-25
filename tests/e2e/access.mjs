import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PASSWORD, createVault, lockVault, newPage, saved, suite, unlock, until, writeNote, openNote, source } from './harness.mjs';

export const name = 'Access and encryption';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  const sent = [];
  page.on('request', (r) => { if (r.url().includes('/api/')) sent.push(`${r.url()} ${JSON.stringify(r.headers())} ${r.postDataBuffer()?.toString('latin1') ?? ''}`); });
  let recovery = '';
  let password = PASSWORD;

  await test('sets up a vault, with a recovery key to copy and download', async () => {
    await page.goto(`${url}/#setup=e2e-setup`);
    const next = page.getByRole('button', { name: 'Continue' });
    await page.getByLabel('New Master Password').fill('short');
    await page.getByLabel('Repeat it').fill('short');
    assert.equal(await next.isDisabled(), true, 'a weak password must be refused');
    assert.equal(new URL(page.url()).hash, '', 'the setup code must leave the address bar');
    await page.getByLabel('New Master Password').fill(PASSWORD);
    await page.getByLabel('Repeat it').fill(PASSWORD);
    await next.click();
    recovery = (await page.locator('.recovery code span').allInnerTexts()).join('-');
    assert.match(recovery, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    await page.getByRole('button', { name: 'Copy' }).click();
    assert.deepEqual(await page.evaluate(() => window.copied), [recovery]);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
    assert.ok(readFileSync(await download.path(), 'utf8').includes(recovery));
    assert.equal(await page.getByRole('button', { name: 'Create vault' }).isDisabled(), true);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Create vault' }).click();
    await page.locator('.shell').waitFor();
    await page.locator('.tab.is-active', { hasText: 'Welcome' }).waitFor();
  });

  await test('sends only ciphertext', async () => {
    await writeNote(page, 'Zanzibar plans', '---\nmood: quixotic\n---\nMeet at the xylophone shop #cryptids/bigfoot');
    await page.waitForTimeout(400); await saved(page);
    const all = sent.join('\n');
    assert.ok(sent.some((s) => s.includes('/api/items')), 'something must have been sent');
    for (const word of ['Zanzibar', 'quixotic', 'xylophone', 'cryptids', 'Welcome', PASSWORD, encodeURIComponent(PASSWORD), recovery, recovery.replaceAll('-', '')]) assert.ok(!all.includes(word), `"${word}" was sent in the clear`);
  });

  await test('keeps nothing readable on the device', async () => {
    const dump = await page.evaluate(async () => {
      const out = [JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        for (const store of db.objectStoreNames) {
          const rows = await new Promise((res) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); });
          out.push(rows.map((row) => JSON.stringify(row, (_k, v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? new TextDecoder('latin1').decode(v) : v))).join('\n'));
        }
        db.close();
      }
      return out.join('\n');
    });
    assert.ok(dump.length > 500);
    for (const word of ['Zanzibar', 'quixotic', 'xylophone', 'cryptids', PASSWORD, recovery]) assert.ok(!dump.includes(word), `"${word}" is stored in the clear on the device`);
  });

  await test('locks, refuses a wrong password, and unlocks', async () => {
    await lockVault(page);
    assert.ok(!(await page.content()).includes('Zanzibar'));
    await page.getByLabel('Master Password', { exact: true }).fill('wrong password here');
    await page.keyboard.press('Enter');
    await page.getByRole('alert').waitFor();
    await unlock(page);
    await openNote(page, 'Zanzibar plans');
    assert.match(await source(page), /xylophone/);
  });

  await test('changes the password without touching the notes', async () => {
    const before = sent.length;
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Security' }).click();
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByLabel('Current password').fill(password);
    password = 'a different password 77';
    await page.getByLabel('New Master Password').fill(password);
    await page.getByLabel('Repeat it').fill(password);
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText('Password changed. Sign in with your new password.').waitFor();
    assert.ok(sent.slice(before).some((s) => s.includes('/api/password')));
    assert.equal(sent.slice(before).filter((s) => s.includes('/api/items') && s.includes('"ops"')).length, 0, 'notes must not be sent again');
    await page.getByLabel('Master Password', { exact: true }).fill(PASSWORD);
    await page.keyboard.press('Enter');
    await page.getByRole('alert').waitFor(); // the old password no longer works
    await page.getByLabel('Master Password', { exact: true }).fill(password);
    await page.keyboard.press('Enter');
    await page.locator('.shell').waitFor();
    await lockVault(page);
  });

  await test('resets a forgotten password with the recovery key', async () => {
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Recovery key').fill(recovery.toLowerCase().replaceAll('-', ' '));
    await page.getByLabel('New Master Password').fill(PASSWORD);
    await page.getByLabel('Repeat it').fill(PASSWORD);
    await page.getByRole('button', { name: 'Reset and unlock' }).click();
    await page.locator('.shell').waitFor();
    await openNote(page, 'Zanzibar plans');
    assert.match(await source(page), /xylophone/);
    await lockVault(page);
    await unlock(page);
  });

  await test('locks itself after the chosen time without activity', async () => {
    const other = await newPage(browser);
    await other.clock.install();
    await other.goto(url);
    await unlock(other);
    await other.clock.fastForward('14:00');
    await other.waitForTimeout(300);
    assert.equal(await other.locator('.shell').count(), 1, 'must stay open before the limit');
    await other.keyboard.press('Shift');
    await other.clock.fastForward('14:30');
    await other.waitForTimeout(300);
    assert.equal(await other.locator('.shell').count(), 1, 'activity must restart the countdown');
    await other.clock.fastForward('01:00');
    await other.getByText('Locked after 15 minutes').waitFor();
    assert.deepEqual(other.problems, []);
    await other.context().close();
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
