import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { askForNote, createVault, fileSettings, makeNote, newPage, noteTemplate, openNote, paste, source, suite, until, useStarterTemplate, writeNote, OUT } from './harness.mjs';

export const name = 'Templates';
/** Another Obsidian template can be tried with TEMPLATE=path. It has to list notes by "Parents". */
const OBSIDIAN = process.env.TEMPLATE ?? 'tests/fixtures/obsidian-template.md';

export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  const title = page.locator('.pane.is-focused textarea.note-title');
  const view = page.locator('.pane.is-focused .data-view');
  const prop = (label) => page.locator('.pane.is-focused .property').filter({ has: page.locator(`.property-name[value="${label}"]`) });
  const nameBox = page.getByLabel('Name of the new note');
  const parentBox = page.locator('.dialog [role=combobox]');
  const files = () => page.locator('.side.is-left .tree-row').allInnerTexts();
  const runCommand = async (text) => { await page.keyboard.press('ControlOrMeta+p'); await page.getByPlaceholder('Type a command').fill(text); await page.keyboard.press('Enter'); };
  const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });

  await test('nothing changes for people who do not use it', async () => {
    await writeNote(page, 'Older', 'Written before.');
    assert.equal(await source(page), 'Written before.');
  });

  await test('one button in Settings sets it up', async () => {
    await useStarterTemplate(page);
    await page.screenshot({ path: `${OUT}/templates-settings.png` });
    await page.keyboard.press('Escape');
  });

  await test('a new note asks for its name and parent, and starts with its properties', async () => {
    await makeNote(page, 'Physics');
    assert.equal(await source(page), `---\ntitle: Physics\nCreation Date: ${today}\naffiliation:\nParents: []\ntags:\n---\n\n\n### <span style="color: #09b1db;">↓ Sub-Content ↓</span>\n\`\`\`sub-content\n\`\`\`\n`);
    await view.getByText('Notes with this one under "Parents" appear here.').waitFor();
    await page.keyboard.type('The study of nature.');
    await until(async () => (await source(page)).includes('\n---\nThe study of nature.\n\n### '), 'typing goes above the list');
    await askForNote(page);
    await page.keyboard.type('Light'); await page.keyboard.press('Enter'); await page.keyboard.type('phy');
    await page.locator('.picker-row.is-active', { hasText: 'Physics' }).waitFor();
    await page.screenshot({ path: `${OUT}/templates-ask.png` });
    await page.keyboard.press('Enter');
    await until(async () => (await title.inputValue()) === 'Light', 'the note opens');
    assert.match(await source(page), /\nParents:\n {2}- "\[\[Physics\]\]"\n/);
    await prop('Parents').locator('.chip', { hasText: 'Physics' }).waitFor();
    await page.keyboard.type('Light is a wave, and also a **particle**.');
  });

  await test('closing the question makes no note, and an empty name becomes the date', async () => {
    const before = (await files()).length;
    await askForNote(page); await page.keyboard.press('Escape');
    await page.locator('.dialog').waitFor({ state: 'detached' });
    assert.equal((await files()).length, before);
    await askForNote(page); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await until(async () => (await title.inputValue()) === today, 'the note is named after the day');
  });

  await test('a link to a new note asks for the parent only, and offers this note first', async () => {
    await makeNote(page, 'Optics');
    await paste(page, 'Ideas for [[Lenses]]');
    await title.click();
    await page.locator('.cm-content .lp-link', { hasText: 'Lenses' }).click();
    await parentBox.waitFor();
    assert.equal(await nameBox.count(), 0);
    assert.match(await page.locator('.picker-row').nth(1).innerText(), /Optics/);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await until(async () => (await title.inputValue()) === 'Lenses', 'the linked note opens');
    assert.match(await source(page), /title: Lenses\n[\s\S]*- "\[\[Optics\]\]"/);
  });

  await test('an Obsidian template works as it is, plugins and all', async () => {
    await runCommand('Import a folder');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose files' }).click();
    await (await chooser).setFiles(OBSIDIAN);
    await page.getByLabel('Put them in folder').fill('Templates');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await fileSettings(page);
    const setting = noteTemplate(page);
    await setting.fill(basename(OBSIDIAN, '.md')); await setting.press('Enter');
    await page.keyboard.press('Escape');
    await makeNote(page, 'Chemistry');
    await makeNote(page, 'Acids', 'Chemistry', 'Sour things.');
    const text = await source(page);
    assert.ok(text.startsWith(`---\ntitle: Acids\nCreation Date: ${today}\n`), text.slice(0, 200));
    assert.match(text, /\n - "\[\[Chemistry\]\]"\ntags:\n---\n/);
    assert.ok(!text.includes('<%') && text.includes('```dataviewjs'));
    await openNote(page, 'Chemistry');
    await view.locator('.data-view-title', { hasText: 'Acids' }).waitFor();
    await view.getByText('Sour things.').waitFor();
    assert.equal(await page.locator('.pane.is-focused .cm-content').getByText('dv.pages').count(), 0);
    await page.screenshot({ path: `${OUT}/templates-obsidian.png` });
  });

  await test('inserting the template into an untitled note asks the same', async () => {
    await runCommand('Move this note'); // leaves the note where it is, and checks the pickers still work
    const folders = page.getByPlaceholder('Choose a folder'); await folders.waitFor();
    await page.keyboard.press('Escape'); await folders.waitFor({ state: 'detached' });
    await fileSettings(page);
    const setting = noteTemplate(page);
    await setting.fill(''); await setting.press('Enter');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+Alt+n');
    await until(async () => /^Untitled/.test(await title.inputValue()), 'an empty note opens');
    await page.keyboard.press('Alt+t');
    await page.locator('.picker-row', { hasText: 'Note template' }).click();
    await nameBox.waitFor();
    await page.keyboard.type('Bases'); await page.keyboard.press('Enter'); await page.keyboard.type('Chem'); await page.keyboard.press('Enter');
    await until(async () => (await title.inputValue()) === 'Bases', 'the note gets its name');
    await until(async () => /title: Bases\n[\s\S]*\[\[Chemistry\]\]/.test(await source(page)), 'the template is filled in');
  });

  await test('works while the template itself is open, and keeps a choice when Settings closes with Escape', async () => {
    await openNote(page, 'Note template');
    await page.keyboard.press('ControlOrMeta+a'); await paste(page, readFileSync(OBSIDIAN, 'utf8'));
    await fileSettings(page); await noteTemplate(page).fill('Nothing'); await noteTemplate(page).press('Enter');
    await page.getByText('there is no note called "Nothing"').waitFor();
    await noteTemplate(page).fill('Note template'); await page.keyboard.press('Escape');
    await page.locator('.dialog-settings').waitFor({ state: 'detached' });
    await fileSettings(page); assert.equal(await noteTemplate(page).inputValue(), 'Note template');
    await page.getByText('Flint asks for a name and a parent first.').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await title.inputValue(), 'Note template');
    await makeNote(page, 'Salts', 'Chemistry');
    assert.match(await source(page), /title: Salts\n[\s\S]*\[\[Chemistry\]\]/);
    assert.ok(!(await source(page)).includes('<%'));
    // It belongs with the other notes, not among the templates.
    const level = (name) => page.locator('.side.is-left .tree-row', { hasText: name }).first().evaluate((r) => r.getBoundingClientRect().left + parseFloat(getComputedStyle(r).paddingLeft));
    assert.equal(await level('Salts'), await level('Chemistry'));
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
