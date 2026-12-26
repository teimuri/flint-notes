/** Setup, unlock, recovery and lock. The vault key exists only in this page's memory while unlocked, and in the Mac and Android apps where stay.ts puts it. */
import { create } from 'zustand';
import type { KdfParams, SessionResponse, StatusResponse } from '@shared/api';
import { ApiError, api, apiBase, setToken } from '../lib/api';
import {
  type UnlockSecrets, WrongKeyError, importVaultKey, newKdf, newRecoveryKey, newVaultKey, secretsFromPassword, secretsFromRecoveryKey, unwrapVaultKey, wrapVaultKey,
} from '../lib/crypto';
import { fromBase64, toBase64 } from '../lib/bytes';
import { cache } from '../lib/idb';
import { native, useServer } from '../lib/native';
import { forgetKey, keepKey, keptKey } from './stay';
import { startSync, stopSync } from './sync';

/** 'welcome' is a new app that has no server yet; 'returning' is one that has notes but does not know its server. */
export type Phase = 'starting' | 'welcome' | 'returning' | 'setup' | 'locked' | 'opening' | 'open' | 'unreachable';

interface SessionState {
  phase: Phase;
  message: string;
  loaded: number;
}
export const useSession = create<SessionState>()(() => ({ phase: 'starting', message: '', loaded: 0 }));

/** Enough to unlock offline: nothing here is useful without the password. */
interface LocalVault { vaultId: string; kdf: KdfParams; wrappedKey: string }

let kdf: KdfParams | null = null;
let notice: (message: string, noteId?: string) => void = () => {};
export const setNoticeHandler = (fn: typeof notice): void => { notice = fn; };

const LOCK_NOTE = 'flint.lockNote';
const CHANGED = 'Your password was changed on another device. Sign in with the new one.';

/** A server this app has just made. The code lets only this app create the vault there, and is forgotten once it has. */
interface NewServer { url: string; code: string; notBefore: number }
const NEW_SERVER = 'flint.newServer';
export function newServer(): NewServer | null {
  try {
    const s = JSON.parse(localStorage.getItem(NEW_SERVER) ?? 'null') as NewServer | null;
    return s && s.url === apiBase() ? s : null;
  } catch { return null; }
}
/** Remembers the code first, so closing the app at any point loses nothing. */
export async function moveIn(server: { url: string; code: string | null; freshAddress: boolean }): Promise<void> {
  // Asking for a brand new address too early makes networks remember "not found" for up to half an hour.
  if (server.code) localStorage.setItem(NEW_SERVER, JSON.stringify({ url: server.url, code: server.code, notBefore: Date.now() + (server.freshAddress ? 60_000 : 2000) } satisfies NewServer));
  else localStorage.removeItem(NEW_SERVER);
  await useServer(server.url);
}
/** Forgets which server this app uses. The encrypted copy on this device stays until another vault is opened. */
export async function leaveServer(): Promise<void> {
  localStorage.removeItem(NEW_SERVER);
  await forgetKey();
  await useServer('');
}

