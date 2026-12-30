/** The built plugin in the browser engine of an Android emulator, with the stand-in for Obsidian. ANDROID_SERIAL=emulator-5590 ADB=…/adb node tests/obsidian/phone.mjs */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { PASSWORD, createVault, launch, newPage, openNote, saved, source, startServer, suite, until, writeNote } from '../e2e/harness.mjs';

const serial = process.env.ANDROID_SERIAL;
if (!serial?.startsWith('emulator-')) { console.error('Only for emulators: set ANDROID_SERIAL and ADB.'); process.exit(2); }
const run = promisify(execFile);
const adb = async (...a) => (await run(process.env.ADB, ['-s', serial, ...a], { maxBuffer: 1 << 26 })).stdout;
const read = (p) => readFileSync(new URL(p, import.meta.url));
let requests = 0; let cut = false;
const pass = async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  if (cut) { res.destroy(); return; }
  requests++;
  const { url, method, headers, body } = JSON.parse(Buffer.concat(parts));
  const r = await fetch(url, { method, headers, body: body ? (body.text ?? Buffer.from(body.base64, 'base64')) : undefined });
  res.end(JSON.stringify({ status: r.status, base64: Buffer.from(await r.arrayBuffer()).toString('base64') }));
};
const host = createServer((req, res) => {
  if (req.url === '/pass') { void pass(req, res).catch(() => res.destroy()); return; }
  const js = { '/fake.js': './fakeObsidian.js', '/main.js': '../../obsidian-plugin/dist/flint-sync/main.js' }[req.url];
  res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html');
  res.end(js ? read(js) : '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>phone</title><script src=/fake.js></script>');
}).listen(0, '127.0.0.1');
await new Promise((r) => host.once('listening', r));
const port = host.address().port;
const APP = 'org.chromium.webview_shell';
const [server, browser] = await Promise.all([startServer(), launch()]);
for (const p of [port, new URL(server.url).port]) await adb('reverse', `tcp:${p}`, `tcp:${p}`);

