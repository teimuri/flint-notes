import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate';
import { createVault, newPage, openNote, saved, source, suite, unlock, until, writeNote, OUT } from './harness.mjs';

export const name = 'Panes, graph, Trash, import, and export';
export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  const left = page.locator('.side.is-left');
  const right = page.locator('.side.is-right');
  const row = (text) => left.locator('.tree-row', { hasText: text });
  const runCommand = async (text) => { await page.keyboard.press('ControlOrMeta+p'); await page.getByPlaceholder('Type a command').fill(text); await page.keyboard.press('Enter'); };

  // A small vault to work with: linked notes, one of them in a folder.
  await writeNote(page, 'Hermes', '# Orbit\nFast planet.');
  await writeNote(page, 'Market', 'Buy turnips.');
  await writeNote(page, 'Planets', 'First is [[Hermes]]. ![[Hermes]]');
  for (let i = 0; i < 8; i++) await writeNote(page, `Star ${i}`, `[[Planets]] [[Star ${(i + 1) % 8}]]`);
  await writeNote(page, 'Sun', '---\naliases: [Sol]\n---\nStar.');
  await runCommand('Move this note'); await page.getByPlaceholder('Choose a folder').fill('Space'); await page.keyboard.press('Enter');

  await test('the outline follows headings and jumps to them', async () => {
    await writeNote(page, 'Long', `# Top\n${'text\n\n'.repeat(80)}## Bottom part\nend`);
    await right.getByRole('tab', { name: 'Outline' }).click();
    await right.getByRole('button', { name: 'Bottom part' }).click();
    await until(() => page.locator('.lp-h2', { hasText: 'Bottom part' }).first().evaluate((el) => { const r = el.getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; }), 'the heading scrolls into view');
  });

  await test('tabs and split panes work, and survive a reload', async () => {
    await page.keyboard.press('ControlOrMeta+\\');
    await until(async () => (await page.locator('.pane').count()) === 2, 'two panes side by side');
    await page.keyboard.press('ControlOrMeta+Shift+\\');
    await until(async () => (await page.locator('.pane').count()) === 3, 'a third pane below');
    await openNote(page, 'Hermes');
    await page.locator('.pane.is-focused .tab.is-active', { hasText: 'Hermes' }).waitFor();
    await page.keyboard.press('Alt+Enter');
    await openNote(page, 'Market');
    assert.equal(await page.locator('.pane.is-focused .tab').count(), 2);
    await saved(page);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/splits.png` });
    await page.reload();
    await unlock(page);
    await until(async () => (await page.locator('.pane').count()) === 3, 'the panes return');
    await page.locator('.pane.is-focused .tab.is-active', { hasText: 'Market' }).waitFor();
    for (let i = 0; i < 8 && (await page.locator('.pane').count()) > 1; i++) { await page.keyboard.press('Alt+w'); await page.waitForTimeout(60); }
    assert.equal(await page.locator('.pane').count(), 1);
  });

  await test('two panes on the same note stay in step', async () => {
    await openNote(page, 'Market');
    await page.keyboard.press('ControlOrMeta+\\');
    await until(async () => (await page.locator('.cm-content').count()) === 2, 'two editors');
    await page.locator('.cm-content').last().click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Eggs too.');
    await until(async () => (await page.locator('.cm-content').first().innerText()).includes('Eggs too.'), 'the other pane follows');
    await page.keyboard.press('Alt+w');
  });

  await test('the global and local graphs show the links', async () => {
    await page.keyboard.press('Alt+g');
    const canvas = page.locator('.graph canvas').first();
    await until(async () => /Graph with \d+/.test(await canvas.getAttribute('aria-label') ?? ''), 'the graph describes itself');
    const count = Number(/(\d+)/.exec(await canvas.getAttribute('aria-label'))[1]);
    assert.ok(count >= 10, `only ${count} notes in the graph`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${OUT}/graph.png` });
    await openNote(page, 'Hermes');
    await right.getByRole('tab', { name: 'Local graph' }).click();
    await until(async () => /Graph with 2 /.test(await right.locator('.graph canvas').getAttribute('aria-label') ?? ''), 'the local graph shows the note and its neighbour');
  });

  await test('pins, trashes, restores, and deletes', async () => {
    await openNote(page, 'Long');
    await runCommand('Pin or unpin');
    await page.getByRole('button', { name: 'Pinned', exact: true }).click();
    await left.locator('.list-link', { hasText: 'Long' }).waitFor();
    await runCommand('Move this note to the Trash');
    await until(async () => (await left.locator('.list-link', { hasText: 'Long' }).count()) === 0, 'the note leaves the pinned list');
    await page.getByRole('button', { name: 'Trash', exact: true }).click();
    const item = page.locator('.trash-list li', { hasText: 'Long' });
    assert.match(await item.innerText(), /30 days left/);
    await item.getByRole('button', { name: 'Restore' }).click();
    await page.keyboard.press('Escape');
    await openNote(page, 'Long');
    await runCommand('Move this note to the Trash');
    await saved(page);
    await page.getByRole('button', { name: 'Trash', exact: true }).click();
    await item.getByRole('button', { name: /Delete Long forever/ }).click();
    await page.getByRole('button', { name: 'Delete forever' }).click();
    await page.getByText('The Trash is empty.').waitFor();
    await page.keyboard.press('Escape');
  });

  let archive;
  await test('exports a standard .zip', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), runCommand('Export the vault')]);
    archive = unzipSync(readFileSync(await download.path()));
    const files = Object.keys(archive);
    assert.ok(files.includes('Hermes.md') && files.includes('Space/Sun.md'), files.join(', '));
    assert.equal(strFromU8(archive['Space/Sun.md']), '---\naliases: [Sol]\n---\nStar.');
  });

  await test('imports a .zip with folders, links, and images', async () => {
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const zip = zipSync({ 'Old vault/Trips/Rome.md': strToU8('Saw the [[Forum]] ![[pic.png]]'), 'Old vault/Forum.md': strToU8('Ruins. #travel'), 'Old vault/files/pic.png': pixel, 'Old vault/.obsidian/app.json': strToU8('{}') });
    await runCommand('Import a folder');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose files' }).click()]);
    await chooser.setFiles({ name: 'old.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await page.getByText('Found 2 notes and 1 attachment').waitFor();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Added 2 notes and 1 attachment.').waitFor();
    await page.getByRole('button', { name: 'Done' }).click();
    await openNote(page, 'Rome');
    await until(() => page.locator('.cm-content .embed-image img').evaluate((i) => i.complete && i.naturalWidth === 1), 'the imported image shows');
    assert.match(await page.locator('.crumbs').first().innerText(), /Trips/);
  });

  await test('a folder dropped on the file list is imported into the folder under it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'flint-drop-')); const box = join(home, 'Field notes');
    for (const d of ['Stones', 'Many', '.obsidian']) mkdirSync(join(box, d), { recursive: true });
    writeFileSync(join(box, 'Rocks.md'), 'See [[Flintstone]].'); writeFileSync(join(box, 'Stones/Flintstone.md'), 'Sharp.'); writeFileSync(join(box, '.obsidian/app.json'), '{}'); writeFileSync(join(box, '.DS_Store'), 'x');
    for (let i = 0; i < 130; i++) writeFileSync(join(box, `Many/Sample ${i}.md`), `Sample number ${i}`); // more than a browser hands over at once
    const cdp = await page.context().newCDPSession(page);
    const drop = async (target, files) => {
      const b = await target.boundingBox(); const at = { x: b.x + b.width / 2, y: b.y + b.height / 2, data: { items: [], files, dragOperationsMask: 1 } };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at });
    };
    const row = (name) => page.locator('.side.is-left .tree-row', { hasText: name }).first();
    try {
      await runCommand('Show files');
      await drop(row('Trips'), [box]);
      await page.getByText('Found 132 notes and 0 attachments').waitFor();
      assert.equal(await page.getByLabel('Put them in folder').inputValue(), 'Trips');
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      await page.getByText('Added 132 notes').waitFor({ timeout: 20000 }); await page.getByRole('button', { name: 'Done' }).click();
      await openNote(page, 'Flintstone'); assert.match(await page.locator('.crumbs').first().innerText(), /Trips[\s\S]*Field notes[\s\S]*Stones/);
      // On a note, a folder is imported too, while a picture still goes into the note.
      writeFileSync(join(box, 'Later.md'), 'New.');
      await drop(page.locator('.pane.is-focused .cm-content'), [box]);
      await page.getByText('Found 133 notes').waitFor(); assert.equal(await page.getByLabel('Put them in folder').inputValue(), '');
      await page.keyboard.press('Escape');
      assert.equal(await source(page), 'Sharp.');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  await test('several files can be selected, then moved, dragged and deleted together', async () => {
    const file = (name) => left.locator('.tree-row').filter({ has: page.getByText(name, { exact: true }) });
    const chosen = async () => (await left.locator('.tree-row.is-selected').allInnerTexts()).map((t) => t.trim()).join();
    const bar = left.getByRole('toolbar', { name: 'Selected items' });
    const inSpace = async () => (await left.locator('.tree-row[aria-level="2"]').allInnerTexts()).map((t) => t.trim()).join();
    await left.getByRole('button', { name: 'Collapse all folders' }).click();
    await file('Star 1').click();
    await until(async () => /Star 1/.test(await page.locator('.crumbs').first().innerText()), 'a plain click still opens a note');
    const tabs = await page.locator('.tab').count();
    await file('Star 3').click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await chosen(), 'Star 1,Star 3');
    await file('Star 5').click({ modifiers: ['Shift'] });
    assert.equal(await chosen(), 'Star 3,Star 4,Star 5');
    await file('Star 4').click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await chosen(), 'Star 3,Star 5');
    assert.equal(await page.locator('.tab').count(), tabs, 'selecting opens nothing');
    await bar.getByText('2 selected').waitFor();
    await page.screenshot({ path: `${OUT}/selection.png` });
    await page.keyboard.press('Escape');
    assert.equal(await chosen(), ''); assert.equal(await bar.count(), 0);
    // Move with the menu, then take it back.
    await file('Star 3').click({ modifiers: ['ControlOrMeta'] }); await file('Star 1').click({ modifiers: ['ControlOrMeta'] });
    await file('Star 5').click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await chosen(), 'Star 3,Star 5');
    await file('Star 5').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move 2 items to…' }).click();
    await page.getByPlaceholder('Choose a folder').fill('Space'); await page.keyboard.press('Enter');
    await page.getByText('Moved 2 items to "Space"').waitFor();
    assert.equal(await bar.count(), 0);
    await file('Space').click();
    await until(async () => (await inSpace()) === 'Star 3,Star 5,Sun', 'both are in the folder');
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await until(async () => (await inSpace()) === 'Sun', 'both are back');
    // Drag two of them onto the folder.
    await file('Star 5').click({ modifiers: ['ControlOrMeta'] }); await file('Star 6').click({ modifiers: ['ControlOrMeta'] });
    if ((await chosen()).includes('Star 1')) await file('Star 1').click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await chosen(), 'Star 5,Star 6');
    await file('Star 6').dragTo(file('Space'));
    await until(async () => (await inSpace()) === 'Star 5,Star 6,Sun', 'both were dragged');
    // Delete with the keyboard, then take it back.
    await file('Star 5').click({ modifiers: ['ControlOrMeta'] }); await file('Star 6').click({ modifiers: ['Shift'] });
    if ((await chosen()).includes('Star 1')) await file('Star 1').click({ modifiers: ['ControlOrMeta'] });
    await page.keyboard.press('Delete');
    await page.getByText('Moved 2 items to the Trash').waitFor();
    await until(async () => (await inSpace()) === 'Sun', 'both are gone');
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await until(async () => (await inSpace()) === 'Star 5,Star 6,Sun', 'both are restored');
    // Without a keyboard: "Select" in the menu, then plain clicks.
    await file('Star 5').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
    await file('Star 6').click();
    assert.equal(await chosen(), 'Star 5,Star 6');
    await bar.getByRole('button', { name: 'Clear the selection' }).click();
    assert.equal(await chosen(), '');
  });

  await test('settings change the look and report storage', async () => {
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Appearance' }).click();
    await page.getByLabel('Theme').selectOption('light');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    await page.getByRole('button', { name: 'Storage' }).click();
    await page.getByRole('meter', { name: 'Main database' }).waitFor();
    assert.equal(await page.getByRole('meter', { name: /^Storage \d/ }).count(), process.env.FLINT_TEST_R2 ? 0 : 9);
    assert.equal(await page.getByRole('meter', { name: 'R2 (in use now)' }).count(), process.env.FLINT_TEST_R2 ? 1 : 0);
    await page.screenshot({ path: `${OUT}/storage-light.png` });
    await page.keyboard.press('Escape');
    await openNote(page, 'Planets');
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/light.png` });
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
