import assert from 'node:assert/strict';
import { createVault, makeNote, newPage, openNote, paste, saved, source, suite, unlock, until, useStarterTemplate, OUT } from './harness.mjs';

export const name = 'Data views';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  const title = page.locator('.pane.is-focused textarea.note-title');
  const view = page.locator('.pane.is-focused .data-view');
  const prop = (label) => page.locator('.pane.is-focused .property').filter({ has: page.locator(`.property-name[value="${label}"]`) });

  await test('the parent lists its children with their first lines, and nothing that only links to it', async () => {
    await useStarterTemplate(page);
    await page.keyboard.press('Escape');
    await makeNote(page, 'Physics', '', 'The study of nature.');
    await makeNote(page, 'Light', 'Physics', 'Light is a wave, and also a **particle**.');
    await makeNote(page, 'Sound', 'Physics', 'Sound needs air.');
    await makeNote(page, 'Mentions');
    await paste(page, 'Something about [[Physics]] here.');
    await openNote(page, 'Physics');
    await until(async () => (await view.locator('.data-view-title').allInnerTexts()).join() === 'Light,Sound', 'both children are listed');
    await view.locator('strong', { hasText: 'particle' }).waitFor();
    assert.equal(await view.getByText('Something about').count(), 0);
    // The heading keeps its colour while its HTML is hidden.
    const heading = page.locator('.pane.is-focused .cm-line.lp-h3 span[style*="color"]');
    assert.equal((await heading.innerText()).trim(), '↓ Sub-Content ↓');
    assert.equal(await heading.evaluate((h) => getComputedStyle(h).color), 'rgb(9, 177, 219)');
    assert.equal(await page.locator('.pane.is-focused .cm-content').getByText('<span').count(), 0);
    await page.screenshot({ path: `${OUT}/templates-children.png` });
    await page.keyboard.press('ControlOrMeta+e');
    await page.locator('.reading .data-view-title', { hasText: 'Sound' }).waitFor();
    await page.keyboard.press('ControlOrMeta+e');
  });

  await test('a click on a child opens it, and a click beside it does not open the code', async () => {
    await view.getByText('Sound needs air.').click();
    assert.equal(await page.locator('.pane.is-focused .cm-content').getByText('```sub-content').count(), 0);
    await view.locator('.data-view-title', { hasText: 'Sound' }).click();
    await until(async () => (await title.inputValue()) === 'Sound', 'the child opens');
  });

  await test('renaming the parent keeps its children, and its title property follows', async () => {
    await openNote(page, 'Physics');
    await title.fill('Natural science'); await title.press('Enter');
    await until(async () => (await source(page)).includes('\ntitle: Natural science\n'), 'the title property follows');
    await until(async () => (await view.locator('.data-view-title').count()) === 2, 'the children stay');
    await openNote(page, 'Light');
    assert.match(await source(page), /- "\[\[Natural science\]\]"/);
  });

  await test('a parent can be added and removed in the properties', async () => {
    await openNote(page, 'Mentions');
    const box = prop('Parents').getByLabel('Add to Parents');
    await box.fill('light'); await box.press('Enter');
    await prop('Parents').locator('.chip', { hasText: 'Light' }).waitFor();
    assert.match(await source(page), /Parents:\s*\[?\s*(- )?"\[\[Light\]\]"/);
    await openNote(page, 'Light');
    await view.locator('.data-view-title', { hasText: 'Mentions' }).waitFor();
    await openNote(page, 'Mentions');
    await prop('Parents').getByLabel('Remove [[Light]]').click();
    await openNote(page, 'Light');
    await view.getByText('appear here').waitFor();
  });

  await test('a phone lists them the same way', async () => {
    await saved(page); await page.waitForTimeout(1200); await saved(page);
    const phone = state.page = await newPage(browser, { viewport: { width: 393, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
    await phone.goto(url); await unlock(phone);
    await phone.keyboard.press('ControlOrMeta+o');
    await phone.getByPlaceholder('Find or create a note').fill('Natural science');
    await phone.locator('.picker-row.is-active', { hasText: 'Natural science' }).tap();
    await phone.locator('.data-view-title', { hasText: 'Light' }).waitFor();
    await phone.screenshot({ path: `${OUT}/templates-phone.png` });
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing is wider than the screen');
    await phone.locator('.data-view-title', { hasText: 'Light' }).tap();
    await phone.locator('.phone-title', { hasText: 'Light' }).waitFor();
    assert.deepEqual(phone.problems, []);
    await phone.context().close();
    state.page = page;
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
