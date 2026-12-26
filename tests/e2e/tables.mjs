import assert from 'node:assert/strict';
import { OUT, createVault, newPage, openNote, saved, source, suite, unlock, until, writeNote } from './harness.mjs';

export const name = 'Tables';
const PAPERS = '| Year | Name | Links | Idea |\n| ---- | ---- | ----- | ---- |\n| 2021 | Reasoner | [Drive](https://example.com/a), [Git](https://example.com/b) | Learns rules.<br><br>Then uses them. |\n| 2020 | Comet | [Drive](https://example.com/c) | '
  + `${'A long idea about rivers and bridges. '.repeat(6).trim()} |\n| 2026 | Lantern |  | **Bold** claim. |`;

/** What a spreadsheet puts on the clipboard. */
const pasteCells = (page, html, text = '') => page.evaluate(([h, t]) => {
  const data = new DataTransfer(); if (h) data.setData('text/html', h); data.setData('text/plain', t);
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, [html, text]);

export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  await createVault(page, url);
  const pane = page.locator('.pane.is-focused');
  const cell = (row, column) => pane.locator('.lp-table tr').nth(row).locator('td, th').nth(column);
  const open = () => pane.locator('.table-cell-editor');
  const rows = async () => (await source(page)).split('\n').filter((l) => l.startsWith('|')).map((l) => l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()));
  const column = async (c) => (await rows()).filter((_, i) => i !== 1).map((r) => r[c]).join();
  const pick = (label) => page.getByRole('menuitem', { name: label, exact: true }).click();
  const key = (k) => page.keyboard.press(k);

  await test('a click opens one cell, and typing goes into the note while the table stays drawn', async () => {
    await writeNote(page, 'Papers', `Papers I read.\n\n${PAPERS}\n\nEnd.\n`);
    await cell(1, 1).click();
    await open().waitFor();
    await key('End'); await page.keyboard.type(' with *rules*');
    assert.equal((await rows())[2][1], 'Reasoner with *rules*');
    assert.equal(await pane.locator('.lp-table').count(), 1);
    await key('Tab'); // the links show their address only here
    await until(async () => (await open().innerText()).includes('https://example.com/b'), 'the next cell opens');
    await key('Tab');
    await key('ControlOrMeta+End'); await key('Shift+Enter'); await page.keyboard.type('One | two');
    assert.equal((await rows())[2][3], 'Learns rules.<br><br>Then uses them.<br>One \\| two');
    await page.screenshot({ path: `${OUT}/table-edit.png` });
    await key('Escape');
    assert.equal(await open().count(), 0);
    await cell(1, 1).locator('em', { hasText: 'rules' }).waitFor();
    await page.keyboard.type('After');
    assert.match(await source(page), /\|\n\nAfter\nEnd\.|\|\n\nAfter\n\nEnd\./);
    for (let i = 0; i < 12 && (await source(page)) !== `Papers I read.\n\n${PAPERS}\n\nEnd.\n`; i++) { await key('ControlOrMeta+z'); await page.waitForTimeout(30); }
    assert.equal(await source(page), `Papers I read.\n\n${PAPERS}\n\nEnd.\n`, 'undo brings the text back exactly');
    await until(async () => (await cell(1, 1).innerText()).trim() === 'Reasoner', 'undo shows in the table');
  });

  await test('the arrow keys, Tab and Enter move through the table and out of it', async () => {
    await page.locator('.cm-line', { hasText: 'Papers I read.' }).click();
    await key('ArrowDown'); await key('ArrowDown');
    const where = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
    assert.equal(await where(), 'Heading of column 1');
    await key('ArrowDown'); assert.equal(await where(), 'Year, row 1');
    await key('End'); await key('ArrowRight'); assert.equal(await where(), 'Name, row 1');
    await key('ArrowLeft'); assert.equal(await where(), 'Year, row 1');
    await key('Enter'); await key('Enter'); assert.equal(await where(), 'Year, row 3');
    await key('Enter'); assert.equal(await where(), 'Year, row 4');
    assert.equal((await rows()).length, 6);
    await key('Enter'); // an empty last row goes away again
    assert.equal((await rows()).length, 5);
    assert.equal(await where(), 'Note text');
    await key('ArrowUp'); assert.equal(await where(), 'Year, row 3');
    await key('Shift+Tab'); assert.equal(await where(), 'Idea, row 2');
    await key('Escape');
  });

  await test('columns can be sorted, added, moved and deleted', async () => {
    await cell(0, 0).hover();
    await pane.getByRole('button', { name: 'Sort by this column' }).click();
    await until(async () => (await column(0)) === 'Year,2020,2021,2026', 'sorted by year');
    await cell(0, 0).hover(); await pane.getByRole('button', { name: 'Sort by this column' }).click();
    await until(async () => (await column(0)) === 'Year,2026,2021,2020', 'and the other way round');
    await cell(1, 1).hover(); await pane.getByRole('button', { name: 'Column options' }).click();
    await pick('Insert column right');
    await until(async () => (await column(2)) === ',,,', 'a new column'); await page.keyboard.type('Venue');
    assert.equal(await column(2), 'Venue,,,');
    await key('Escape');
    await cell(2, 2).click({ button: 'right' }); await pick('Move column left');
    assert.equal((await rows())[0].join(), 'Year,Venue,Name,Links,Idea');
    await cell(2, 1).click({ button: 'right' }); await pick('Delete column');
    assert.equal((await rows())[0].join(), 'Year,Name,Links,Idea');
  });

  await test('rows can be added, moved and deleted', async () => {
    await cell(2, 0).hover(); await pane.getByRole('button', { name: 'Row options' }).click(); await pick('Move row up');
    assert.equal(await column(0), 'Year,2021,2026,2020');
    await cell(3, 0).click({ button: 'right' }); await pick('Insert row above'); await page.keyboard.type('2025');
    assert.equal(await column(0), 'Year,2021,2026,2025,2020');
    await key('Escape');
    await cell(3, 0).click({ button: 'right' }); await pick('Delete row');
    assert.equal(await column(0), 'Year,2021,2026,2020');
    await cell(2, 0).hover();
    const [plus, grid] = [await pane.getByRole('button', { name: 'Add a row' }).boundingBox(), await pane.locator('.lp-table table').boundingBox()];
    assert.ok(plus.y >= grid.y + grid.height, 'the button is below the table');
    await pane.getByRole('button', { name: 'Add a row' }).click(); await page.keyboard.type('2027');
    assert.equal(await column(0), 'Year,2021,2026,2020,2027');
    await key('Escape');
  });

  await test('links and notes work in a cell', async () => {
    await cell(3, 1).click(); await key('End'); await page.keyboard.type(' [[Welc');
    await page.locator('.cm-tooltip-autocomplete li', { hasText: 'Welcome' }).first().waitFor(); await page.waitForTimeout(120); await key('Enter');
    assert.equal((await rows())[4][1], 'Comet [[Welcome]]');
    await key('ControlOrMeta+a'); await key('ControlOrMeta+b');
    assert.equal((await rows())[4][1], '**Comet [[Welcome]]**');
    await key('Escape');
    await cell(3, 1).locator('a').click();
    await until(async () => (await pane.locator('textarea.note-title').inputValue()) === 'Welcome', 'the link opens');
    await openNote(page, 'Papers');
  });

  await test('undo goes on in the note, a wide table stays scrolled, and a picture can be pasted into a cell', async () => {
    const before = await source(page);
    await cell(1, 0).click(); await key('ControlOrMeta+a'); await page.keyboard.type('1990'); await key('Escape');
    await cell(1, 3).click();
    await key('ControlOrMeta+z');
    await until(async () => (await source(page)) === before, 'the change in the other cell is undone');
    await until(() => page.evaluate(() => document.activeElement.getAttribute('aria-label') === 'Idea, row 1'), 'the open cell stays open');
    await key('Escape');
    await page.setViewportSize({ width: 900, height: 700 });
    const left = () => pane.locator('.lp-table .table-wrap').evaluate((w) => w.scrollLeft);
    await cell(1, 3).click(); await key('ControlOrMeta+End'); await page.keyboard.type('!');
    await pane.locator('.lp-table .table-wrap').evaluate((w) => { w.scrollLeft = 9999; });
    const was = await left();
    await key('Enter');
    assert.ok(was > 40 && Math.abs((await left()) - was) < 30, `scrolled ${was}, then ${await left()}`);
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8; canvas.getContext('2d').fillRect(0, 0, 8, 8);
      const data = new DataTransfer(); data.items.add(new File([await new Promise((r) => canvas.toBlob(r))], 'dot.png', { type: 'image/png' }));
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await until(async () => /!\[\[dot.*\]\]$/.test((await rows())[3][3]), 'the picture is in the cell');
    await key('Escape');
    await cell(2, 3).locator('img').waitFor();
    await page.setViewportSize({ width: 1360, height: 860 });
  });

  await test('dragging chooses several cells, to copy, clear, fill and delete', async () => {
    await writeNote(page, 'Block', 'Top\n\n| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | [five](https://example.com/5) | 6 |\n| 7 | 8 | 9 |\n\nEnd\n');
    const drag = async (from, to) => {
      const [a, b] = [await cell(...from).boundingBox(), await cell(...to).boundingBox()];
      await page.mouse.move(a.x + 8, a.y + 8); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2 + 8, (a.y + b.y) / 2 + 8); await page.mouse.move(b.x + 10, b.y + 10); await page.mouse.up();
    };
    const chosen = () => pane.locator('.is-chosen').allInnerTexts().then((x) => x.join());
    const clipboard = (type, cells) => page.evaluate(([t, given]) => {
      const data = new DataTransfer(); for (const [k, v] of Object.entries(given ?? {})) data.setData(k, v);
      document.activeElement.dispatchEvent(new ClipboardEvent(t, { clipboardData: data, bubbles: true, cancelable: true }));
      return { 'text/html': data.getData('text/html'), 'text/plain': data.getData('text/plain') };
    }, [type, cells]);
    const text = async () => (await rows()).filter((_, i) => i !== 1).map((r) => r.join()).join(' / ');
    await drag([1, 0], [2, 1]);
    assert.equal(await chosen(), '1,2,4,five'); assert.equal(await open().count(), 0);
    await page.screenshot({ path: `${OUT}/table-chosen.png` });
    const copied = await clipboard('copy');
    assert.equal(copied['text/plain'], '1\t2\n4\tfive'); assert.match(copied['text/html'], /<a href="https:\/\/example.com\/5">five<\/a>/);
    await key('Delete');
    assert.equal(await text(), 'a,b,c / ,,3 / ,,6 / 7,8,9'); assert.equal((await chosen()).replaceAll(/\s/g, ''), ',,,');
    await key('ControlOrMeta+z');
    assert.equal(await text(), 'a,b,c / 1,2,3 / 4,[five](https://example.com/5),6 / 7,8,9');
    // Pasted at the last cell, the table grows. The Markdown comes along.
    await cell(3, 2).click(); await open().waitFor(); await clipboard('paste', copied);
    await until(async () => (await text()) === 'a,b,c, / 1,2,3, / 4,[five](https://example.com/5),6, / 7,8,1,2 / ,,4,[five](https://example.com/5)', 'the copied cells are pasted');
    await key('Escape');
    // From the text of an open cell into another one, then on with the keyboard.
    await cell(1, 0).click(); await open().waitFor(); await drag([1, 0], [1, 1]);
    assert.equal(await chosen(), '1,2');
    await key('Shift+ArrowDown'); assert.equal(await chosen(), '1,2,4,five');
    await clipboard('paste', { 'text/plain': 'x' });
    assert.equal(await text(), 'a,b,c, / x,x,3, / x,x,6, / 7,8,1,2 / ,,4,[five](https://example.com/5)');
    await key('q'); await open().waitFor();
    await until(async () => (await rows())[2][0] === 'q', 'typing replaces the first cell');
    await key('Escape');
    await drag([2, 0], [3, 0]); await cell(3, 0).click({ button: 'right' }); await pick('Delete 2 rows');
    assert.equal(await text(), 'a,b,c, / q,x,3, / ,,4,[five](https://example.com/5)');
    await cell(1, 1).click(); await open().waitFor(); await key('Escape');
    await cell(0, 1).click(); await cell(0, 2).click({ modifiers: ['Shift'] }); await cell(0, 2).click({ button: 'right' }); await pick('Delete 2 columns');
    assert.equal(await text(), 'a, / q, / ,[five](https://example.com/5)');
    await drag([0, 0], [1, 0]); assert.equal(await chosen(), 'a,q');
    await page.locator('.cm-line', { hasText: 'Top' }).click(); assert.equal(await pane.locator('.is-chosen').count(), 0);
    await openNote(page, 'Papers');
  });

  await test('a right-click on empty space only moves the cursor, and offers what can be inserted', async () => {
    await writeNote(page, 'Menu', 'First line\n\nSecond line\n\n');
    const selection = () => page.evaluate(() => { const v = document.querySelector('.pane.is-focused .cm-content').cmTile.view; const m = v.state.selection.main; return [m.from, m.to]; });
    const line = (n) => pane.locator('.cm-line').nth(n);
    await line(1).click({ button: 'right', position: { x: 200, y: 8 } });
    await page.getByRole('menuitem', { name: 'Insert table' }).waitFor();
    assert.deepEqual(await selection(), [11, 11]); assert.equal(await page.evaluate(() => String(getSelection())), '');
    await page.screenshot({ path: `${OUT}/right-click.png` });
    await key('Escape');
    await line(0).click({ button: 'right', position: { x: 300, y: 8 } });
    await page.getByRole('menuitem', { name: 'Insert table' }).waitFor(); assert.deepEqual(await selection(), [10, 10]); await key('Escape');
    await line(1).click({ button: 'right', position: { x: 60, y: 8 } }); await page.getByRole('menuitem', { name: 'Paste' }).waitFor();
    for (let i = 0; i < 6; i++) await key('ArrowDown'); // the keyboard works in the menu
    await key('Enter');
    await until(async () => /^First line\n\n---\n+Second line/.test(await source(page)), 'the line is in place');
    await page.locator('.note-scroll').last().click({ button: 'right', position: { x: 300, y: 600 } }); await pick('Insert table');
    await open().waitFor(); await page.keyboard.type('Name');
    assert.match(await source(page), /Second line\n+\| Name/);
    await key('Escape');
    await line(0).click(); await key('End'); await page.locator('.note-scroll').last().click({ button: 'right', position: { x: 300, y: 700 } }); await pick('Insert footnote'); await page.keyboard.type('More');
    assert.match(await source(page), /\[\^1\]\n\n\[\^1\]: More$/);
    await openNote(page, 'Papers');
  });

  await test('a right-click on a link offers to open, copy or edit it, in text, tables and Reading View', async () => {
    await writeNote(page, 'Goal', 'Here it is.');
    await writeNote(page, 'Links', 'See [Drive](https://example.com/drive?a=1&b=2) and [[Goal]] or [[Nowhere]].\n\n| Name | Where |\n| --- | --- |\n| One | [Sheet](https://example.com/sheet), [[Goal]] |\n\n![[Goal]]\n\nEnd\n');
    await pane.locator('.cm-line').last().click();
    const items = () => page.getByRole('menuitem').allTextContents();
    const before = await page.evaluate(() => document.querySelector('.pane.is-focused .cm-content').cmTile.view.state.selection.main.head);
    const head = () => page.evaluate(() => document.querySelector('.pane.is-focused .cm-content').cmTile.view.state.selection.main.head);
    const right = (l) => l.click({ button: 'right' });
    const opens = async (label, address) => {
      await page.evaluate(() => { window.asked = []; window.realOpen ??= window.open; window.open = (u) => { window.asked.push(String(u)); return null; }; });
      await pick(label); assert.deepEqual(await page.evaluate(() => window.asked), [address]);
    };
    const line = pane.locator('.cm-line').first();
    await right(line.locator('.external-link'));
    assert.deepEqual(await items(), ['Open link', 'Copy link', 'Edit link']);
    assert.equal(await line.textContent(), 'See Drive and Goal or Nowhere.'); // the source stays hidden
    assert.equal(await head(), before); assert.equal(await page.evaluate(() => String(getSelection())), '');
    await page.screenshot({ path: `${OUT}/link-menu.png` });
    await opens('Open link', 'https://example.com/drive?a=1&b=2');
    await right(line.locator('.external-link')); await pick('Copy link');
    assert.equal(await page.evaluate(() => window.copied.at(-1)), 'https://example.com/drive?a=1&b=2');
    await right(line.locator('.external-link')); await pick('Edit link');
    await until(async () => (await line.textContent()).includes('](https://example.com/drive'), 'the source shows'); await page.keyboard.type('s');
    assert.match(await source(page), /^See \[Drives\]\(/);
    await right(line.locator('.internal-link').first()); assert.deepEqual(await items(), ['Open link', 'Open in new tab', 'Open to the right', 'Copy link', 'Edit link']); await key('Escape');
    await right(line.locator('.internal-link').last()); assert.deepEqual(await items(), ['Create this note', 'Copy link', 'Edit link']); await key('Escape');
    // In a table: the link's menu on the link, the table's menu next to it, and the menu for chosen cells on those.
    await right(cell(1, 1).locator('a').first()); assert.deepEqual(await items(), ['Open link', 'Copy link', 'Edit link']);
    assert.equal(await open().count(), 0);
    await page.screenshot({ path: `${OUT}/link-menu-table.png` });
    await opens('Open link', 'https://example.com/sheet');
    await right(cell(1, 0)); await page.getByRole('menuitem', { name: 'Insert row below' }).waitFor(); await key('Escape');
    await cell(1, 0).dragTo(cell(1, 1), { targetPosition: { x: 4, y: 4 } }); await right(cell(1, 1).locator('a').first()); await page.getByRole('menuitem', { name: 'Clear cells' }).waitFor(); await key('Escape'); await key('Escape');
    await right(cell(1, 1).locator('a').first()); await pick('Edit link'); await open().waitFor();
    assert.match(await open().textContent(), /\]\(https:\/\/example\.com\/sheet\)/);
    await right(open().locator('.internal-link')); assert.equal((await items())[1], 'Open in new tab'); await key('Escape'); await key('Escape');
    await right(pane.locator('.embed-title')); assert.equal((await items())[1], 'Open in new tab'); await key('Escape');
    // Reading View, where there is nothing to edit.
    await pane.locator('textarea.note-title').click(); await page.keyboard.press('ControlOrMeta+e'); const reading = pane.locator('.note-sizer'); await reading.locator('.cm-content').waitFor({ state: 'detached' });
    await right(reading.locator('a.external-link').first()); assert.deepEqual(await items(), ['Open link', 'Copy link']); await opens('Open link', 'https://example.com/drive?a=1&b=2');
    await right(reading.locator('td a.internal-link').first()); await pick('Open in new tab');
    await until(async () => (await pane.locator('textarea.note-title').inputValue()) === 'Goal', 'the note opens in a new tab');
    await page.evaluate(() => { window.open = window.realOpen; });
    await openNote(page, 'Papers');
  });

  await test('a change from another device keeps the open cell', async () => {
    await saved(page);
    const other = await newPage(browser); await other.goto(url); await unlock(other); await openNote(other, 'Papers');
    await cell(1, 1).click(); await key('End');
    await other.locator('.lp-table tr').nth(2).locator('td').nth(1).click(); await other.keyboard.press('End'); await other.keyboard.type(' far away'); await other.keyboard.press('Escape');
    await until(async () => (await rows())[3][1].endsWith('far away'), 'the change arrives', 15000);
    await until(() => page.evaluate(() => document.activeElement.getAttribute('aria-label') === 'Name, row 1'), 'the same cell is open');
    await page.keyboard.type(' here');
    assert.equal((await rows())[2][1], 'Reasoner here'); assert.match((await rows())[3][1], /far away$/);
    await key('Escape'); await other.context().close();
  });

  await test('cells copied from a spreadsheet become a table, or fill the one they are pasted into', async () => {
    await writeNote(page, 'Sheet', 'Before');
    await key('Enter');
    await pasteCells(page, '<meta charset="utf-8"><google-sheets-html-origin><style>td{border:1px}</style><table data-sheets-root="1"><colgroup><col width="100"></colgroup><tbody><tr><td>Year</td><td>Paper</td></tr><tr><td>2026</td><td data-sheets-hyperlink="https://example.com/p">A | B</td></tr><tr><td>2025</td><td>One<br>Two <a href="https://example.com/q">more</a></td></tr></tbody></table>', 'Year\tPaper');
    await pane.locator('.lp-table').waitFor();
    assert.deepEqual((await rows()).filter((_, i) => i !== 1), [['Year', 'Paper'], ['2026', '[A \\| B](https://example.com/p)'], ['2025', 'One<br>Two [more](https://example.com/q)']]);
    assert.match(await source(page), /^Before\n\n\| Year/);
    await cell(2, 1).click();
    await pasteCells(page, '', 'x\ty\nz\tw\n');
    await until(async () => (await rows()).length === 5, 'the table grows');
    assert.deepEqual((await rows()).slice(3), [['2025', 'x', 'y'], ['', 'z', 'w']]);
    await key('Escape');
    await writeNote(page, 'Plain'); await pasteCells(page, '<p>Text with a table</p><table><tr><td>a</td><td>b</td></tr></table>', 'Text with a table\na\tb');
    await until(async () => (await source(page)).startsWith('Text with a table'), 'a page is pasted as text');
    assert.equal(await pane.locator('.lp-table').count(), 0);
  });

  await test('a new table opens its first cell, and one that ends the note can be left', async () => {
    await writeNote(page, 'Fresh');
    await key('ControlOrMeta+p'); await page.getByPlaceholder('Type a command').fill('Insert table'); await key('Enter');
    await open().waitFor();
    await page.keyboard.type('Name'); await key('Tab'); await page.keyboard.type('Size');
    assert.deepEqual((await rows())[0], ['Name', 'Size']);
    await page.locator('.note-scroll').last().click({ position: { x: 300, y: 500 } });
    await page.keyboard.type('Below');
    assert.match(await source(page), /\|\n+Below$/); assert.equal((await rows()).length, 3);
    assert.equal(await pane.locator('.lp-table').count(), 1);
    // Written by hand, it stays text until the cursor leaves it.
    await writeNote(page, 'By hand'); await page.keyboard.type('| a | b |'); await key('Enter'); await page.keyboard.type('| - | - |'); await key('Enter'); await page.keyboard.type('| 1 | 2 |');
    assert.equal(await pane.locator('.lp-table').count(), 0);
    await key('Enter'); await key('Enter');
    await pane.locator('.lp-table').waitFor();
    await cell(1, 1).click({ button: 'right' }); await pick('Edit as text');
    await until(async () => (await pane.locator('.lp-table').count()) === 0, 'the text shows');
    await key('ControlOrMeta+End'); await pane.locator('.lp-table').waitFor();
    await cell(1, 1).click({ button: 'right' }); await pick('Delete table');
    assert.equal((await source(page)).trim(), '');
  });

  await test('a wide table uses the pane, in both views, and nothing else gets wider', async () => {
    await openNote(page, 'Papers');
    const box = async (s) => page.evaluate((q) => { const r = document.querySelector(`.pane.is-focused ${q}`).getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; }, s);
    const [note, wrap, scroll] = [await box('textarea.note-title'), await box('.table-wrap'), await box('.note-scroll')];
    assert.ok(wrap.width > note.width && wrap.left >= scroll.left && wrap.right <= scroll.right, JSON.stringify({ note, wrap, scroll }));
    assert.ok((await cell(3, 3).boundingBox()).width >= 240);
    await key('ControlOrMeta+e'); await page.locator('.reading .table-wrap').waitFor();
    const read = await box('.reading .table-wrap table');
    assert.ok(Math.abs(read.left - wrap.left) < 3 && Math.abs(read.width - wrap.width) < 3, `the same width in both views: ${read.width}, ${wrap.width}`);
    await page.screenshot({ path: `${OUT}/table-reading.png` });
    await key('ControlOrMeta+e');
    // A small table starts at the text, also when the text uses the full width.
    await writeNote(page, 'Small', `Text\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd\n`);
    for (const [width, full] of [[1360, false], [1900, false], [1900, true]]) {
      await page.setViewportSize({ width, height: 860 });
      if (full) {
        await key('ControlOrMeta+,'); await page.getByRole('button', { name: 'Appearance' }).click();
        await page.locator('.setting', { hasText: 'Line length' }).locator('input').focus(); await key('End');
        await page.locator('.setting', { hasText: 'Line length: full width' }).waitFor(); await key('Escape');
        await until(async () => (await box('textarea.note-title')).width > 1150, 'the text uses the full width');
      }
      const text = (await box('textarea.note-title')).left;
      const live = await box('.lp-table table');
      await key('ControlOrMeta+e'); await page.locator('.reading .table-wrap').waitFor();
      const reading = await box('.reading table');
      await key('ControlOrMeta+e'); await pane.locator('.lp-table').waitFor();
      assert.ok(Math.abs(live.left - text) < 5 && Math.abs(reading.left - text) < 5, `${width} ${full}: text ${text}, table ${live.left}, reading ${reading.left}`);
    }
    await page.setViewportSize({ width: 1360, height: 860 });
    assert.ok(await page.evaluate(() => { const s = document.querySelector('.pane.is-focused .note-scroll'); return s.scrollWidth <= s.clientWidth; }), 'the note does not scroll sideways');
  });

  await test('it works on a phone, with the buttons above the keyboard', async () => {
    await saved(page); await page.waitForTimeout(1200); await saved(page);
    const phone = state.page = await newPage(browser, { viewport: { width: 393, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
    await phone.goto(url); await unlock(phone); await openNote(phone, 'Papers');
    const at = phone.locator('.lp-table tr').nth(2).locator('td').nth(0);
    await at.tap(); await phone.locator('.table-cell-editor').waitFor();
    await phone.keyboard.press('ControlOrMeta+a'); await phone.keyboard.type('1999');
    await phone.keyboard.press('ControlOrMeta+a');
    await phone.getByRole('button', { name: 'Bold' }).tap();
    await until(async () => (await source(phone)).includes('| **1999**'), 'the toolbar works in the cell');
    await phone.getByRole('button', { name: 'Row options' }).tap();
    await phone.getByRole('menuitem', { name: 'Delete row' }).waitFor();
    await phone.screenshot({ path: `${OUT}/table-phone.png` });
    await phone.getByRole('menuitem', { name: 'Delete row' }).tap();
    await until(async () => !(await source(phone)).includes('1999'), 'the row is gone');
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing is wider than the screen');
    assert.deepEqual(phone.problems, []); await phone.context().close(); state.page = page;
  });

  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
