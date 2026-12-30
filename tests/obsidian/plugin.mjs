/** The built plugin in a stand-in for Obsidian, next to the real website, with a real Flint server on this computer. node tests/obsidian/plugin.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { OUT, PASSWORD, createVault, launch, newPage, openNote, saved, source, startServer, suite, until, writeNote } from '../e2e/harness.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url));
const host = createServer((req, res) => {
  const js = { '/fake.js': './fakeObsidian.js', '/main.js': '../../obsidian-plugin/dist/flint-sync/main.js' }[req.url];
  res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html');
  res.end(js ? read(js) : '<!doctype html><meta charset=utf-8><title>Stand-in for Obsidian</title><style>body{font:14px system-ui;margin:20px}.setting{display:flex;gap:12px;padding:8px 0;border-bottom:1px solid #ddd}.setting small{flex:1}.modal{border:1px solid #888;padding:16px;margin:16px 0}</style><script src=/fake.js></script>');
}).listen(0, 'localhost');
await new Promise((r) => host.once('listening', r));
const home = `http://localhost:${host.address().port}/`;

const [server, browser] = await Promise.all([startServer(), launch()]);
const { test: step, results, state } = suite('Flint Sync');
/** Each step needs the one before. */
const test = async (title, work) => { if (results.every((r) => r.ok)) await step(title, work); };
const offline = new Set();
const requests = { count: 0 };
async function device(files = {}) {
  const page = await newPage(browser, { viewport: { width: 900, height: 700 } });
  await page.context().exposeFunction('nodeRequest', async ({ url, method, headers, body }) => {
    if (offline.has(page)) throw new Error('offline');
    requests.count++;
    const res = await fetch(url, { method, headers, body: body ? (body.text ?? Buffer.from(body.base64, 'base64')) : undefined });
    return { status: res.status, base64: Buffer.from(await res.arrayBuffer()).toString('base64') };
  });
  await page.goto(home);
  await page.evaluate(async (all) => { for (const [p, t] of Object.entries(all)) window.person.write(p, t); await window.person.start(); }, files);
  return page;
}
const does = (page, what, ...args) => page.evaluate(([w, a]) => window.person[w](...a), [what, args]);
const files = (page) => does(page, 'files');
const status = (page) => page.locator('.status').innerText();
async function connect(page, password = PASSWORD) {
  await does(page, 'settings');
  await page.getByLabel('Address').fill(server.url);
  await page.getByLabel('Master Password').fill(password);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

try {
  const web = state.page = await newPage(browser);
  await createVault(web, server.url);
  await writeNote(web, 'From the website', 'written in Flint');
  await saved(web);
  const mac = await device({ 'Start.md': '# Start\nSee [[Ideas]] and ![[board.canvas]]', 'Notes/Ideas.md': 'first idea', 'Notes/Deep/Leaf.md': 'leaf', 'Files/board.canvas': '{"nodes":[]}' });
  let phone;

  await test('a wrong password is refused and nothing starts', async () => {
    await connect(mac, 'not the password at all');
    await mac.getByText('That Master Password is not correct.').waitFor();
    assert.equal(await status(mac), 'Flint: not connected');
  });
  await test('connecting says what will be combined, and changes nothing before the answer', async () => {
    const before = await files(mac);
    await connect(mac);
    await mac.getByText('This vault has 4 files. Your Flint server has 2 files.').waitFor();
    await mac.screenshot({ path: `${OUT}/plugin-first.png` });
    assert.deepEqual(await files(mac), before);
    await mac.getByRole('button', { name: 'Combine and start' }).click();
    await until(async () => (await files(mac))['From the website.md'] === 'written in Flint', 'the note from the website arrives');
    await until(async () => (await status(mac)) === 'Flint: synced', 'it is synced');
  });
  await test('the website shows the vault: notes, folders, links and files', async () => {
    await openNote(web, 'Ideas');
    assert.equal(await source(web), 'first idea');
    await openNote(web, 'Start');
    assert.match(await source(web), /See \[\[Ideas\]\]/);
    await until(() => web.getByText('Notes', { exact: true }).first().isVisible(), 'the folder is in the list');
  });
  await test('a second, empty device gets everything', async () => {
    phone = await device();
    await connect(phone);
    await phone.getByRole('button', { name: 'Combine and start' }).click();
    await until(async () => Object.keys(await files(phone)).length === 6, 'all files arrive');
    assert.deepEqual(await files(phone), await files(mac));
  });
  await test('changes arrive within seconds, between devices and to and from the website', async () => {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const text = `idea number ${i}`;
      const from = Date.now();
      await does(mac, 'write', 'Notes/Ideas.md', text);
      await until(async () => (await files(phone))['Notes/Ideas.md'] === text, 'the phone follows');
      times.push(Date.now() - from);
      await phone.waitForTimeout(300);
    }
    console.log('  from saving on one device to the file on the other (ms):', times.join(', '));
    assert.ok(times.toSorted((a, b) => a - b)[2] < 3000, String(times));
    await openNote(web, 'Ideas');
    await until(async () => (await source(web)) === 'idea number 4', 'the website follows');
    await web.locator('.cm-content').click(); await web.keyboard.press('ControlOrMeta+End'); await web.keyboard.type(' and more');
    for (const d of [mac, phone]) await until(async () => (await files(d))['Notes/Ideas.md'] === 'idea number 4 and more', 'both devices get the edit from the website');
  });
  await test('words that are still only in the editor are not lost', async () => {
    await does(phone, 'typing', 'Notes/Ideas.md', 'typed on the phone a moment ago');
    await does(mac, 'write', 'Notes/Ideas.md', 'saved on the mac');
    await until(async () => { const [a, b] = [await files(mac), await files(phone)]; return a['Notes/Ideas.md'] === b['Notes/Ideas.md'] && (await status(phone)) === 'Flint: synced' && a['Notes/Ideas.md'] === 'typed on the phone a moment ago'; }, 'the later words win');
    assert.ok([...await does(phone, 'recovered'), ...await does(mac, 'recovered')].some(([, t]) => t === 'saved on the mac'), 'the other version is kept');
  });
  await test('renames, moves and deletions follow, with a copy of what was deleted', async () => {
    await does(mac, 'rename', 'Notes', 'Thoughts');
    await does(phone, 'delete', 'Start.md');
    await until(async () => { const f = await files(phone); return f['Thoughts/Deep/Leaf.md'] === 'leaf' && !f['Notes/Deep/Leaf.md']; }, 'the folder has its new name on the phone');
    await until(async () => !(await files(mac))['Start.md'], 'the note is gone on the mac');
    assert.ok((await does(mac, 'recovered')).some(([p]) => p.endsWith('/Start.md')));
    await until(async () => await web.getByText('Thoughts', { exact: true }).first().isVisible(), 'the website has the new name');
  });
  await test('changes made without a connection, and while the app was closed, are sent later', async () => {
    offline.add(phone);
    await does(phone, 'write', 'Train.md', 'written without a connection');
    await until(async () => (await status(phone)) === 'Flint: offline', 'it says so');
    await phone.reload();
    await does(phone, 'write', 'Closed.md', 'written before the plugin started');
    offline.delete(phone);
    await phone.evaluate(() => window.person.start());
    await until(async () => { const f = await files(mac); return f['Train.md'] && f['Closed.md']; }, 'both arrive on the mac without the password');
    assert.deepEqual(await files(mac), await files(phone));
  });
  await test('many deletions wait for an answer', async () => {
    await mac.evaluate(() => { for (let i = 0; i < 30; i++) window.person.write(`Many/${i}.md`, `number ${i}`); });
    await until(async () => Object.keys(await files(phone)).length > 35, 'they arrive');
    await does(mac, 'delete', 'Many');
    await mac.getByText('30 files are gone', { exact: true }).waitFor();
    assert.equal(await status(mac), 'Flint: needs your answer');
    assert.ok((await files(phone))['Many/3.md']);
    await mac.getByRole('button', { name: 'No, bring them back' }).click();
    await until(async () => (await files(mac))['Many/3.md'] === 'number 3', 'they come back');
  });
  /** Overwrites an entry on the server with something nobody can read. With `mark`, as a device does that found it damaged. */
  const spoil = (page, path, mark) => page.evaluate(async ([p, m]) => {
    const e = window.plugin.runner.engine;
    const b = [...e.bases.values()].find((x) => x.path === p); const r = e.remotes.get(b.id);
    const [result] = await e.o.server.save([{ id: b.id, base: r.rev, data: m ? `damaged:${r.rev}:AAAA` : 'AAAA', trashedAt: null, blob: null }]);
    if (!result.ok) throw new Error('It was not overwritten');
    return result.rev;
  }, [path, mark]);
  await test('a damaged note is repaired by the device that has it exactly', async () => {
    await does(mac, 'write', 'Notes/Repair.md', 'worth keeping');
    await until(async () => (await files(phone))['Notes/Repair.md'] === 'worth keeping', 'it arrives');
    const at = await spoil(phone, 'Notes/Repair.md', true);
    await until(() => phone.evaluate((spoiled) => { const e = window.plugin.runner.engine; const b = [...e.bases.values()].find((x) => x.path === 'Notes/Repair.md'); const r = e.remotes.get(b.id); return r.rev > spoiled && !r.meta.damaged && e.problems.size === 0; }, at), 'it is repaired');
    assert.equal((await files(phone))['Notes/Repair.md'], 'worth keeping');
    assert.equal((await files(mac))['Notes/Repair.md'], 'worth keeping');
  });
  await test('otherwise it asks, and uses the copy on this device', async () => {
    await mac.evaluate(() => { window.plugin.runner.engine.repairWait = 0; });
    await spoil(phone, 'Notes/Repair.md', false);
    await mac.getByRole('heading', { name: 'A file is damaged on the server' }).waitFor({ timeout: 20_000 });
    await mac.screenshot({ path: `${OUT}/plugin-damage.png`, fullPage: true });
    assert.equal((await files(mac))['Notes/Repair.md'], 'worth keeping');
    await mac.getByRole('button', { name: 'Decide later' }).click();
    await does(mac, 'settings');
    await mac.getByText('Damaged on the server', { exact: true }).waitFor();
    await mac.getByRole('button', { name: 'Use the copy on this device' }).click();
    await until(async () => (await status(mac)) === 'Flint: synced', 'nothing needs attention any more');
    await until(async () => (await status(phone)) === 'Flint: synced', 'nor on the phone');
    await openNote(web, 'Repair');
    await web.getByText('worth keeping').first().waitFor();
  });
  await test('pause, the recovery folder and disconnecting work', async () => {
    await does(mac, 'settings');
    await until(async () => (await status(mac)) === 'Flint: synced', 'it is synced');
    await mac.screenshot({ path: `${OUT}/plugin-settings.png`, fullPage: true });
    await mac.getByLabel('Pause').check();
    await until(async () => (await status(mac)) === 'Flint: paused', 'it is paused');
    await does(phone, 'write', 'Later.md', 'x');
    await phone.waitForTimeout(2500);
    assert.equal((await files(mac))['Later.md'], undefined);
    await mac.getByLabel('Pause').uncheck();
    await until(async () => (await files(mac))['Later.md'] === 'x', 'it goes on');
    await mac.getByRole('button', { name: 'Open' }).click();
    await mac.locator('.modal .setting', { hasText: 'Start.md' }).getByRole('button').click();
    await until(async () => !!(await files(phone))['Start.md'], 'a recovered note is synced again');
    const all = await files(mac);
    await mac.getByRole('button', { name: 'Disconnect' }).click();
    await until(async () => (await status(mac)) === 'Flint: not connected', 'it is disconnected');
    assert.deepEqual(await files(mac), all);
    assert.equal(await mac.evaluate(() => Object.entries(localStorage).some(([k, v]) => /secret|READY|ready/.test(k) && v)), false);
  });
  await test('an idle device asks the server rarely', async () => {
    const before = requests.count;
    await phone.waitForTimeout(12_000);
    assert.ok(requests.count - before <= 2, `${requests.count - before} requests in 12 seconds`);
  });
  await test('nothing went wrong in the background, and the password and key are not in the vault', async () => {
    // The website says so when it cannot read an entry, and two were damaged on purpose.
    for (const p of [web, mac, phone]) assert.deepEqual(p.problems.filter((t) => p !== web || !/^console: Could not decrypt item/.test(t)), []);
    const seen = await phone.evaluate(() => (localStorage.getItem('disk') ?? '') + (localStorage.getItem('data.json') ?? ''));
    assert.ok(!seen.includes(PASSWORD) && !seen.includes('auth'));
  });
} finally {
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.title} (${r.ms} ms)${r.ok ? '' : `\n${r.error}`}`);
  await browser.close();
  server.stop();
  host.close();
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
