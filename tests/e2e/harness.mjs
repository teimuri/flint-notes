/** Starts a private copy of the server (own port, own empty databases) and a browser for one group of tests. */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { configWithR2 } from '../r2.mjs';

const WRANGLER = 'node_modules/wrangler/bin/wrangler.js';
export const PASSWORD = 'test vault password 42';
export const OUT = join(process.cwd(), 'tests/e2e/out');
mkdirSync(OUT, { recursive: true });

const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** Creates empty databases once. Each server then gets its own copy. */
export async function prepareTemplate() {
  const dir = mkdtempSync(join(tmpdir(), 'flint-e2e-template-'));
  // The main database plus the first storage database are enough: the storage manager fills them in order.
  // One at a time, because two processes cannot open the same folder.
  for (const [name, file] of [['flint-main', 'main/0001_init'], ['flint-main', 'main/0002_bucket'], ['flint-files-1', 'storage/0001_init']]) {
    const child = spawn('node', [WRANGLER, 'd1', 'execute', name, '--local', '--persist-to', dir, '--file', `migrations/${file}.sql`, '--yes'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    const code = await new Promise((resolve) => child.on('exit', resolve));
    if (code !== 0) throw new Error(`Could not prepare the test databases:\n${log}`);
  }
  return dir;
}

/** Tests never look for real updates. */
const NOWHERE = { RELEASES: 'http://127.0.0.1:9', CLOUDFLARE_API: 'http://127.0.0.1:9' };
export async function startServer(template, vars = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'flint-e2e-'));
  const own = template ?? await prepareTemplate();
  cpSync(own, dir, { recursive: true });
  if (!template) rmSync(own, { recursive: true, force: true });
  const port = await freePort();
  const inspector = await freePort();
  const child = spawn('node', [WRANGLER, 'dev', ...(process.env.FLINT_TEST_R2 ? ['--config', configWithR2()] : []), '--port', String(port), '--inspector-port', String(inspector), '--ip', '127.0.0.1', '--persist-to', dir, '--show-interactive-dev-session=false', ...Object.entries({ SETUP_TOKEN: 'e2e-setup', ...NOWHERE, ...vars }).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const url = `http://localhost:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/status`)).ok) break; } catch { /* not up yet */ }
    if (i > 120 || child.exitCode !== null) { child.kill(); throw new Error(`The server did not start:\n${log}`); }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { url, log: () => log, stop: () => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}

export const launch = () => chromium.launch({ channel: 'chrome' });

