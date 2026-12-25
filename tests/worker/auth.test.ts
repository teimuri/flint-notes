import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH, RECOVERY_AUTH, RECOVERY_WRAPPED, type Server, WRAPPED, kdf, startServer } from './harness';
import { version } from '../../package.json';
import { SERVER_REVISION } from '../../shared/api';

let s: Server;
beforeAll(async () => { s = await startServer(); });
afterAll(async () => { await s.server.close(); });

describe('setup and sign-in', () => {
  it('reports an empty vault, then refuses setup without the right code', async () => {
    expect(await (await s.call('GET', 'status')).json()).toEqual({ server: SERVER_REVISION, version, initialized: false });
    const body = { setupToken: 'nope', kdf, auth: AUTH, wrappedKey: WRAPPED, recoveryAuth: RECOVERY_AUTH, recoveryWrappedKey: RECOVERY_WRAPPED };
    expect((await s.call('POST', 'setup', body)).status).toBe(403);
    expect(await (await s.call('GET', 'status')).json()).toEqual({ server: SERVER_REVISION, version, initialized: false });
  });

  it('sets up once and never again', async () => {
    const { res, body } = await s.setup();
    expect(res.status).toBe(200);
    const again = await s.call('POST', 'setup', { setupToken: 'code', kdf, auth: AUTH, wrappedKey: WRAPPED, recoveryAuth: RECOVERY_AUTH, recoveryWrappedKey: RECOVERY_WRAPPED });
    expect(again.status).toBe(409);
    const status = (await (await s.call('GET', 'status')).json()) as Record<string, unknown>;
    expect(status.initialized).toBe(true);
    expect(JSON.stringify(status)).not.toContain(WRAPPED);
    s.setToken(body.token);
  });

  it('protects every data endpoint', async () => {
    for (const [m, p] of [['GET', 'items'], ['POST', 'items'], ['POST', 'items/purge'], ['POST', 'blobs'], ['GET', 'blobs/1/0'], ['PUT', 'blobs/1/0'], ['POST', 'blobs/1/complete'], ['GET', 'storage']] as const) {
      const none = await s.call(m, p, m === 'GET' ? undefined : {}, { token: null });
      const bad = await s.call(m, p, m === 'GET' ? undefined : {}, { token: 'z'.repeat(43) });
      expect([p, none.status, bad.status]).toEqual([p, 401, 401]);
    }
  });

  it('signs in with the password and with the recovery key, returning the matching envelope', async () => {
    const pw = (await (await s.call('POST', 'login', { auth: AUTH })).json()) as { wrappedKey: string };
    const rk = (await (await s.call('POST', 'login', { recoveryAuth: RECOVERY_AUTH })).json()) as { wrappedKey: string };
    expect(pw.wrappedKey).toBe(WRAPPED);
    expect(rk.wrappedKey).toBe(RECOVERY_WRAPPED);
  });

  it('never stores usable credentials or tokens', async () => {
    const vault = await s.env.DB_MAIN.prepare('SELECT * FROM vault').first();
    const sessions = await s.env.DB_MAIN.prepare('SELECT * FROM sessions').all();
    const dump = JSON.stringify([vault, sessions.results]);
    expect(dump).not.toContain(AUTH);
    expect(dump).not.toContain(RECOVERY_AUTH);
  });

  it('ends a session on logout', async () => {
    const { token } = (await (await s.call('POST', 'login', { auth: AUTH })).json()) as { token: string };
    expect((await s.call('GET', 'items', undefined, { token })).status).toBe(200);
    await s.call('POST', 'logout', undefined, { token });
    expect((await s.call('GET', 'items', undefined, { token })).status).toBe(401);
  });

  it('changes the password with a recovery proof and signs out other sessions', async () => {
    const old = (await (await s.call('POST', 'login', { auth: AUTH })).json()) as { token: string };
    const denied = await s.call('POST', 'password', { proof: { recoveryAuth: 'q'.repeat(43) }, kdf, auth: 'b'.repeat(43), wrappedKey: 'n'.repeat(80) });
    expect(denied.status).toBe(403);
    const res = await s.call('POST', 'password', { proof: { recoveryAuth: RECOVERY_AUTH }, kdf, auth: 'b'.repeat(43), wrappedKey: 'n'.repeat(80) });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    expect((await s.call('GET', 'items', undefined, { token })).status).toBe(200);
    expect((await s.call('GET', 'items', undefined, { token: old.token })).status).toBe(401);
    expect((await s.call('POST', 'login', { auth: AUTH })).status).toBe(403);
    expect(((await (await s.call('POST', 'login', { auth: 'b'.repeat(43) })).json()) as any).wrappedKey).toBe('n'.repeat(80));
  });

  it('replaces the recovery key only with the current password', async () => {
    const next = { recoveryAuth: 'k'.repeat(43), recoveryWrappedKey: 'm'.repeat(80) };
    expect((await s.call('POST', 'recovery-key', { proof: { auth: AUTH }, ...next })).status).toBe(403);
    expect((await s.call('POST', 'recovery-key', { proof: { auth: 'b'.repeat(43) }, ...next })).status).toBe(200);
    expect((await s.call('POST', 'login', { recoveryAuth: RECOVERY_AUTH })).status).toBe(403);
    expect((await s.call('POST', 'login', { recoveryAuth: next.recoveryAuth })).status).toBe(200);
  });

  it('throttles repeated wrong passwords without unbounded writes', async () => {
    const headers = { 'CF-Connecting-IP': '203.0.113.9' };
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await s.call('POST', 'login', { auth: 'wrong' }, { headers })).status);
    expect(codes.slice(0, 5)).toEqual([403, 403, 403, 403, 403]);
    expect(codes.at(-1)).toBe(429);
    const last = await s.call('POST', 'login', { auth: 'b'.repeat(43) }, { headers });
    expect(last.status).toBe(429);
    expect(Number(last.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(last.headers.get('X-D1-Usage')!.split(',')[1]).toBe('0');
  });

  it('answers only known native-shell origins with CORS headers', async () => {
    const ok = await s.call('GET', 'status', undefined, { headers: { Origin: 'capacitor://localhost' } });
    const no = await s.call('GET', 'status', undefined, { headers: { Origin: 'https://evil.example' } });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('capacitor://localhost');
    expect(no.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('without a setup code', () => {
  it('stays closed', async () => {
    const closed = await startServer({ SETUP_TOKEN: '' });
    const { res } = await closed.setup();
    expect(res.status).toBe(403);
    await closed.server.close();
  });
});
