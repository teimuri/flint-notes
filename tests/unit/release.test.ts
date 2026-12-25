import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { packRelease } from '../../scripts/apps.mjs';
import { LATEST, RELEASE_KEY, isReleaseFile, packageOf } from '../../shared/release';
import { isNewer, latestRelease, openRelease } from '../../src/lib/release';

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
    expect(release).toMatchObject({ version: '2.0.0', notes: ['Faster'], size: made.zip.length });
    const { pack, file } = await openRelease(release, from(made.latest));
    expect(pack.version).toBe('2.0.0');
    expect([...await file('/assets/font.woff2')]).toEqual([0, 255, 128, 7]);
    expect(new TextDecoder().decode(await file('/server/index.js'))).toBe('export default {} // ünïcode');
    await expect(file('/csp.txt')).rejects.toThrow('incomplete');
  });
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
