import assert from 'node:assert/strict';
import { createVault, newPage, openNote, source, suite, until, writeNote, OUT } from './harness.mjs';

export const name = 'Links, search, and templates';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  const left = page.locator('.side.is-left');
  const right = page.locator('.side.is-right');
  const row = (text) => left.locator('.tree-row', { hasText: text });
  const runCommand = async (text) => { await page.keyboard.press('ControlOrMeta+p'); await page.getByPlaceholder('Type a command').fill(text); await page.keyboard.press('Enter'); };

  await test('renaming a note updates every link to it', async () => {
    await writeNote(page, 'Mercury', '# Orbit\nFast planet.');
    await writeNote(page, 'Planets', 'First is [[Mercury]], then [[Mercury|the small one]], see [[Mercury#Orbit]] and ![[Mercury]].');
    await openNote(page, 'Mercury');
    await page.keyboard.press('F2');
    const title = page.locator('textarea.note-title');
    await until(() => title.evaluate((t) => t === document.activeElement), 'the title is ready to edit');
    await title.fill('Hermes'); await title.press('Enter');
    await openNote(page, 'Planets');
    assert.equal(await source(page), 'First is [[Hermes]], then [[Hermes|the small one]], see [[Hermes#Orbit]] and ![[Hermes]].');
  });

  await test('backlinks and outgoing links show their context', async () => {
    await right.getByRole('tab', { name: 'Outgoing links' }).click();
    await right.locator('.result-title', { hasText: 'Hermes' }).first().waitFor();
    await openNote(page, 'Hermes');
    await right.getByRole('tab', { name: 'Backlinks' }).click();
    await right.locator('.snippet', { hasText: 'First is' }).first().waitFor();
    await right.locator('.result-title', { hasText: 'Planets' }).first().click();
    await page.locator('.tab.is-active', { hasText: 'Planets' }).waitFor();
  });

  await test('aliases resolve, and links to new notes create them', async () => {
    await writeNote(page, 'Sun', '---\naliases: [Sol]\n---\nStar.');
    await writeNote(page, 'Sky', '[[Sol]] and [[Moon base]]');
    await page.locator('textarea.note-title').click();
    await page.locator('.cm-content .lp-link', { hasText: 'Sol' }).click();
    await page.locator('.tab.is-active', { hasText: 'Sun' }).waitFor();
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft');
    await page.locator('.tab.is-active', { hasText: 'Sky' }).waitFor();
    await page.locator('.cm-content .lp-link', { hasText: 'Moon base' }).click();
    await page.locator('.tab.is-active', { hasText: 'Moon base' }).waitFor();
  });

  await test('folders nest, and notes can be dragged into them', async () => {
    await left.getByRole('button', { name: 'New folder' }).click();
    await left.locator('input.tree-rename').fill('Space'); await page.keyboard.press('Enter');
    await row('Space').waitFor();
    await row('Sun').dragTo(row('Space'));
    await openNote(page, 'Sun');
    await until(async () => /Space/.test(await page.locator('.crumbs').first().innerText()), 'the note is inside the folder');
  });

  await test('searches text, tags, and paths, and jumps to the match', async () => {
    await writeNote(page, 'Recipe', '#food/soup\n\nBoil the turnips slowly.\n');
    await writeNote(page, 'Market', '#food\n\nBuy turnips and bread.\n');
    await page.keyboard.press('ControlOrMeta+Shift+f');
    const box = left.getByLabel('Search all notes');
    const titles = async () => (await left.locator('.result-title').allInnerTexts()).map((t) => t.trim()).sort();
    await box.fill('turnips');
    await until(async () => (await titles()).join() === 'Market,Recipe', 'both notes match');
    await box.fill('turnips tag:food/soup');
    await until(async () => (await titles()).join() === 'Recipe', 'the nested tag narrows it');
    await box.fill('tag:food');
    await until(async () => (await titles()).join() === 'Market,Recipe', 'a parent tag includes its children');
    await box.fill('path:Space star');
    await until(async () => (await titles()).join() === 'Sun', 'the path filter works');
    await box.fill('"turnips slowly"');
    await left.locator('.snippet', { hasText: 'slowly' }).first().click();
    await page.locator('.tab.is-active', { hasText: 'Recipe' }).waitFor();
    await page.screenshot({ path: `${OUT}/search.png` });
  });

  await test('the tag explorer nests tags and opens a search', async () => {
    await page.getByRole('button', { name: 'Tags', exact: true }).click();
    await left.locator('.tag-row', { hasText: 'soup' }).locator('.tag-name').click();
    await until(async () => (await left.locator('.result-title').allInnerTexts()).join().trim() === 'Recipe', 'the tag search runs');
  });

  await test('daily notes and templates fill in their fields', async () => {
    await writeNote(page, 'Meeting', 'Title: {{title}}\nDay: {{date}}\nYear: {{date:YYYY}}\nAt: {{time}}');
    await runCommand('Move this note'); await page.getByPlaceholder('Choose a folder').fill('Templates'); await page.keyboard.press('Enter');
    await page.keyboard.press('Alt+d');
    const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    await page.locator('.tab.is-active', { hasText: today }).waitFor();
    await page.keyboard.press('Alt+t');
    await page.locator('.picker-row', { hasText: 'Meeting' }).click();
    await until(async () => new RegExp(`Title: ${today}\\nDay: ${today}\\nYear: ${today.slice(0, 4)}\\nAt: \\d\\d:\\d\\d`).test(await source(page)), 'the template is filled in');
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
