import { beforeEach, describe, expect, it } from 'vitest';
import { importVaultKey, newVaultKey } from '@/lib/crypto';
import { fromBase64, toBase64 } from '@/lib/bytes';
import { ServerWentBackError } from '../../obsidian-plugin/src/engine/engine';
import { Device, FakeCloud, tick } from './world';

const key = await importVaultKey(newVaultKey());
let cloud: FakeCloud;
let mac: Device;
let phone: Device;
const both = async () => { for (let i = 0; i < 3; i++) { tick(); await mac.sync(null); tick(); await phone.sync(null); } };
/** The row of an item, found by asking the engine that made it. */
const rowOf = (path: string) => {
  const base = [...(mac.engine as unknown as { bases: Map<string, { id: string; path: string }> }).bases.values()].find((b) => b.path === path)!;
  return cloud.rows.get(base.id)!;
};
const flip = (text: string) => { const b = fromBase64(text); b[b.length >> 1]! ^= 1; return toBase64(b); };

beforeEach(async () => {
  cloud = new FakeCloud();
  mac = new Device('mac', cloud.server(), key);
  phone = new Device('phone', cloud.server(), key);
  mac.disk.set('Notes/Plan.md', 'the plan');
  mac.disk.set('Notes/Other.md', 'other');
  mac.disk.set('Files/photo.png', 'x'.repeat(2_000_000));
  await both();
  expect(phone.disk.contents()).toEqual(mac.disk.contents());
});

it('files follow the piece size the server asks for, and older ones stay readable', async () => {
  cloud.pieceBytes = 4 * 1024 * 1024;
  mac.disk.set('Files/video.mp4', 'v'.repeat(9_000_000)); await both();
  expect([...cloud.blobs.values()].map((b) => b.size)).toEqual([3, 3]);
  expect(phone.disk.contents()).toEqual(mac.disk.contents());
  const fresh = new Device('fresh', cloud.server(), key); await fresh.sync(null);
  expect(fresh.disk.contents()).toEqual(mac.disk.contents());
});

describe('damage on the server', () => {
  it('a damaged note changes nothing here, does not count as deleted, and is reported', async () => {
    mac.disk.set('Notes/Plan.md', 'a better plan'); tick(); await mac.sync();
    const row = rowOf('Notes/Plan.md');
    const good = row.data;
    row.data = flip(good);
    await both();
    expect(phone.disk.text('Notes/Plan.md')).toBe('the plan');
    expect(phone.engine.problems.get('Notes/Plan.md')).toMatch(/damaged.*left as it is/);
    expect(cloud.rows.get(row.id)!.trashedAt).toBeNull();
    // Everything else goes on.
    mac.disk.set('Notes/Other.md', 'still syncing'); await both();
    expect(phone.disk.text('Notes/Other.md')).toBe('still syncing');
    // The next good version ends it.
    mac.disk.set('Notes/Plan.md', 'the best plan'); await both();
    expect(phone.disk.text('Notes/Plan.md')).toBe('the best plan');
    expect(phone.engine.problems.size).toBe(0);
  });

  it('text cut short, swapped between notes, or replaced by nonsense is never written', async () => {
    mac.disk.set('Notes/Plan.md', 'new 1'); mac.disk.set('Notes/Other.md', 'new 2'); tick(); await mac.sync();
    const [a, b] = [rowOf('Notes/Plan.md'), rowOf('Notes/Other.md')];
    a.data = b.data;
    b.data = b.data.slice(0, 40);
    await phone.sync();
    expect(phone.disk.contents()).toMatchObject({ 'Notes/Plan.md': 'the plan', 'Notes/Other.md': 'other' });
    b.data = '<html>error</html>'; b.rev = ++cloud.rev;
    await phone.sync();
    expect(phone.disk.text('Notes/Other.md')).toBe('other');
    expect(phone.engine.problems.size).toBe(2);
  });

  it('a damaged folder keeps everything that is in it where it is', async () => {
    const row = rowOf('Notes');
    row.data = flip(row.data); row.rev = ++cloud.rev;
    await both();
    for (const d of [mac, phone]) expect(d.disk.paths()).toEqual(['Files/', 'Files/photo.png', 'Notes/', 'Notes/Other.md', 'Notes/Plan.md']);
  });

  it.each(['damaged', 'cut short', 'missing'])('a file with a part that is %s does not replace the good one', async (how) => {
    const old = phone.disk.text('Files/photo.png');
    mac.disk.set('Files/photo.png', 'y'.repeat(2_000_000)); mac.disk.set('Files/new.png', 'z'.repeat(1_000_000)); tick(); await mac.sync();
    for (const chunks of [...cloud.blobs.values()].slice(1)) {
      const part = chunks.get(1)!;
      if (how === 'missing') chunks.delete(1); else chunks.set(1, how === 'cut short' ? part.slice(0, 1000) : part.map((v, i) => (i === 500 ? v ^ 1 : v)));
    }
    await both();
    expect(phone.disk.text('Files/photo.png')).toBe(old);
    expect(phone.disk.get('Files/new.png')).toBeUndefined();
    expect(phone.engine.problems.size).toBe(2);
    expect(mac.disk.text('Files/new.png')).toBe('z'.repeat(1_000_000));
    expect((await mac.disk.list()).length).toBe(6);
  });

  it('a server that lost its data, or went back to an older copy, stops the sync and changes nothing here', async () => {
    const old = structuredClone([...cloud.rows]);
    mac.disk.set('Notes/Plan.md', 'newer'); await both();
    const before = mac.disk.contents();
    cloud.rows.clear();
    await mac.sync(); await phone.sync();
    expect(mac.disk.contents()).toEqual(before);
    mac.disk.set('Notes/Plan.md', 'edited');
    await expect(mac.sync()).rejects.toThrow(ServerWentBackError);
    for (const [id, row] of old) cloud.rows.set(id, row);
    await expect(mac.sync()).rejects.toThrow(ServerWentBackError);
    expect(mac.disk.contents()).toEqual({ ...before, 'Notes/Plan.md': 'edited' });
    expect(phone.disk.contents()).toEqual(before);
  });
});

