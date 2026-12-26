/** Finds, checks and opens new versions of the server, the web version and what the apps show. They are published in the project's public repository. */
import { unzipSync } from 'fflate';
import { LATEST, RELEASES, RELEASE_KEY, packageOf } from '@shared/release';
import { api } from './api';
import { Cloudflare, type Package, appTransport } from './cloudflare';
import { ask, failedVersion, installHere, native, shell } from './native';

/** `shell` is what it needs from the Mac and Android apps. `signed` is the whole signed note, as it was published. */
export interface Release { format: number; version: string; sha256: string; size: number; shell?: number; date: string; notes: string[]; signed: string }
export interface Opened { pack: Package; file: (path: string) => Promise<Uint8Array>; install: () => Promise<void> }
/** What a new version is for: the person's server with its web version, this app, or both. */
export interface Targets { server: boolean; app: boolean }
export interface Offer extends Targets { version: string; notes: string[]; open: () => Promise<Opened> }
/** `installed` is empty for servers from before 1.4, which do not say. `appRemark` says why this app cannot have the newest version. */
export interface Standing { installed: string; offer: Offer | null; problem: string; appRemark: string }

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
  const release: Release = { ...JSON.parse(signed.release) as Release, signed: JSON.stringify(signed) };
  if (release.format > FORMAT) throw new Error('The newest version needs a newer Flint app. Install the latest Flint on this device first.');
  return release;
}

export async function openRelease(release: Release, from: Get = get): Promise<Opened> {
  const zip = await from(packageOf(release.version)) as Uint8Array<ArrayBuffer>;
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', zip))].map((n) => n.toString(16).padStart(2, '0')).join('');
  if (sum !== release.sha256) throw new Error('The update did not arrive in one piece. Try again in a few minutes.');
  const files = unzipSync(zip);
  const file = async (path: string) => { const data = files[path.slice(1)]; if (!data) throw new Error('The update is incomplete.'); return data; };
  return { pack: await Cloudflare.pack({ ...appTransport, file }), file, install: () => installHere(release.signed, zip) };
}

/** Compares a release with the version on the server and, in the apps, with the one on this device. */
export function compare(release: Pick<Release, 'version' | 'shell'>, installed: string, app: { version: string; shell: number; failed: string } | null): Targets & { appRemark: string } {
  const server = isNewer(release.version, installed);
  if (!app || !isNewer(release.version, app.version)) return { server, app: false, appRemark: '' };
  if ((release.shell ?? Infinity) > app.shell) return { server, app: false, appRemark: `Version ${release.version} needs a newer app. Ask the person who gave you Flint for the new file, and install it over this one.` };
  if (release.version === app.failed) return { server, app: false, appRemark: `Version ${release.version} did not work on this device, so the app went back to ${app.version}. The next version will be offered as usual.` };
  return { server, app: true, appRemark: '' };
}

/** Looks for the newest published version. The apps also carry one, which helps their server where the published ones cannot be reached. */
export async function checkForUpdate(): Promise<Standing> {
  const installed = (await api.status()).version ?? '';
  const own = import.meta.env.VITE_APP_VERSION as string;
  let problem = '';
  let appRemark = '';
  let offer: Offer | null = null;
  try {
    const release = await latestRelease();
    const found = compare(release, installed, native ? { version: own, shell, failed: failedVersion } : null);
    appRemark = found.appRemark;
    if (found.server || found.app) offer = { version: release.version, notes: release.notes, server: found.server, app: found.app, open: () => openRelease(release) };
  } catch (err) { problem = err instanceof Error ? err.message : 'Updates could not be checked'; }
  if (native && isNewer(own, offer?.version ?? installed)) offer = { version: own, notes: [], server: true, app: false, open: async () => ({ pack: await Cloudflare.pack(), file: appTransport.file, install: async () => {} }) };
  return { installed, offer, problem, appRemark };
}