let socket; let n = 0; const calls = new Map(); const problems = [];
const call = (method, params = {}) => new Promise((ok, no) => { const id = ++n; const t = setTimeout(() => no(new Error(`${method}: no answer`)), 20000); calls.set(id, (m) => { clearTimeout(t); m.error ? no(new Error(m.error.message)) : ok(m.result); }); socket.send(JSON.stringify({ id, method, params })); });
const js = async (code) => { const r = await call('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
async function open() {
  await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `http://localhost:${port}/?mobile`, '-n', `${APP}/.WebViewBrowserActivity`);
  const pid = await until(async () => (await adb('shell', 'pidof', APP).catch(() => '')).trim(), 'the phone app runs', 20000);
  const local = 9300 + Math.floor(Math.random() * 600);
  await adb('forward', `tcp:${local}`, `localabstract:webview_devtools_remote_${pid}`);
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${local}/json`)).json()).find((t) => t.url.includes('?mobile')), 'the page opens', 20000);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error('no connection')); });
  socket.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? 'error'); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.description ?? a.value).join(' ')); calls.get(m.id)?.(m); calls.delete(m.id); };
  await call('Runtime.enable');
  await until(() => js('return !!window.person'), 'the page is ready');
  await js('await person.start()');
}
const files = () => js('return person.files()');
const status = () => js(`return document.querySelector('.status').innerText`);
const press = (name) => until(() => js(`const b = [...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(name)}); b?.click(); return !!b`), `button ${name}`, 20000);
const type = (label, text) => js(`const i = document.querySelector('input[aria-label=${JSON.stringify(label)}]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input'))`);
const write = (p, t) => js(`person.write(${JSON.stringify(p)}, ${JSON.stringify(t)})`);

const { test: step, results, state } = suite('Flint Sync on Android');
const test = async (title, work) => { if (results.every((r) => r.ok)) await step(title, work); };
const web = state.page = await newPage(browser);
try {
  await createVault(web, server.url); await writeNote(web, 'Shared', 'from the website'); await saved(web);
  await adb('shell', 'am', 'force-stop', APP); await open(); await js('localStorage.clear()'); await adb('shell', 'am', 'force-stop', APP); await open();
  await test('connects with the password', async () => {
    await js(`person.write('Phone/Ideas.md', 'written on the phone'); person.write('Files/pic.png', 'p'.repeat(900000)); person.settings()`);
    await type('Address', server.url); await type('Master Password', PASSWORD);
    const from = Date.now(); await press('Connect'); await press('Combine and start'); console.log('  unlocking and first look (ms):', Date.now() - from);
    await until(async () => (await files())['Shared.md'] === 'from the website' && (await status()) === 'Flint: synced', 'synced', 20000);
    await openNote(web, 'Ideas'); assert.equal(await source(web), 'written on the phone');
  });
  await test('changes go both ways at once', async () => {
    const times = [];
    for (let i = 0; i < 4; i++) { const t = Date.now(); await write('Phone/Ideas.md', `phone ${i}`); await until(async () => (await source(web)) === `phone ${i}`, 'the website follows'); times.push(Date.now() - t); await web.waitForTimeout(500); }
    await web.locator('.cm-content').click(); await web.keyboard.press('ControlOrMeta+End'); await web.keyboard.type(' and web');
    const t = Date.now(); await until(async () => (await files())['Phone/Ideas.md'] === 'phone 3 and web', 'the phone follows');
    console.log('  phone to website (ms):', times.join(', '), '| website to phone:', Date.now() - t);
  });
  await test('a change made just before leaving the app is still sent', async () => {
    await write('Phone/Last words.md', 'typed, then home'); await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await until(() => web.getByText('Last words').first().isVisible(), 'the website has it', 8000);
  });
  await test('in the background it is quiet, and it catches up when opened again', async () => {
    await web.waitForTimeout(2500); const before = requests;
    await openNote(web, 'Shared'); await web.locator('.cm-content').click(); await web.keyboard.press('ControlOrMeta+End'); await web.keyboard.type(' while the phone sleeps'); await saved(web);
    await web.waitForTimeout(12_000); console.log('  requests in the background in 12 s:', requests - before); assert.ok(requests - before <= 1);
    const t = Date.now(); await adb('shell', 'am', 'start', '--activity-single-top', '-n', `${APP}/.WebViewBrowserActivity`);
    await until(async () => (await files())['Shared.md'] === 'from the website while the phone sleeps', 'it catches up'); console.log('  caught up after opening (ms):', Date.now() - t);
  });
  await test('without a connection it waits, then sends', async () => {
    cut = true; await write('Phone/Offline.md', 'no connection'); await until(async () => (await status()) === 'Flint: offline', 'it says so'); cut = false;
    await until(() => web.getByText('Offline').first().isVisible(), 'the website has it', 20000);
  });
  await test('shut down by the system and opened again: no password, nothing lost', async () => {
    await until(async () => (await status()) === 'Flint: synced', 'synced'); await write('Phone/Before the end.md', 'x'); await web.waitForTimeout(4000);
    const all = await files(); await adb('shell', 'am', 'force-stop', APP); await open();
    await until(async () => (await status()) === 'Flint: synced', 'synced again', 20000); assert.deepEqual(await files(), all);
  });
  await test('300 notes arrive', async () => {
    const t = Date.now(); await js(`for (let i = 0; i < 300; i++) person.write('Many/' + i + '.md', 'number ' + i)`);
    await until(async () => (await status()) === 'Flint: synced', 'synced', 60000); console.log('  300 notes sent (ms):', Date.now() - t); await until(() => web.getByText('Many', { exact: true }).first().isVisible(), 'the website has the folder');
  });
  await test('no errors in the background', () => { assert.deepEqual(problems, []); assert.deepEqual(web.problems, []); });
} catch (e) { console.log('stopped:', e.message); results.push({ ok: false, title: 'stopped early', ms: 0, error: '' }); } finally {
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.title} (${r.ms} ms)${r.ok ? '' : `\n${r.error}`}`);
  await adb('shell', 'am', 'force-stop', APP).catch(() => {}); await adb('reverse', '--remove-all').catch(() => {}); await adb('forward', '--remove-all').catch(() => {});
  await browser.close(); server.stop(); host.close();
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