describe('two versions', () => {
  it('the newer one wins on both devices and the older one is in the recovery folder', async () => {
    tick(); phone.disk.set('Notes/Plan.md', 'older, from the phone');
    tick(); mac.disk.set('Notes/Plan.md', 'newer, from the mac');
    await both();
    for (const d of [mac, phone]) expect(d.disk.text('Notes/Plan.md')).toBe('newer, from the mac');
    expect([...mac.disk.recovered, ...phone.disk.recovered].map((r) => r.text)).toContain('older, from the phone');
  });
  it('an edit is worth more than a deletion on another device', async () => {
    phone.disk.delete('Notes/Plan.md'); mac.disk.set('Notes/Plan.md', 'still needed');
    await phone.sync(); await both();
    for (const d of [mac, phone]) expect(d.disk.text('Notes/Plan.md')).toBe('still needed');
  });
  it('a renamed folder and an edit in it on another device both stay', async () => {
    mac.disk.moveTo('Notes', 'Archive'); mac.engine.renamed('Notes', 'Archive'); phone.disk.set('Notes/Plan.md', 'edited'); phone.disk.set('Notes/New.md', 'new');
    await both();
    for (const d of [mac, phone]) expect(d.disk.contents()).toMatchObject({ 'Archive/Plan.md': 'edited', 'Archive/New.md': 'new', 'Archive/Other.md': 'other' });
    expect(mac.disk.paths()).toEqual(phone.disk.paths());
    expect(mac.disk.get('Notes')).toBeUndefined();
  });
});

describe('two vaults that already have the same notes', () => {
  it('are joined without copies, and only what differs is sent', async () => {
    const tablet = new Device('tablet', cloud.server(), key);
    for (const [path, text] of Object.entries(mac.disk.contents())) tablet.disk.set(path, text);
    tablet.disk.set('Notes/Extra.md', 'only here');
    tick();
    const { rev } = cloud;
    await tablet.sync(); await both(); await tablet.sync();
    expect(cloud.rev).toBe(rev + 1);
    expect(tablet.disk.paths()).toEqual(mac.disk.paths());
    expect(mac.disk.text('Notes/Extra.md')).toBe('only here');
  });
  it('two that differ keep the newer text and a copy of the older', async () => {
    const tablet = new Device('tablet', cloud.server(), key);
    tablet.disk.set('Notes/Plan.md', 'from long ago', 1000);
    await tablet.sync();
    expect(tablet.disk.text('Notes/Plan.md')).toBe('the plan');
    expect(tablet.disk.recovered).toContainEqual({ path: 'Notes/Plan.md', text: 'from long ago' });
  });
});

