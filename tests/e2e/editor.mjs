import assert from 'node:assert/strict';
import { createVault, lockVault, newPage, openNote, paste, saved, source, suite, unlock, until, writeNote, OUT, scrollRoom } from './harness.mjs';

export const name = 'Editor and attachments';
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 5 0 R/Resources<</Font<</F 6 0 R>>>>>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Resources<<>>>>endobj
5 0 obj<</Length 44>>stream
BT /F 24 Tf 40 100 Td (Hello from PDF) Tj ET
endstream endobj
6 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;
const SHOWCASE = `# Showcase

Some **bold**, *italic*, ~~gone~~, ==marked== and \`inline code\`.

> [!warning] Mind the gap
> A callout with **bold** text.

| Fruit | Count |
| ----- | ----: |
| Apple | 3 |
| Pear | 12 |

- [ ] First task
- [x] Second task

Inline $a^2 + b^2 = c^2$ math.

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

\`\`\`js
const answer = 42; // the answer
\`\`\`

\`\`\`mermaid
graph LR
  A --> B
\`\`\`

A footnote.[^1]

[^1]: The note itself.
`;

export async function run({ browser, url }) {
  const { test, results, state } = suite(name);
  const page = state.page = await newPage(browser);
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await createVault(page, url);
  const line = (text) => page.locator('.cm-line', { hasText: text }).first();
  const type = (text) => page.keyboard.type(text);
  // The suggestion list ignores Enter for its first 75 ms, so it never swallows a line break.
  const choose = async () => { await page.waitForTimeout(100); await page.keyboard.press('Enter'); };

  await test('Live Preview hides markup until the cursor is on it', async () => {
    await writeNote(page, 'Showcase', SHOWCASE);
    await page.locator('textarea.note-title').click();
    const strong = line('Some bold');
    await strong.waitFor();
    assert.equal((await strong.innerText()).trim(), 'Some bold, italic, gone, marked and inline code.');
    await strong.locator('.lp-strong').click();
    await until(async () => (await line('italic').innerText()).includes('**bold**'), 'markup shows under the cursor');
    await page.locator('.cm-line', { hasText: 'A footnote' }).click();
    await until(async () => !(await line('italic').innerText()).includes('**'), 'markup hides again');
  });

  await test('Live Preview draws tables, callouts, math, code, and diagrams', async () => {
    const sizer = page.locator('.cm-content');
    await sizer.locator('table td', { hasText: 'Pear' }).waitFor();
    await sizer.locator('.lp-callout, .callout', { hasText: 'Mind the gap' }).first().waitFor();
    await until(async () => (await page.locator('.cm-content .katex').count()) >= 2, 'math is drawn');
    await until(async () => (await page.locator('.cm-content [class*="tok-keyword"]').count()) > 0, 'code is highlighted');
    await page.locator('.cm-content .mermaid-block svg g.node').first().waitFor({ timeout: 15000 }); // a large part of the app loads for this
    await page.screenshot({ path: `${OUT}/live-preview.png` });
  });
  await test('light and dark mode switch in one click, diagrams included', async () => {
    const colors = () => page.evaluate(() => {
      const of = (s, p) => getComputedStyle(document.querySelector(s))[p];
      return { page: of('.pane.is-focused', 'backgroundColor'), text: of('.cm-content', 'color'), node: of('.cm-content .mermaid-block g.node rect', 'fill') };
    });
    const bright = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map(Number); assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 2, `${c} is not a neutral grey`); return r; };
    const dark = await colors();
    assert.equal(dark.page, 'rgb(0, 0, 0)', 'dark mode is black');
    assert.ok(bright(dark.text) > 200 && bright(dark.node) < 60);
    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await until(async () => bright((await colors()).node) > 200, 'the diagram turns light');
    const light = await colors();
    assert.equal(light.page, 'rgb(255, 255, 255)'); assert.ok(bright(light.text) < 60);
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await until(async () => bright((await colors()).node) < 60, 'the diagram turns dark again');
  });

  await test('checkboxes change the Markdown', async () => {
    const boxes = page.locator('.cm-content .task-box');
    await boxes.first().click();
    assert.match(await source(page), /- \[x\] First task/);
    await boxes.nth(1).click();
    assert.match(await source(page), /- \[ \] Second task/);
  });

  await test('Reading Mode renders everything, and its checkboxes work', async () => {
    await page.keyboard.press('ControlOrMeta+e');
    const view = page.locator('.reading');
    await view.locator('h1', { hasText: 'Showcase' }).waitFor();
    await view.locator('.footnotes', { hasText: 'The note itself.' }).waitFor();
    await view.locator('.callout.callout-orange').waitFor();
    await view.locator('.mermaid-block svg g.node').first().waitFor();
    await until(async () => (await view.locator('.katex').count()) >= 2, 'math is drawn');
    await until(async () => (await view.locator('pre [class*="tok-"]').count()) > 0, 'code is highlighted');
    await view.locator('.task-box').first().click();
    await page.screenshot({ path: `${OUT}/reading.png` });
    await page.keyboard.press('ControlOrMeta+e');
    await until(async () => /- \[ \] First task/.test(await source(page)), 'the click reaches the Markdown');
  });

  await test('Source Mode shows plain Markdown', async () => {
    await page.keyboard.press('ControlOrMeta+Shift+e');
    await page.locator('.is-source').waitFor();
    assert.match(await line('italic').innerText(), /\*\*bold\*\*/);
    assert.equal(await page.locator('.cm-content table').count(), 0);
    await page.keyboard.press('ControlOrMeta+Shift+e');
    await page.locator('.cm-content table').waitFor();
  });

  await test('lists and brackets continue by themselves', async () => {
    await writeNote(page, 'Typing');
    await page.locator('.cm-content').click();
    await type('- one'); await page.keyboard.press('Enter');
    await type('two'); await page.keyboard.press('Enter'); await page.keyboard.press('Tab');
    await type('nested'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await type('1. first'); await page.keyboard.press('Enter'); await type('second'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await type('- [ ] todo'); await page.keyboard.press('Enter'); await type('next'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await type('(a');
    assert.equal(await source(page), '- one\n- two\n    - nested\n1. first\n2. second\n- [ ] todo\n- [ ] next\n(a)');
  });

  await test('formatting shortcuts wrap and unwrap the selection', async () => {
    await writeNote(page, 'Shortcuts', 'word');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+b');
    assert.equal(await source(page), '**word**');
    await page.keyboard.press('ControlOrMeta+b');
    assert.equal(await source(page), 'word');
    await page.keyboard.press('ControlOrMeta+a'); await type('*');
    assert.equal(await source(page), '*word*');
  });

  await test('[[ suggests notes and headings', async () => {
    await writeNote(page, 'Linker');
    await page.locator('.cm-content').click();
    await type('See [[Show');
    await page.locator('.cm-tooltip-autocomplete li', { hasText: 'Showcase' }).waitFor();
    await choose();
    assert.equal(await source(page), 'See [[Showcase]]');
    await type(' and [[Showcase#');
    await page.locator('.cm-tooltip-autocomplete li', { hasText: 'Showcase' }).first().waitFor();
    await choose();
    assert.equal(await source(page), 'See [[Showcase]] and [[Showcase#Showcase]]');
    await type(' #get');
    await page.locator('.cm-tooltip-autocomplete li', { hasText: 'getting-started' }).waitFor();
    await choose();
    assert.match(await source(page), /#getting-started/);
  });

  await test('properties and raw YAML stay in step', async () => {
    await writeNote(page, 'Props', '---\nstatus: draft\ntags:\n  - alpha\n---\nBody');
    const panel = page.locator('.properties');
    const status = panel.getByLabel('status', { exact: true });
    assert.equal(await status.inputValue(), 'draft');
    await status.fill('done'); await status.press('Enter');
    await until(async () => /^---\nstatus: done\ntags:/.test(await source(page)), 'the YAML follows the panel');
    await panel.getByLabel(/Add to tags/).fill('beta'); await page.keyboard.press('Enter');
    await until(async () => /- alpha\n  - beta/.test(await source(page)), 'the tag is added to the YAML');
    await page.keyboard.press('ControlOrMeta+Shift+e');
    assert.match(await page.locator('.cm-content').innerText(), /status: done/);
    await page.keyboard.press('ControlOrMeta+Shift+e');
  });

  await test('pasted images are compressed, encrypted, stored, and shown', async () => {
    await writeNote(page, 'Pictures', 'Before\n\n');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 3000; c.height = 1500;
      const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 3000, 1500);
      g.addColorStop(0, '#8b7cf6'); g.addColorStop(1, '#f2777a'); x.fillStyle = g; x.fillRect(0, 0, 3000, 1500);
      return c.toDataURL('image/png').split(',')[1];
    });
    await paste(page, '', { name: 'image.png', type: 'image/png', base64: png });
    await page.locator('.cm-content .embed-image img').waitFor();
    await saved(page);
    await until(async () => (await page.locator('.upload-bar').count()) === 0, 'the upload finishes');
    assert.match(await source(page), /!\[\[Pasted image .+\.webp\]\]/);
    assert.ok(requests.some((r) => /\/api\/blobs\/.+\/complete/.test(r)), 'the image must reach the server');
    const size = await page.locator('.cm-content .embed-image img').evaluate(async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
    assert.ok(size[0] <= 2560 && Math.abs(size[0] / size[1] - 2) < 0.02, `unexpected size ${size}`);
  });

  await test('PDFs of several megabytes are split, stored, and shown inline', async () => {
    await openNote(page, 'Pictures');
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+p').then(async () => { await page.getByPlaceholder('Type a command').fill('Attach a file'); await page.keyboard.press('Enter'); })]);
    const before = requests.length;
    // Random padding after the end marker makes it large, so it needs more than one piece.
    const padding = Buffer.from(Array.from({ length: process.env.FLINT_TEST_R2 ? 5_000_000 : 2_000_000 }, () => 33 + Math.floor(Math.random() * 90)));
    await chooser.setFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from(PDF.replace('%%EOF', '')), Buffer.from('%'), padding, Buffer.from('\n%%EOF')]) });
    await page.locator('.cm-content .embed-pdf .pdf-page canvas').first().waitFor();
    assert.match(await page.locator('.embed-pdf .embed-info').innerText(), /2/);
    await until(() => requests.slice(before).some((r) => /\/complete/.test(r)), 'the upload finishes');
    const pieces = requests.slice(before).filter((r) => /\/api\/blobs\/[^/]+\/\d+$/.test(r)).length;
    assert.ok(pieces >= 2, `expected several pieces, saw ${pieces}`);
    await saved(page);
    await page.screenshot({ path: `${OUT}/attachments.png` });
  });

  await test('attachments load only when their note is opened', async () => {
    await openNote(page, 'Showcase');
    await saved(page);
    await lockVault(page);
    await page.evaluate(async () => { for (const db of await indexedDB.databases()) indexedDB.deleteDatabase(db.name); });
    await page.reload();
    const before = requests.length;
    await unlock(page);
    await openNote(page, 'Typing');
    await page.waitForTimeout(500);
    const blobs = () => requests.slice(before).filter((r) => r.includes('/api/blobs/')).length;
    assert.equal(blobs(), 0, 'no attachment may load yet');
    await openNote(page, 'Pictures');
    await page.locator('.cm-content .embed-image img').waitFor();
    await until(() => page.locator('.cm-content .embed-image img').evaluate((i) => i.complete && i.naturalWidth > 0), 'the image is decrypted');
    await page.locator('.cm-content .embed-pdf .pdf-page canvas').first().waitFor();
    assert.ok(blobs() >= 2);
  });

  await test('finds and replaces inside a note', async () => {
    await writeNote(page, 'Replace me', 'cat dog cat bird cat');
    await page.keyboard.press('ControlOrMeta+f');
    const panel = page.locator('.cm-search');
    await panel.locator('[name=search]').fill('cat');
    await panel.locator('input[name=replace]').fill('fox');
    await panel.locator('[name=replaceAll]').click();
    assert.equal(await source(page), 'fox dog fox bird fox');
    await page.keyboard.press('Escape');
  });

  await test('embeds other notes and sections, without looping forever', async () => {
    await writeNote(page, 'Outer', '![[Inner#Part two]]\n\nend');
    await writeNote(page, 'Inner', '# Part one\nskip this\n# Part two\nshow this ![[Outer]]');
    await openNote(page, 'Outer');
    const embed = page.locator('.cm-content .embed-note').first();
    await embed.getByText('show this').waitFor();
    assert.ok(!(await embed.innerText()).includes('skip this'));
    await page.locator('textarea.note-title').click();
  });

  await test('unsafe HTML in a note cannot run', async () => {
    await writeNote(page, 'Hostile', '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\n<iframe src="javascript:parent.pwned=1"></iframe>\n[x](javascript:window.pwned=1)');
    await page.keyboard.press('ControlOrMeta+e');
    await page.locator('.reading').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await page.locator('.reading iframe, .reading script, .reading [onerror], .reading a[href^="javascript"]').count(), 0);
  });

  await test('empty and short notes do not scroll, and long ones end a little below the text', async () => {
    await writeNote(page, 'Short page');
    assert.equal((await scrollRoom(page)).blank, 0, 'an empty note scrolls');
    await page.locator('.pane.is-focused .cm-content').click();
    for (let i = 1; i <= 10; i++) { await type(`line ${i}`); await page.keyboard.press('Enter'); }
    await page.waitForTimeout(200);
    assert.equal((await scrollRoom(page)).blank, 0, 'a short note scrolls');
    await page.screenshot({ path: `${OUT}/short-note.png` });
    // The empty area below still works as part of the page.
    await page.keyboard.press('ControlOrMeta+Home');
    const box = await page.locator('.pane.is-focused .note-scroll').boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12);
    await type('at the end');
    assert.ok((await source(page)).endsWith('line 10\nat the end'), await source(page));

    await writeNote(page, 'Long page', Array.from({ length: 80 }, (_, i) => `row ${i + 1}`).join('\n'));
    const below = async () => page.evaluate(() => { const s = document.querySelector('.pane.is-focused .note-scroll'); s.scrollTop = s.scrollHeight; const last = [...s.querySelectorAll('.cm-line')].at(-1); return { text: last.textContent, gap: Math.round(s.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom), pane: s.clientHeight }; });
    let end = await until(async () => { const e = await below(); return e.text === 'row 80' && e; }, 'the last line is reached');
    const first = end.gap;
    assert.ok(first > end.pane * 0.25 && first < end.pane * 0.45, `${first} px below the text in a pane of ${end.pane}`);
    await page.locator('.pane.is-focused .cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    for (let i = 0; i < 12; i++) { await type('more'); await page.keyboard.press('Enter'); }
    await page.waitForTimeout(200); end = await below();
    assert.ok(Math.abs(end.gap - first) <= 2, `the room below grew from ${first} to ${end.gap} px while typing`);
  });
  await test('shows no errors in the console', async () => assert.deepEqual(page.problems, []));
  await page.context().close();
  return results;
}
