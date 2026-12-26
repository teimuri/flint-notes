/** Browser tests. Usage: npm run test:e2e [group…]   Groups run side by side, each with its own server and databases. */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { testKey } from '../services.mjs';
import { launch, prepareTemplate, startServer } from './harness.mjs';

const GROUPS = ['editor', 'devices', 'workspace', 'organize', 'templates', 'dataview', 'tables', 'access', 'phone', 'update'];
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const started = Date.now();
const build = process.argv.includes('--no-build') ? Promise.resolve(0)
  : new Promise((resolve) => { spawn('npx', ['vite', 'build', '--logLevel', 'error'], { stdio: 'inherit', env: { ...process.env, VITE_RELEASE_KEY: testKey().publicKey } }).on('exit', resolve); });
const [code, template] = await Promise.all([build, prepareTemplate()]);
if (code !== 0) process.exit(1);
const queue = GROUPS.filter((g) => !wanted.length || wanted.includes(g));
let failed = 0;
let passed = 0;
async function worker() {
  for (let group; (group = queue.shift()); ) {
    const suite = await import(`./${group}.mjs`);
    let server; let browser; let outside;
    try {
      outside = await suite.prepare?.();
      [server, browser] = await Promise.all([startServer(template, outside?.vars), launch()]);
      const results = await suite.run({ browser, url: server.url, outside });
      console.log(`\n${suite.name}`);
      for (const r of results) {
        console.log(`  ${r.ok ? '✓' : '✗'} ${r.title} (${r.ms} ms)`);
        if (r.ok) passed++; else { failed++; console.log(r.error.replace(/^/gm, '      ')); }
      }
    } catch (e) { failed++; console.log(`\n${suite.name}\n  ✗ stopped early\n${e.stack}`); }
    await browser?.close();
    server?.stop();
    await outside?.stop();
  }
}
await Promise.all([worker(), worker(), worker()]);
rmSync(template, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