describe('many files at once', () => {
  beforeEach(async () => { for (let i = 0; i < 40; i++) mac.disk.set(`Many/${i}.md`, `number ${i}`); await both(); });

  it('missing here: asks, and brings them back when they were not deleted on purpose', async () => {
    mac.disk.delete('Many');
    await both();
    expect(mac.engine.question).toMatchObject({ side: 'server', count: 40 });
    expect(phone.disk.paths().length).toBe(46);
    await mac.engine.answer(false); await both();
    expect(mac.disk.contents()).toEqual(phone.disk.contents());
    expect(mac.disk.text('Many/7.md')).toBe('number 7');
  });
  it('deleted elsewhere: asks here, too, then keeps a copy of each', async () => {
    mac.disk.delete('Many'); tick();
    await mac.sync(true); await phone.sync(null);
    expect(phone.engine.question).toMatchObject({ side: 'device', count: 40 });
    expect(phone.disk.text('Many/7.md')).toBe('number 7');
    await phone.engine.answer(true); await both();
    expect(phone.disk.get('Many')).toBeUndefined();
    expect(phone.disk.recovered.filter((r) => r.path.startsWith('Many/')).length).toBe(40);
  });
  it('deleted elsewhere, but wanted here: they come back everywhere', async () => {
    mac.disk.delete('Many'); tick();
    await mac.sync(true); await phone.sync(null); await phone.engine.answer(false); await both();
    for (const d of [mac, phone]) expect(d.disk.text('Many/39.md')).toBe('number 39');
  });
  it('an empty vault folder, as when a drive is not there, deletes nothing', async () => {
    for (const p of mac.disk.paths()) mac.disk.delete(p.replace(/\/$/, ''));
    await both();
    expect(mac.engine.question?.count).toBe(43);
    expect([...cloud.rows.values()].every((r) => r.trashedAt === null)).toBe(true);
  });
});

describe('odd files', () => {
  it('keeps line endings, invisible marks, empty files and unusual names exactly', async () => {
    const odd = { 'windows.md': 'a\r\nb\r\n', 'marked.md': '\ufeffstart', 'empty.md': '', 'empty.canvas': '', 'سلام.md': 'متن', 'a.b.c.md': 'dots', 'Drawing.excalidraw.md': '---\nx\n---', 'data.xyz': '\u0001\u0002' };
    for (const [path, text] of Object.entries(odd)) mac.disk.set(path, text);
    await both();
    for (const path of Object.keys(odd)) expect([...phone.disk.get(path)!.data], path).toEqual([...mac.disk.get(path)!.data]);
  });
  it('leaves out hidden folders and a note that is not text', async () => {
    mac.disk.set('.obsidian/app.json', '{}'); mac.disk.set('.flint-recovery/x.md', 'x'); mac.disk.set('broken.md', new Uint8Array([0xff, 0xfe, 0]));
    await both();
    expect(phone.disk.paths().length).toBe(5);
    expect(mac.engine.problems.get('broken.md')).toMatch(/not plain text/);
  });
  it('a file that cannot be written here is reported and does not count as deleted', async () => {
    phone.disk.before = (what, path) => { if (what === 'write' && path.includes('Full')) throw new Error('The disk is full'); };
    mac.disk.set('Full.md', 'text'); await both(); await both();
    expect(phone.engine.problems.get('Full.md')).toBe('The disk is full');
    expect(mac.disk.text('Full.md')).toBe('text');
    phone.disk.before = () => {}; await both();
    expect(phone.disk.text('Full.md')).toBe('text');
  });
  it('a file changed all the time is not uploaded every time', async () => {
    const slow = new Device('slow', cloud.server(), key, { fileInterval: 60_000 });
    await slow.sync();
    const count = cloud.blobs.size;
    for (let i = 0; i < 12; i++) { slow.disk.set('Files/board.canvas', `version ${i}`); tick(5000); await slow.sync(); }
    expect(cloud.blobs.size - count).toBeLessThan(3);
    expect(slow.engine.again).toBeLessThanOrEqual(60_000);
    expect([...slow.engine.waiting]).toEqual(['Files/board.canvas']);
    tick(60_000); await slow.sync();
    expect(slow.engine.waiting.size).toBe(0); await both();
    expect(mac.disk.text('Files/board.canvas')).toBe('version 11');
  });
  it('waits while a folder deleted on the website arrives in parts', async () => {
    const careful = new Device('careful', cloud.server(), key, { settle: 4000 });
    await careful.sync();
    const [folder, ...notes] = [rowOf('Notes'), rowOf('Notes/Plan.md'), rowOf('Notes/Other.md')];
    folder!.trashedAt = 5; folder!.rev = ++cloud.rev;
    tick(1000); await careful.sync();
    expect(careful.disk.get('Notes/Plan.md')).toBeDefined();
    for (const n of notes) { n.trashedAt = 5; n.rev = ++cloud.rev; }
    tick(1000); await careful.sync();
    expect(careful.disk.paths()).toEqual(['Files/', 'Files/photo.png']);
    expect(careful.disk.recovered.map((r) => r.path).sort()).toEqual(['Notes/Other.md', 'Notes/Plan.md']);
  });
});
