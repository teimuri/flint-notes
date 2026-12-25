/** Finds, checks and opens new versions of the server and the web version. They are published in the project's public repository. */
import { unzipSync } from 'fflate';
import { LATEST, RELEASES, RELEASE_KEY, packageOf } from '@shared/release';
import { api } from './api';
import { Cloudflare, type Package, appTransport } from './cloudflare';
import { ask, native } from './native';

export interface Release { format: number; version: string; sha256: string; size: number; date: string; notes: string[] }
export interface Opened { pack: Package; file: (path: string) => Promise<Uint8Array> }
/** A version that is newer than the one on the server. */
export interface Offer { version: string; notes: string[]; open: () => Promise<Opened> }
/** `installed` is empty for servers from before 1.4, which do not say. */
export interface Standing { installed: string; offer: Offer | null; problem: string }

/** Raised when a package can no longer be installed the way this version of Flint does it. */
const FORMAT = 1;
export type Get = (path: string) => Promise<Uint8Array>;
/** The apps ask themselves. A web page is not allowed to, so there the person's own server fetches the files. */
const get: Get = async (path) => {
  if (!native) return api.release(path);
  const r = await ask<{ status: number; base64: string }>('release', { path: `${new URL(RELEASES).pathname}/${path}` });
  if (r?.status !== 200) throw new Error("Can't reach the place where updates are published");
  return bytes(r.base64);
};

const bytes = (base64: string): Uint8Array<ArrayBuffer> => { const s = atob(base64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };
const parts = (version: string): number[] => version.split('.').map(Number);
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

const FORGED = 'This update is not signed by the people who make Flint. It was not installed.';
export async function latestRelease(from: Get = get, key: string = import.meta.env.VITE_RELEASE_KEY || RELEASE_KEY): Promise<Release> {
  let signed: { release: string; signature: string };
  try { signed = JSON.parse(new TextDecoder().decode(await from(LATEST))) as typeof signed; } catch (err) { throw err instanceof SyntaxError ? new Error('The list of updates could not be read') : err; }
  const publicKey = await crypto.subtle.importKey('spki', bytes(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const good = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, bytes(String(signed.signature)), new TextEncoder().encode(String(signed.release))).catch(() => false);
  if (!good) throw new Error(FORGED);
  const release = JSON.parse(signed.release) as Release;
  if (release.format > FORMAT) throw new Error('The newest version needs a newer Flint app. Install the latest Flint on this device first.');
  return release;
}

export async function openRelease(release: Release, from: Get = get): Promise<Opened> {
  const zip = await from(packageOf(release.version)) as Uint8Array<ArrayBuffer>;
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', zip))].map((n) => n.toString(16).padStart(2, '0')).join('');
  if (sum !== release.sha256) throw new Error('The update did not arrive in one piece. Try again in a few minutes.');
  const files = unzipSync(zip);
  const file = async (path: string) => { const data = files[path.slice(1)]; if (!data) throw new Error('The update is incomplete.'); return data; };
  return { pack: await Cloudflare.pack({ ...appTransport, file }), file };
}

/** Compares the server with the newest published version. The apps also carry one, which helps where the published ones cannot be reached. */
export async function checkForUpdate(): Promise<Standing> {
  const installed = (await api.status()).version ?? '';
  let problem = '';
  let offer: Offer | null = null;
  try {
    const release = await latestRelease();
    if (isNewer(release.version, installed)) offer = { version: release.version, notes: release.notes, open: () => openRelease(release) };
  } catch (err) { problem = err instanceof Error ? err.message : 'Updates could not be checked'; }
  const own = import.meta.env.VITE_APP_VERSION as string;
  if (native && isNewer(own, offer?.version ?? installed)) offer = { version: own, notes: [], open: async () => ({ pack: await Cloudflare.pack(), file: appTransport.file }) };
  return { installed, offer, problem };
}