/** The same from inside an open vault: sends what is left, then locks. */
export async function changeVault(): Promise<void> {
  await stopSync();
  await Promise.race([api.logout(), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  await leaveServer();
}

let awake: Promise<StatusResponse> | null = null;
/** Waits for a new server to answer. Cloudflare usually needs a few minutes to switch on a new address. */
export function whenAwake(): Promise<StatusResponse> {
  awake ??= (async () => {
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await pause(Math.min(60_000, Math.max(0, (newServer()?.notBefore ?? 0) - Date.now())));
    for (;;) {
      try { return await api.status(); } catch { await pause(5000); }
    }
  })();
  return awake;
}

export async function start(): Promise<void> {
  const message = sessionStorage.getItem(LOCK_NOTE) ?? '';
  sessionStorage.removeItem(LOCK_NOTE);
  if (native && !apiBase()) {
    const known = await cache.get<LocalVault>('vault').catch(() => undefined);
    useSession.setState({ phase: known ? 'returning' : 'welcome', message });
    return;
  }
  if (newServer()) {
    // The password can be chosen while the server is still being switched on.
    useSession.setState({ phase: 'setup', message });
    return;
  }
  try {
    const status = await api.status();
    if (!status.initialized) {
      useSession.setState({ phase: 'setup', message });
      return;
    }
    kdf = status.kdf;
    const local = await cache.get<LocalVault>('vault');
    if (local && local.vaultId !== status.vaultId) await cache.clear();
    if (!await reopen(status.vaultId, true)) useSession.setState((s) => ({ phase: 'locked', message: message || s.message }));
  } catch (err) {
    const local = await cache.get<LocalVault>('vault').catch(() => undefined);
    if (local) {
      kdf = local.kdf;
      if (!await reopen(local.vaultId, false)) useSession.setState({ phase: 'locked', message: message || "You're offline. You can still unlock the copy on this device." });
    } else {
      useSession.setState({ phase: 'unreachable', message: err instanceof Error ? err.message : 'The server could not be reached' });
    }
  }
}

/** Opens the vault with the key this app kept, if it did. False when the password is needed after all. */
async function reopen(vaultId: string, online: boolean): Promise<boolean> {
  const kept = await keptKey();
  if (!kept) return false;
  if (kept.vaultId !== vaultId) { await forgetKey(); return false; }
  if (online) {
    try {
      const session = await api.login({ auth: kept.auth });
      setToken(session.token);
      await remember(session, kdf!);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        await forgetKey();
        useSession.setState({ message: CHANGED });
        return false;
      }
      // The server can't be asked right now. The copy on this device opens anyway and catches up later.
      online = false;
    }
  }
  try {
    await openVault(fromBase64(kept.key), kept, online);
    return true;
  } catch (err) {
    if (err instanceof WrongKeyError) await forgetKey();
    useSession.setState({ message: err instanceof Error ? err.message : 'The vault could not be opened' });
    return false;
  }
}

/** After the password or the recovery key was entered: the Mac and Android apps keep the key from here on. */
async function openAndKeep(rawKey: Uint8Array<ArrayBuffer>, secrets: UnlockSecrets, online: boolean): Promise<void> {
  const vaultId = (await cache.get<LocalVault>('vault').catch(() => undefined))?.vaultId;
  if (vaultId) await keepKey({ vaultId, key: toBase64(rawKey), auth: secrets.auth });
  await openVault(rawKey, secrets, online);
}

async function openVault(rawKey: Uint8Array<ArrayBuffer>, secrets: Pick<UnlockSecrets, 'auth'>, online: boolean): Promise<void> {
  const key = await importVaultKey(rawKey);
  rawKey.fill(0);
  useSession.setState({ phase: 'opening', message: '', loaded: 0 });
  await startSync({
    key,
    online,
    signIn: async () => { setToken((await api.login({ auth: secrets.auth })).token); },
    onNotice: (m, id) => notice(m, id),
    onSignedOut: () => void lock(CHANGED),
    onProgress: (loaded) => useSession.setState({ loaded }),
  });
  useSession.setState({ phase: 'open' });
}

const remember = (session: SessionResponse, params: KdfParams): Promise<unknown> =>
  cache.set('vault', { vaultId: session.vaultId, kdf: params, wrappedKey: session.wrappedKey } satisfies LocalVault);

/** Creates the keys on this device. Nothing is sent until the user confirms they saved the recovery key. */
export async function createVault(setupToken: string, password: string, recoveryKey: string): Promise<void> {
  if (newServer() && (await whenAwake()).initialized) {
    localStorage.removeItem(NEW_SERVER);
    throw new Error('This vault was already set up on another device. Close Flint, open it again and unlock it with that password.');
  }
  const params = newKdf();
  const [byPassword, byRecovery] = await Promise.all([secretsFromPassword(password, params), secretsFromRecoveryKey(recoveryKey)]);
  const raw = newVaultKey();
  const session = await api.setup({
    setupToken,
    kdf: params,
    auth: byPassword.auth,
    wrappedKey: await wrapVaultKey(raw, byPassword.wrapKey),
    recoveryAuth: byRecovery.auth,
    recoveryWrappedKey: await wrapVaultKey(raw, byRecovery.wrapKey),
  });
  localStorage.removeItem(NEW_SERVER);
  kdf = params;
  setToken(session.token);
  await cache.clear();
  await remember(session, params);
  await openAndKeep(raw, byPassword, true);
}

export async function unlock(password: string): Promise<void> {
  if (!kdf) throw new Error('The vault is not ready yet');
  let secrets = await secretsFromPassword(password, kdf);
  try {
    const session = await api.login({ auth: secrets.auth }).catch(async (err: unknown) => {
      // The password may have been changed since this page loaded, which also changes the salt.
      if (!(err instanceof ApiError) || err.status !== 403) throw err;
      const status = await api.status();
      if (!status.initialized || status.kdf.salt === kdf!.salt) throw err;
      kdf = status.kdf;
      secrets = await secretsFromPassword(password, kdf);
      return api.login({ auth: secrets.auth });
    });
    setToken(session.token);
    const raw = await unwrapVaultKey(session.wrappedKey, secrets.wrapKey);
    await remember(session, kdf);
    await openAndKeep(raw, secrets, true);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 0) throw err;
    const local = await cache.get<LocalVault>('vault');
    if (!local) throw err;
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = await unwrapVaultKey(local.wrappedKey, secrets.wrapKey);
    } catch (e) {
      throw e instanceof WrongKeyError ? new Error('That password is not correct') : e;
    }
    await openAndKeep(raw, secrets, false);
  }
}

