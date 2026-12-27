import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { packRelease, releaseSettings } from '../../scripts/apps.mjs';
import { LATEST, RELEASES, NEEDS_SHELL, RELEASE_KEY, SHELL, isReleaseFile, packageOf } from '../../shared/release';
import { compare, isNewer, latestRelease, missed, openRelease } from '../../src/lib/release';

const newKeys = () => generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const keys = newKeys(); const key = keys.publicKey.toString('base64');
const dir = mkdtempSync(join(tmpdir(), 'flint-release-test-'));
mkdirSync(join(dir, 'server')); mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'server/setup.json'), JSON.stringify({ version: '2.0.0', name: 'flint-notes' }));
writeFileSync(join(dir, 'server/index.js'), 'export default {} // ünïcode');
writeFileSync(join(dir, 'assets/font.woff2'), Buffer.from([0, 255, 128, 7]));
writeFileSync(join(dir, 'csp.txt'), 'only for the apps');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const made = packRelease(dir, { version: '2.0.0', notes: ['Faster'], date: '2026-12-26' }, keys.privateKey);
const from = (latest: string, zip: Uint8Array = made.zip) => async (path: string) => {
  if (path === LATEST) return new TextEncoder().encode(latest);
  if (path === packageOf('2.0.0')) return zip;
  throw new Error(`unexpected ${path}`);
};
const signed = JSON.parse(made.latest) as { release: string; signature: string };

