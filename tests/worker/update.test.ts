import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Server, startServer } from './harness';

/** Notes what reaches "Cloudflare" and "GitHub", and answers what the test wants. */
const seen: { method: string; url: string; auth?: string; type?: string; body: string }[] = [];
let answer = { status: 200, body: '{"success":true}' };
const outside = createServer((req, res) => {
  const parts: Buffer[] = []; req.on('data', (d: Buffer) => parts.push(d));
  req.on('end', () => { seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(parts).toString() }); res.writeHead(answer.status, { 'content-type': 'text/plain' }).end(answer.body); });
});
const KEY = 'cloudflare-key-0123456789-0123456789';
let s: Server;
beforeAll(async () => {
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  s = await startServer({ SETUP_TOKEN: 'code', CLOUDFLARE_API: `${base}/client/v4`, RELEASES: `${base}/releases` });
  await s.setup();
});
afterAll(async () => { await s.server.close(); outside.close(); });

describe('updating from a browser', () => {
  it('passes a request on to Cloudflare, with its real answer', async () => {
    answer = { status: 403, body: '{"success":false}' };
    const res = await s.call('POST', 'cloudflare/accounts/1/d1/database?per_page=5', { name: 'ünï' }, { headers: { 'X-Cloudflare-Key': KEY, 'Content-Type': 'application/json' } });
    expect([res.status, res.headers.get('X-Cloudflare-Status'), await res.text()]).toEqual([200, '403', '{"success":false}']);
    expect(seen.at(-1)).toEqual({ method: 'POST', url: '/client/v4/accounts/1/d1/database?per_page=5', auth: `Bearer ${KEY}`, type: 'application/json', body: '{"name":"ünï"}' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
  it('is only for someone who is signed in, and only with a key', async () => {
    const before = seen.length; const headers = { 'X-Cloudflare-Key': KEY };
    expect((await s.call('GET', 'cloudflare/accounts', undefined, { token: null, headers })).status).toBe(401);
    expect((await s.call('GET', 'release/release/latest.json', undefined, { token: null })).status).toBe(401);
    expect((await s.call('GET', 'cloudflare/accounts')).status).toBe(400);
    expect((await s.call('DELETE', 'cloudflare/accounts/1', undefined, { headers })).status).toBeGreaterThanOrEqual(404);
    expect(seen.length).toBe(before);
  });
  it('fetches releases and nothing else', async () => {
    answer = { status: 200, body: 'zip' };
    const res = await s.call('GET', 'release/web-1.4.0/flint-web.zip');
    expect([res.status, await res.text(), seen.at(-1)!.url, seen.at(-1)!.auth]).toEqual([200, 'zip', '/releases/web-1.4.0/flint-web.zip', undefined]);
    const before = seen.length;
    for (const path of ['release/main/README.md', 'release/web-1.4.0/%2e%2e/%2e%2e/x', 'release/']) expect((await s.call('GET', path)).status).toBe(404);
    expect(seen.length).toBe(before);
  });
  // That it does not follow redirects is checked in tests/e2e/update.mjs, because this harness follows them itself.
  it('says when the releases cannot be reached', async () => {
    answer = { status: 500, body: '' };
    expect((await s.call('GET', 'release/release/latest.json')).status).toBe(502);
    expect(seen.at(-1)!.url).toBe('/releases/release/latest.json');
  });
});