/** Proves ownership with the recovery key, then replaces the password. The vault itself is not re-encrypted. */
export async function resetPassword(recoveryKey: string, newPassword: string): Promise<void> {
  const byRecovery = await secretsFromRecoveryKey(recoveryKey);
  const session = await api.login({ recoveryAuth: byRecovery.auth });
  const raw = await unwrapVaultKey(session.wrappedKey, byRecovery.wrapKey);
  await replacePassword(raw, newPassword, { recoveryAuth: byRecovery.auth }, true);
}

export async function changePassword(current: string, next: string): Promise<void> {
  const secrets = await secretsFromPassword(current, kdf!);
  const session = await api.login({ auth: secrets.auth });
  const raw = await unwrapVaultKey(session.wrappedKey, secrets.wrapKey);
  await replacePassword(raw, next, { auth: secrets.auth }, false);
}

async function replacePassword(raw: Uint8Array<ArrayBuffer>, password: string, proof: { auth: string } | { recoveryAuth: string }, open: boolean): Promise<void> {
  const params = newKdf();
  const secrets = await secretsFromPassword(password, params);
  const session = await api.changePassword({ proof, kdf: params, auth: secrets.auth, wrappedKey: await wrapVaultKey(raw, secrets.wrapKey) });
  kdf = params;
  setToken(session.token);
  await remember(session, params);
  if (open) await openAndKeep(raw, secrets, true);
  else {
    raw.fill(0);
    // The running session signs in with the old password if its token expires, so reopen with the new one.
    await lock('Password changed. Sign in with your new password.');
  }
}

/** Replaces the recovery key. The old one stops working at once. */
export async function replaceRecoveryKey(password: string): Promise<string> {
  const secrets = await secretsFromPassword(password, kdf!);
  const session = await api.login({ auth: secrets.auth });
  setToken(session.token);
  const raw = await unwrapVaultKey(session.wrappedKey, secrets.wrapKey);
  const recoveryKey = newRecoveryKey();
  const next = await secretsFromRecoveryKey(recoveryKey);
  await api.changeRecoveryKey({ proof: { auth: secrets.auth }, recoveryAuth: next.auth, recoveryWrappedKey: await wrapVaultKey(raw, next.wrapKey) });
  raw.fill(0);
  return recoveryKey;
}

let locking = false;
/** Saves what it can, then reloads the page so no decrypted text or key survives in memory. The app forgets its copy of the key, too. */
export async function lock(message = ''): Promise<void> {
  if (locking) return;
  locking = true;
  try {
    await forgetKey();
    await stopSync();
    await Promise.race([api.logout(), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  } finally {
    if (message) sessionStorage.setItem(LOCK_NOTE, message);
    location.reload();
  }
}