describe('updates', () => {
  it('compares versions as numbers', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('1.4.0', '1.4.0')).toBe(false);
    expect(isNewer('1.3.9', '1.4.0')).toBe(false);
    expect(isNewer('2.0.0', '1.99.99')).toBe(true);
    expect(isNewer('1.4.0', '')).toBe(true); // servers from before 1.4 do not say
  });
  it('opens a signed release and gives back its exact files', async () => {
    const release = await latestRelease(from(made.latest), key);
    expect(release).toMatchObject({ version: '2.0.0', notes: ['Faster'], size: made.zip.length, shell: NEEDS_SHELL });
    // The apps check the note again, so it must reach them exactly as it was signed.
    expect(JSON.parse(release.signed)).toEqual(signed);
    const { pack, file } = await openRelease(release, from(made.latest));
    expect(pack.version).toBe('2.0.0');
    expect([...await file('/assets/font.woff2')]).toEqual([0, 255, 128, 7]);
    expect(new TextDecoder().decode(await file('/server/index.js'))).toBe('export default {} // ünïcode');
    expect(new TextDecoder().decode(await file('/csp.txt'))).toBe('only for the apps');
    await expect(file('/missing.js')).rejects.toThrow('incomplete');
  });
  it('lists what was new in every version someone has missed', async () => {
    const history = ['1.10.0', '1.9.0', '1.8.1'].map((version) => ({ version, date: '2026-12-26', notes: [`In ${version}`] }));
    const { latest } = packRelease(dir, { version: '2.0.0', notes: ['Faster'], date: '2026-12-26', history }, keys.privateKey);
    const release = await latestRelease(from(latest), key);
    const since = (now: string) => missed(release, now).map((c) => c.version);
    expect(since('1.10.0')).toEqual(['2.0.0']);
    expect(since('1.8.1')).toEqual(['2.0.0', '1.10.0', '1.9.0']);
    expect(since('')).toEqual(['2.0.0', '1.10.0', '1.9.0', '1.8.1']); // servers from before 1.4 do not say
    expect(since('2.0.0')).toEqual(['2.0.0']); // only the app around the interface is older
    expect(missed(release, '1.9.0')[1]).toEqual(history[0]);
    expect(missed(await latestRelease(from(made.latest), key), '1.0.0').map((c) => c.notes)).toEqual([['Faster']]); // from before releases had this
  });
  it('tells what a new version is for', () => {
    const app = { kind: 'mac', version: '1.5.0', shell: 1, failed: '', outer: '', fixed: '' } as const; const next = { version: '1.6.0', shell: 1 };
    const none = { server: false, app: false, whole: false, appRemark: '' };
    expect(compare(next, '1.5.0', null)).toEqual({ ...none, server: true });
    expect(compare(next, '1.5.0', app)).toEqual({ ...none, server: true, app: true });
    expect(compare(next, '1.6.0', app)).toEqual({ ...none, app: true });
    expect(compare(next, '1.6.0', { ...app, version: '1.6.0' })).toEqual(none);
    expect(compare(next, '', { ...app, version: '1.7.0' })).toEqual({ ...none, server: true });
    for (const [release, mine, says] of [[{ ...next, shell: 2 }, app, 'needs a newer app'], [{ version: '1.6.0' }, app, 'needs a newer app'], [next, { ...app, failed: '1.6.0' }, 'did not work on this device']] as const) {
      const found = compare(release, '1.5.0', mine); expect(found).toMatchObject({ server: true, app: false }); expect(found.appRemark).toContain(says);
    }
    expect(compare({ version: '1.6.1', shell: 1 }, '1.6.0', { ...app, failed: '1.6.0' }).app).toBe(true);
  });
  it('replaces the whole app only when the part around the interface has changed', () => {
    const app = { kind: 'mac', version: '1.8.0', shell: 3, failed: '', outer: '1.7.0', fixed: '' } as const;
    const next = (since: string, more = {}) => ({ version: '1.9.0', shell: 1, apps: { mac: { version: '1.9.0', since } }, ...more });
    const none = { server: false, app: false, whole: false, appRemark: '' };
    expect(compare(next('1.7.0'), '1.9.0', app)).toEqual({ ...none, app: true });
    expect(compare(next('1.8.0'), '1.9.0', app)).toEqual({ ...none, app: true, whole: true });
    expect(compare(next('1.8.0'), '1.8.0', app)).toEqual({ ...none, server: true, app: true, whole: true });
    expect(compare(next('1.8.0'), '1.9.0', { ...app, kind: 'android' })).toEqual({ ...none, app: true }); // only the Mac app has changed
    expect(compare(next('1.9.0', { shell: 4 }), '1.9.0', app)).toEqual({ ...none, app: true, whole: true }); // the new app brings what it needs
    expect(compare(next('1.8.0'), '1.9.0', { ...app, version: '1.9.0' })).toEqual({ ...none, app: true, whole: true }); // the interface is new already
    expect(compare(next('1.8.0'), '1.9.0', { ...app, version: '1.9.0', outer: '1.9.0' })).toEqual(none);
    // Where it cannot replace itself, it says why and still shows the new interface.
    expect(compare(next('1.8.0'), '1.9.0', { ...app, fixed: 'why' })).toEqual({ ...none, app: true, appRemark: 'why' });
    expect(compare(next('1.8.0'), '1.9.0', { ...app, version: '1.9.0', fixed: 'why' })).toEqual({ ...none, appRemark: 'why' });
    // One that failed is not offered twice, but the next version is.
    expect(compare(next('1.8.0'), '1.9.0', { ...app, failed: '1.9.0' })).toMatchObject({ app: false, whole: false });
    expect(compare(next('1.8.0'), '1.9.0', { ...app, failed: '1.8.0' })).toMatchObject({ app: true, whole: true });
    expect(compare({ ...next('1.8.0'), apps: { mac: { version: '1.8.5', since: '1.8.0' } } }, '1.9.0', { ...app, failed: '1.8.5' })).toEqual({ ...none, app: true });
    expect(compare({ version: '1.9.0', shell: 4 }, '1.9.0', app).appRemark).toContain('needs a newer app');
    // Apps from before 1.7 cannot replace themselves.
    expect(compare(next('1.8.0'), '1.9.0', { ...app, shell: 2, outer: '' })).toEqual({ ...none, app: true });
  });
  it('gives the build scripts the same settings', () => { expect(releaseSettings).toEqual({ RELEASES, RELEASE_KEY, SHELL, NEEDS_SHELL }); });
  it('refuses a release that was changed, or signed by someone else', async () => {
    const changed = JSON.stringify({ ...signed, release: signed.release.replace('Faster', 'Slower') });
    await expect(latestRelease(from(changed), key)).rejects.toThrow('not signed');
    await expect(latestRelease(from(JSON.stringify({ ...signed, signature: '' })), key)).rejects.toThrow('not signed');
    const stranger = packRelease(dir, { version: '2.0.0', notes: [], date: '2026-12-26' }, newKeys().privateKey);
    await expect(latestRelease(from(stranger.latest), key)).rejects.toThrow('not signed');
    await expect(latestRelease(from(made.latest))).rejects.toThrow('not signed'); // the real key does not accept the test key
  });
  it('refuses a package that is not the one that was signed', async () => {
    const release = await latestRelease(from(made.latest), key);
    const other = made.zip.slice(); other[40] = other[40]! ^ 1;
    await expect(openRelease(release, from(made.latest, other))).rejects.toThrow('did not arrive in one piece');
  });
  it('asks for a newer app when a release needs one, and copes with nonsense', async () => {
    const { sign } = await import('node:crypto');
    const release = JSON.stringify({ ...JSON.parse(signed.release), format: 2 });
    const signature = sign('sha256', Buffer.from(release), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    await expect(latestRelease(from(JSON.stringify({ release, signature })), key)).rejects.toThrow('needs a newer Flint app');
    await expect(latestRelease(from('<html>'), key)).rejects.toThrow('could not be read');
  });
  it('always makes the same zip from the same files', () => {
    const again = packRelease(dir, { version: '2.0.0', notes: ['Faster'], date: '2026-12-26' }, keys.privateKey);
    expect(Buffer.from(again.zip).equals(Buffer.from(made.zip))).toBe(true);
  });
  it('only ever asks for release files', () => {
    expect(isReleaseFile(LATEST)).toBe(true); expect(isReleaseFile(packageOf('1.4.0'))).toBe(true);
    for (const bad of ['', 'main/README.md', 'release/../main/x', 'web-1.4.0/../../x', 'web-1.4/flint-web.zip', `${LATEST}?x`, '/release/latest.json']) expect(isReleaseFile(bad)).toBe(false);
  });
  it('knows a real key', async () => {
    const raw = Uint8Array.from(atob(RELEASE_KEY), (c) => c.charCodeAt(0));
    expect((await crypto.subtle.importKey('spki', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])).type).toBe('public');
  });
});
