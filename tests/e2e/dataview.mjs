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

  await test('a click on a child opens it, and the code opens with its button, a click beside the links, or the arrow keys', async () => {
    const code = page.locator('.pane.is-focused .cm-content').getByText('```sub-content');
    const heading = page.locator('.pane.is-focused .cm-line.lp-h3');
    const closed = () => until(async () => (await code.count()) === 0, 'the code is hidden again');
    assert.equal(await code.count(), 0);
    await view.hover();
    await page.locator('.pane.is-focused .lp-edit-code').click();
    await code.waitFor();
    assert.equal(await page.locator('.pane.is-focused .lp-edit-code').count(), 0);
    await heading.click(); await closed();
    await view.getByText('Sound needs air.').click();
    await code.waitFor();
    await heading.click(); await closed();
    await page.keyboard.press('ArrowDown');
    await code.waitFor();
    await heading.click(); await closed();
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

  await test('the list of all notes that link here works too, and its code can be changed', async () => {
    await makeNote(page, 'Older');
    await paste(page, '# Linked\n```dataviewjs\nfor (let p of dv.pages("[[]]")) {\n    dv.header(3, p.file.link);\n    let text = await dv.io.load(p.file.path);\n    dv.paragraph(text.slice(0, 3));\n}\n```\n');
    await makeNote(page, 'Source');
    await paste(page, 'Points at [[Older]].');
    await openNote(page, 'Older');
    await view.locator('.data-view-title', { hasText: 'Source' }).waitFor();
    assert.equal(await page.locator('.pane.is-focused .cm-content').getByText('dv.pages').count(), 0);
    await view.first().hover();
    await page.locator('.pane.is-focused .lp-edit-code').first().click();
    await page.locator('.pane.is-focused .cm-content').getByText('dv.pages').waitFor();
    await page.keyboard.type('// mine ');
    await until(async () => (await source(page)).includes('```dataviewjs\n// mine for (let p'), 'typing starts at the first line of code');
  });

  await test('a property with one link shows the link, and its text only while it is edited', async () => {
    await makeNote(page, 'Single');
    await page.keyboard.press('ControlOrMeta+a');
    await paste(page, '---\nPart of: "[[Older]]"\n---\nText.');
    const row = prop('Part of');
    await row.locator('.chip', { hasText: 'Older' }).waitFor();
    assert.equal(await row.locator('.property-value input').count(), 0);
    await page.screenshot({ path: `${OUT}/property-link.png` });
    await row.getByLabel('Edit Part of').click();
    await row.locator('.property-value input').fill('[[Source|the source]]'); await page.keyboard.press('Enter');
    await row.locator('.chip', { hasText: 'the source' }).waitFor();
    assert.match(await source(page), /Part of: "\[\[Source\|the source\]\]"/);
    await row.locator('.chip .is-link').click();
    await until(async () => (await title.inputValue()) === 'Source', 'the link opens');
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
