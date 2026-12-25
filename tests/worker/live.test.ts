import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AUTH, RECOVERY_AUTH, type Server, WRAPPED, kdf, startServer } from './harness';

let s: Server;
let base: string;
let token: string;
beforeAll(async () => {
  s = await startServer();
  base = String((await s.server.listen()).url).replace(/^http/, 'ws').replace(/\/$/, '');
  token = (await s.setup()).body.token;
});
afterAll(async () => { await s.server.close(); });

async function join(device: string, auth = token) {
  const ws = new WebSocket(`${base}/api/live?device=${device}`, ['flint', auth]);
  const got: string[] = [];
  ws.onmessage = (e) => { got.push(String(e.data)); };
  await new Promise<void>((ok, fail) => { ws.onopen = () => ok(); ws.onerror = () => fail(new Error('refused')); });
  return { ws, got };
}

it('refuses connections without a valid session', async () => {
  await expect(join('device-aaaa', 'z'.repeat(43))).rejects.toThrow('refused');
  expect((await s.call('GET', 'live?device=device-aaaa')).status).toBe(426);
});

it('tells the other devices, and only them, the number of the change', async () => {
  const [a, b] = [await join('device-aaaa'), await join('device-bbbb')];
  a.ws.send('ping');
  await vi.waitFor(() => expect(a.got).toEqual(['pong']));
  const res = await s.call('POST', 'items', { from: 'device-aaaa', ops: [{ id: 'x', base: 0, data: 'secret', trashedAt: 5, blob: null }] });
  const { results } = (await res.json()) as { results: { rev: number }[] };
  await vi.waitFor(() => expect(b.got).toEqual([String(results[0]!.rev)]));
  await s.call('POST', 'items/purge', { from: 'device-aaaa', ids: ['x'] });
  await vi.waitFor(() => expect(b.got.length).toBe(2));
  expect(Number(b.got[1])).toBeGreaterThan(results[0]!.rev);
  expect(a.got).toEqual(['pong']);
  a.ws.close(); b.ws.close();
});

it('ends every connection when the password changes', async () => {
  const a = await join('device-cccc');
  const res = await s.call('POST', 'password', { proof: { recoveryAuth: RECOVERY_AUTH }, kdf, auth: AUTH.replaceAll('a', 'b'), wrappedKey: WRAPPED });
  expect(res.status).toBe(200);
  await vi.waitFor(() => expect(a.got).toEqual(['bye']));
  expect(a.ws.readyState).toBeGreaterThanOrEqual(2);
});
