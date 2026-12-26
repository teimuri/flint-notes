/** Staying unlocked in the apps: what is kept, when it opens the vault, and when it is forgotten. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ kept: null as string | null, handedOver: false, stored: new Map<string, unknown>(), login: vi.fn(), status: vi.fn(), startSync: vi.fn() }));
vi.mock('../../src/lib/native', () => ({
  native: 'mac', shell: 2, tell: () => {},
  ask: async (name: string, data?: { text: string }) => {
    if (name === 'keep') { app.kept = data!.text; return true; }
    if (name === 'forget') { app.kept = null; return true; }
    if (name === 'kept') { if (app.handedOver) return null; app.handedOver = true; return app.kept; }
    throw new Error(name);
  },
}));
vi.mock('../../src/lib/idb', () => ({ cache: { get: async (k: string) => app.stored.get(k), set: async (k: string, v: unknown) => { app.stored.set(k, v); }, clear: async () => { app.stored.clear(); } } }));
vi.mock('../../src/vault/sync', () => ({ startSync: app.startSync, stopSync: async () => {} }));
vi.mock('../../src/lib/api', async (original) => {
  const real = await original<typeof import('../../src/lib/api')>();
  return { ...real, apiBase: () => 'https://x.test', setToken: () => {}, api: { ...real.api, status: app.status, login: app.login, logout: async () => ({ ok: true }) } };
});

const storage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const reload = vi.fn();
const kdf = { salt: 'AAAAAAAAAAAAAAAAAAAAAA==' };
const KEPT = { vaultId: 'v1', key: btoa('k'.repeat(32)), auth: 'proof' };

async function startApp(kept: unknown = KEPT) {
  vi.resetModules();
  app.kept = kept ? JSON.stringify(kept) : null; app.handedOver = false;
  const { ApiError } = await import('../../src/lib/api');
  const { WrongKeyError } = await import('../../src/lib/crypto');
  const session = await import('../../src/vault/session');
  return { ...session, ApiError, WrongKeyError, state: () => session.useSession.getState() };
}

describe('staying unlocked', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', storage()); vi.stubGlobal('sessionStorage', storage()); vi.stubGlobal('location', { reload });
    reload.mockReset(); app.startSync.mockReset(); app.startSync.mockResolvedValue(undefined);
    app.status.mockReset(); app.status.mockResolvedValue({ initialized: true, vaultId: 'v1', kdf });
    app.login.mockReset(); app.login.mockResolvedValue({ token: 't', vaultId: 'v1', wrappedKey: 'w' });
    app.stored.clear(); app.stored.set('vault', { vaultId: 'v1', kdf, wrappedKey: 'w' });
  });

  it('opens by itself with the kept key, and leaves what is kept as it is', async () => {
    const s = await startApp(); await s.start();
    expect(s.state().phase).toBe('open');
    expect(app.login).toHaveBeenCalledWith({ auth: 'proof' });
    expect(app.startSync.mock.calls[0]![0]).toMatchObject({ online: true });
    expect(app.kept).toBe(JSON.stringify(KEPT));
  });
  it('asks for the password when nothing is kept, or what is kept makes no sense', async () => {
    for (const kept of [null, {}, { vaultId: 'v1' }]) { const s = await startApp(kept); await s.start(); expect(s.state().phase).toBe('locked'); }
  });
  it('opens without a connection', async () => {
    const s = await startApp(); app.status.mockRejectedValue(new s.ApiError(0, 'offline')); await s.start();
    expect(s.state().phase).toBe('open');
    expect(app.login).not.toHaveBeenCalled();
    expect(app.startSync.mock.calls[0]![0]).toMatchObject({ online: false });
  });
  it('opens the copy on this device when the connection breaks while signing in', async () => {
    const s = await startApp(); app.login.mockRejectedValue(new s.ApiError(0, 'offline')); await s.start();
    expect(s.state().phase).toBe('open');
    expect(app.startSync.mock.calls[0]![0]).toMatchObject({ online: false });
    expect(app.kept).not.toBeNull();
  });
  it('forgets the key and says why when the password was changed on another device', async () => {
    const s = await startApp(); app.login.mockRejectedValue(new s.ApiError(403, 'no')); await s.start();
    expect(s.state()).toMatchObject({ phase: 'locked', message: expect.stringContaining('changed on another device') });
    expect(app.kept).toBeNull(); expect(app.startSync).not.toHaveBeenCalled();
  });
  it('forgets the key of another vault', async () => {
    const s = await startApp({ ...KEPT, vaultId: 'v0' }); await s.start();
    expect(s.state().phase).toBe('locked'); expect(app.kept).toBeNull(); expect(app.login).not.toHaveBeenCalled();
  });
  it('forgets a key that does not fit, but not because of another problem', async () => {
    let s = await startApp(); app.startSync.mockRejectedValue(new s.WrongKeyError()); await s.start();
    expect(s.state().phase).toBe('locked'); expect(app.kept).toBeNull();
    s = await startApp(); app.startSync.mockRejectedValue(new Error('the disk is full')); await s.start();
    expect(s.state()).toMatchObject({ phase: 'locked', message: 'the disk is full' }); expect(app.kept).not.toBeNull();
  });
  it('forgets the key when the vault is locked', async () => {
    const s = await startApp(); await s.start(); await s.lock();
    expect(app.kept).toBeNull(); expect(reload).toHaveBeenCalledOnce();
  });
  it('can be turned off, which forgets the key at once', async () => {
    const s = await startApp(); const stay = await import('../../src/vault/stay');
    expect(stay.staysUnlocked()).toBe(true);
    await stay.setStaysUnlocked(false);
    expect(app.kept).toBeNull(); expect(stay.staysUnlocked()).toBe(false);
    await stay.keepKey(KEPT); expect(app.kept).toBeNull();
    await s.start(); expect(s.state().phase).toBe('locked');
  });
});
