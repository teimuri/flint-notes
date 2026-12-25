import assert from 'node:assert/strict';
import { createVault, newPage, saved, source, suite, unlock, until, writeNote, OUT, scrollRoom } from './harness.mjs';

export const name = 'Phone';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const desktop = await newPage(browser);
  await createVault(desktop, url);
  await writeNote(desktop, 'Shared', 'line one');
  await saved(desktop); await desktop.waitForTimeout(1500); await saved(desktop);
  await desktop.context().close();

  const phone = await newPage(browser, { viewport: { width: 393, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
  state.page = phone;
  const cdp = await phone.context().newCDPSession(phone);
  const swipe = async (x1, x2, y) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1 + ((x2 - x1) * i) / 8, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  await test('phone: opens with one pane and drawers that swipe', async () => {
    await phone.goto(url);
    await phone.screenshot({ path: `${OUT}/phone-unlock.png` });
    await unlock(phone);
    await phone.locator('.phone').waitFor();
    await swipe(60, 330, 400);
    await phone.locator('.phone.has-left').waitFor();
    await phone.waitForTimeout(300);
    await phone.screenshot({ path: `${OUT}/phone-files.png` });
    await phone.locator('.drawer.is-left .tree-row', { hasText: 'Welcome' }).tap();
    await until(async () => (await phone.locator('.phone.has-left').count()) === 0, 'the drawer closes after choosing a note');
    await phone.locator('.phone-title', { hasText: 'Welcome' }).waitFor();
    await swipe(340, 60, 420);
    await phone.locator('.phone.has-right').waitFor();
    await phone.waitForTimeout(250);
    await phone.keyboard.press('Escape'); // reaches the app the same way as Android's Back gesture
    await until(async () => (await phone.locator('.phone.has-right').count()) === 0, 'Back closes the drawer');
    await swipe(340, 60, 420);
    await phone.locator('.phone.has-right').waitFor();
    await phone.waitForTimeout(250);
    await swipe(120, 380, 420);
    await until(async () => (await phone.locator('.phone.has-right').count()) === 0, 'swiping back closes it');
  });

  await test('phone: an empty note does not scroll, and tapping its empty area starts writing', async () => {
    await phone.locator('.phone-nav button[aria-label="New note"]').tap();
    await until(async () => /^Untitled/.test(await phone.locator('textarea.note-title').inputValue()), 'a new note opens');
    assert.equal((await scrollRoom(phone)).blank, 0);
    await phone.locator('textarea.note-title').evaluate((t) => t.blur());
    await phone.touchscreen.tap(196, 560);
    await until(() => phone.evaluate(() => document.activeElement?.classList.contains('cm-content')), 'the text has the cursor');
    await phone.keyboard.type('tapped below');
    await until(async () => (await source(phone)) === 'tapped below', 'the words are in the note');
    assert.equal((await scrollRoom(phone)).blank, 0);
    await phone.screenshot({ path: `${OUT}/phone-empty.png` });
    await phone.locator('.touch-done').tap().catch(() => {});
    await swipe(60, 330, 400); await phone.locator('.phone.has-left').waitFor(); await phone.waitForTimeout(300);
    await phone.locator('.drawer.is-left .tree-row', { hasText: 'Welcome' }).tap();
    await phone.locator('.phone-title', { hasText: 'Welcome' }).waitFor();
  });

  await test('phone: nothing is wider than the screen', async () => {
    await phone.waitForTimeout(600);
    await phone.screenshot({ path: `${OUT}/phone-note.png` });
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 393);
    assert.ok(await phone.locator('.note-scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'the note must not scroll sideways');
  });

  await test('phone: the formatting toolbar edits without losing the keyboard', async () => {
    await phone.getByRole('button', { name: 'New note' }).tap();
    await phone.locator('textarea.note-title').fill('Groceries');
    await phone.locator('.cm-content').tap();
    const bar = phone.getByRole('toolbar', { name: 'Formatting' });
    await bar.waitFor();
    await bar.getByRole('button', { name: 'Task' }).tap();
    await phone.keyboard.type('Milk'); await phone.keyboard.press('Enter'); await phone.waitForTimeout(80); await phone.keyboard.type('Rye');
    assert.ok(await phone.evaluate(() => !!document.activeElement.closest('.cm-content')), 'focus must stay in the note');
    assert.equal(await source(phone), '- [ ] Milk\n- [ ] Rye');
    await bar.getByRole('button', { name: 'Indent' }).tap();
    assert.equal(await source(phone), '- [ ] Milk\n    - [ ] Rye');
    await phone.screenshot({ path: `${OUT}/phone-toolbar.png` });
    await bar.getByRole('button', { name: 'Hide keyboard' }).tap();
    await phone.getByRole('navigation', { name: 'Main' }).waitFor();
  });

  await test('phone: search, tabs, commands, and settings are reachable', async () => {
    await phone.getByRole('button', { name: 'Find a note' }).tap();
    await phone.getByPlaceholder('Find or create a note').fill('Shared');
    await phone.locator('.picker-row', { hasText: 'Shared' }).first().tap();
    await phone.locator('.phone-title', { hasText: 'Shared' }).waitFor();
    await phone.getByRole('button', { name: /Open tabs/ }).tap();
    await phone.getByRole('heading', { name: 'Open tabs' }).waitFor();
    await phone.getByRole('button', { name: 'New tab' }).tap();
    await phone.getByRole('button', { name: 'Open files' }).tap();
    await phone.getByRole('button', { name: 'Settings' }).tap();
    await phone.waitForTimeout(250);
    await phone.screenshot({ path: `${OUT}/phone-settings.png` });
    await phone.getByRole('button', { name: 'Close' }).tap();
    await phone.getByRole('button', { name: 'Open files' }).tap();
    await phone.getByRole('button', { name: 'Lock vault' }).tap();
    await phone.getByRole('heading', { name: 'Unlock your vault' }).waitFor();
  });

  await test('shows no errors in the console', async () => assert.deepEqual(phone.problems, []));
  await phone.context().close();
  return results;
}
