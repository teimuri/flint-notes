/**
 * The link between the interface and the Mac or Android app around it. In a browser `native` is null and nothing here runs.
 * The app answers each message with a value; see native/mac and native/android for the other side.
 */
export type NativePlatform = 'mac' | 'android';
function detect(): NativePlatform | null {
  if (typeof window === 'undefined') return null;
  if ((window as unknown as Partial<MacWindow>).webkit?.messageHandlers?.flint) return 'mac';
  return (window as unknown as Partial<AndroidWindow>).FlintAndroid ? 'android' : null;
}

interface MacWindow { webkit: { messageHandlers: { flint: { postMessage: (m: unknown) => Promise<unknown> } } } }
interface AndroidWindow { FlintAndroid: { post: (id: number, name: string, data: string) => void } }
/** Called by the apps. */
export interface AppHooks { run: (command: string) => void; flush: () => Promise<void>; back: () => boolean; reply?: (id: number, value: unknown) => void }

export const native = detect();

/** The apps write a few facts into the page. */
const fact = (name: string): string => (native && document.querySelector<HTMLMetaElement>(`meta[name="flint-${name}"]`)?.content) || '';
/** The server this app belongs to, or nothing before the first setup. The app allows no other server. */
export const serverAddress = fact('server');
/** What this app can do, see SHELL in shared/release.ts. */
export const shell = Number(fact('shell'));
/** The version of the app itself, which can be older than the interface it shows. Known since 1.7. */
export const appVersion = fact('app');
/** Why this app cannot replace itself where it is now, or nothing. */
export const appFixed = fact('fixed');
/** A version that did not work on this device, so the app went back to the one before. */
export const failedVersion = fact('failed');

let nextId = 0;
const waiting = new Map<number, (value: unknown) => void>();
export function reply(id: number, value: unknown): void { waiting.get(id)?.(value); waiting.delete(id); }

export function ask<T = unknown>(name: string, data: Record<string, unknown> = {}): Promise<T | null> {
  if (native === 'mac') return (window as unknown as MacWindow).webkit.messageHandlers.flint.postMessage({ message: name, data }) as Promise<T | null>;
  if (native === 'android') {
    return new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve as (value: unknown) => void);
      (window as unknown as AndroidWindow).FlintAndroid.post(id, name, JSON.stringify(data));
    });
  }
  return Promise.resolve(null);
}
/** Points the app at a server, or at none, and starts over there. */
export async function useServer(url: string): Promise<void> {
  if (!await ask<boolean>('server', { url })) throw new Error('That address is not valid');
  location.reload();
}

/** Hands a signed version to the app, which checks it and shows it after a restart. */
export async function installHere(signed: string, zip: Uint8Array): Promise<void> {
  const problem = await ask<string>('install', { signed, zip: base64(zip) });
  if (problem !== '') throw new Error(problem ?? 'This app cannot install the update.');
}

/** Lets the app download and check a whole new app from a signed release. It takes its place after a restart. */
export async function replaceApp(signed: string): Promise<void> {
  const problem = await ask<string>('replace', { signed });
  if (problem !== '') throw new Error(problem ?? 'This app cannot install the update.');
}

export interface Proxy { kind: 'socks' | 'http'; host: string; port: number }
/** Only the Mac app has this. */
export const getProxy = (): Promise<Proxy | null> => ask<Proxy>('proxy');
export async function setProxy(proxy: Proxy | null): Promise<void> {
  if (!await ask<boolean>('set-proxy', { ...proxy })) throw new Error('That proxy address is not valid');
}

export function tell(name: string, data?: Record<string, unknown>): void { if (native) void ask(name, data).catch(() => {}); }

const PIECE = 3 * 256 * 1024;
function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Asks where to save, then writes straight to that place in pieces. Resolves to false if the person cancels. */
export async function saveWithApp(blob: Blob, name: string): Promise<boolean> {
  const id = await ask<number>('save', { name, type: blob.type || 'application/octet-stream' });
  if (!id) return false;
  for (let at = 0; at < blob.size; at += PIECE) {
    const ok = await ask<boolean>('save-piece', { id, base64: base64(new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer())) });
    if (!ok) { await ask('save-end', { id, failed: true }); throw new Error('The file could not be written'); }
  }
  if (!await ask<boolean>('save-end', { id })) throw new Error('The file could not be written');
  return true;
}