export async function newPage(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, ...options });
  // Copying is recorded instead of touching the clipboard of whoever runs the tests.
  await context.addInitScript(() => { window.copied = []; if (navigator.clipboard) navigator.clipboard.writeText = async (t) => { window.copied.push(t); }; });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`page error: ${e.message}\n${e.stack?.split('\n').slice(1, 4).join('\n')}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) page.problems.push(`console: ${m.text()}`); });
  return page;
}

/** Creates the vault through the setup screens and returns the recovery key shown. */
export async function createVault(page, url) {
  await page.goto(`${url}/#setup=e2e-setup`);
  await page.getByLabel('New Master Password').fill(PASSWORD);
  await page.getByLabel('Repeat it').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  const key = (await page.locator('.recovery code span').allInnerTexts()).join('-');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create vault' }).click();
  await page.locator('.shell, .phone').waitFor();
  return key;
}
export async function unlock(page) {
  await page.getByLabel('Master Password', { exact: true }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.locator('.shell, .phone').waitFor();
}
/** How far the open note can scroll, compared with the height of its pane. */
export const scrollRoom = (page) => page.evaluate(() => { const s = document.querySelector('.pane.is-focused .note-scroll, .phone .note-scroll'); return { blank: s.scrollHeight - s.clientHeight, pane: s.clientHeight }; });
export const saved = (page) => page.locator('.sync.is-saved').first().waitFor({ state: 'attached' });
/** Pastes text or a file into the editor, as a real paste event would. */
export async function paste(page, text, file) {
  await page.locator('.pane.is-focused .cm-content').focus();
  await page.evaluate(({ text, file }) => {
    const data = new DataTransfer();
    if (text) data.setData('text/plain', text);
    if (file) data.items.add(new File([Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))], file.name, { type: file.type }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { text, file });
}
export async function openNote(page, name) {
  await page.keyboard.press('ControlOrMeta+o');
  await page.getByPlaceholder('Find or create a note').fill(name);
  await page.locator('.picker-row.is-active', { hasText: name }).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await until(async () => (await page.locator('.pane.is-focused textarea.note-title').inputValue()).startsWith(name), `"${name}" opens`);
}
export async function lockVault(page) {
  await page.keyboard.press('ControlOrMeta+Shift+l');
  await page.getByRole('heading', { name: 'Unlock your vault' }).waitFor();
}
/** Waits until a check passes. */
export async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) throw new Error(`Timed out: ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
    await new Promise((r) => setTimeout(r, 60));
  }
}
/** The Markdown of the open note, read from the editor itself. */
export const source = (page) => page.evaluate(() => { const el = document.querySelector('.pane.is-focused .cm-content'); return el.cmTile?.view?.state.doc.toString() ?? el.cmView?.view?.state.doc.toString(); });
/** Makes a note through the app and types its text into the editor. */
export async function writeNote(page, name, body) {
  await page.keyboard.press('ControlOrMeta+Alt+n');
  const title = page.locator('.pane.is-focused textarea.note-title');
  await until(async () => /^Untitled/.test(await title.inputValue()), 'an empty note opens');
  await title.fill(name);
  await title.press('Enter');
  if (body !== undefined) await paste(page, body);
}

/* ---- Notes made from a template that asks for a name and a parent ---- */
const nameBox = (page) => page.getByLabel('Name of the new note');
export const noteTemplate = (page) => page.locator('.setting', { hasText: 'Every new note starts from it' }).locator('input');
export async function fileSettings(page) { await page.keyboard.press('ControlOrMeta+,'); await page.getByRole('button', { name: 'Files and templates' }).click(); }
export async function useStarterTemplate(page) {
  await fileSettings(page);
  await page.getByRole('button', { name: 'Set up names, parents and sub-content' }).click();
  await until(async () => (await noteTemplate(page).inputValue()) === 'Note template', 'the new template is chosen');
}
export async function askForNote(page) {
  await page.keyboard.press('ControlOrMeta+Alt+n');
  await nameBox(page).waitFor();
  await until(() => nameBox(page).evaluate((n) => n === document.activeElement), 'the name can be typed at once');
}
/** Makes a note with the keyboard only: name, Enter, part of the parent's name, Enter. Then types its text. */
export async function makeNote(page, name, parent = '', text = '') {
  await askForNote(page);
  await page.keyboard.type(name); await page.keyboard.press('Enter');
  if (parent) { await page.keyboard.type(parent); await page.locator('.picker-row.is-active', { hasText: parent }).waitFor(); }
  await page.keyboard.press('Enter');
  await until(async () => (await page.locator('.pane.is-focused textarea.note-title').inputValue()) === name, `"${name}" opens`);
  await until(() => page.evaluate(() => !!document.activeElement.closest('.cm-content')), 'the cursor is in the text');
  if (text) await page.keyboard.type(text);
}

export function suite(name) {
  const results = [];
  const state = { page: null };
  return {
    results, state,
    async test(title, fn) {
      // Three failures in a row mean something shared is broken; waiting for every other timeout would teach nothing.
      if (results.slice(-3).filter((r) => !r.ok).length === 3) { results.push({ name, title, ok: false, ms: 0, error: 'Skipped after three failures in a row' }); return; }
      const t = Date.now();
      try { await fn(); results.push({ name, title, ok: true, ms: Date.now() - t }); }
      catch (e) {
        await state.page?.screenshot({ path: `${OUT}/failed-${name.replace(/\W+/g, '-')}-${results.length}.png` }).catch(() => {});
        results.push({ name, title, ok: false, ms: Date.now() - t, error: e.stack?.split('\n').slice(0, 14).join('\n') ?? String(e) });
      }
    },
  };
}
