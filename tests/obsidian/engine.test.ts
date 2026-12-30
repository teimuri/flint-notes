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
    tick(); await phone.sync(null);
    expect(phone.disk.text('Notes/Plan.md')).toBe('the plan');
    expect(phone.engine.problems.get('Notes/Plan.md')).toMatch(/damaged.*left as it is/);
    expect(cloud.rows.get(row.id)!.trashedAt).toBeNull();
    // The device that wrote it puts exactly that version back.
    tick(); await mac.sync(null);
    expect(cloud.rows.get(row.id)!.data).toBe(good);
    tick(); await phone.sync(null);
    expect(phone.disk.text('Notes/Plan.md')).toBe('a better plan');
    expect([phone.engine.problems.size, phone.engine.damage.size]).toEqual([0, 0]);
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
    tick(); await phone.sync(null);
    expect(phone.disk.text('Files/photo.png')).toBe(old);
    expect(phone.disk.get('Files/new.png')).toBeUndefined();
    expect(phone.engine.problems.size).toBe(2);
    expect(mac.disk.text('Files/new.png')).toBe('z'.repeat(1_000_000));
    expect((await mac.disk.list()).length).toBe(6);
    // The device that still has the files uploads them again, without being asked.
    await both(); await both();
    expect(phone.disk.contents()).toEqual(mac.disk.contents());
    expect(phone.disk.text('Files/new.png')).toBe('z'.repeat(1_000_000));
    expect([phone.engine.problems.size, mac.engine.problems.size, phone.engine.damage.size]).toEqual([0, 0, 0]);
    const site = await cloud.website(key);
    expect(site.contents).toEqual(mac.disk.contents());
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

describe('repairing damage', () => {
  const asked = (d: Device) => [...d.engine.damage.values()];
  /** The newest version is damaged, and the device that wrote it is gone for good. */
  const lose = async () => {
    mac.disk.set('Notes/Plan.md', 'only the mac had this'); tick(); await mac.sync(null);
    const row = rowOf('Notes/Plan.md'); row.data = flip(row.data);
    tick(); await phone.sync(null);
    return row.id;
  };
  const third = () => new Device('third', cloud.server(), key);

  it('asks only after the other devices had their time, and waits for the answer', async () => {
    await lose();
    expect(asked(phone)).toMatchObject([{ path: 'Notes/Plan.md', kind: 'note', ask: false }]);
    expect(phone.engine.again).toBeLessThanOrEqual(60_000);
    tick(70_000); await phone.sync(null);
    expect(asked(phone)).toMatchObject([{ ask: true }]);
    expect(asked(phone)[0]!.mine).toBeGreaterThan(0);
    const { rev } = cloud;
    for (let i = 0; i < 3; i++) { tick(70_000); await phone.sync(null); }
    expect(cloud.rev).toBe(rev);
    expect(phone.disk.text('Notes/Plan.md')).toBe('the plan');
  });

  it('the copy on this device replaces the damaged one when the person says so', async () => {
    const id = await lose();
    phone.start(); tick(70_000); await phone.sync(null);
    await phone.engine.repair(id, 'mine'); tick(); await phone.sync(null);
    expect([phone.engine.problems.size, asked(phone).length]).toEqual([0, 0]);
    expect((await cloud.website(key)).contents['Notes/Plan.md']).toBe('the plan');
    const other = third(); await other.sync(null);
    expect(other.disk.contents()).toEqual(phone.disk.contents());
    // If the lost version turns up after all, it goes to the recovery folder there.
    tick(); await mac.sync(null);
    expect(mac.disk.text('Notes/Plan.md')).toBe('the plan');
    expect(mac.disk.recovered).toContainEqual({ path: 'Notes/Plan.md', text: 'only the mac had this' });
  });

  it('something edited here meanwhile is what gets used', async () => {
    const id = await lose();
    phone.disk.set('Notes/Plan.md', 'edited on the phone'); tick(); await phone.sync(null);
    await phone.engine.repair(id, 'mine'); await both();
    expect(mac.disk.text('Notes/Plan.md')).toBe('edited on the phone');
    expect((await cloud.website(key)).contents['Notes/Plan.md']).toBe('edited on the phone');
  });

  it('without any copy it can be removed, and a device that has one after all puts it back', async () => {
    mac.disk.set('Notes/New.md', 'brand new'); tick(); await mac.sync(null);
    const row = rowOf('Notes/New.md'); row.data = flip(row.data);
    tick(); await phone.sync(null);
    expect(asked(phone)).toMatchObject([{ id: row.id, mine: null, unknown: true }]);
    await phone.engine.repair(row.id, 'mine');
    await phone.engine.repair(row.id, 'remove'); tick(); await phone.sync(null);
    expect([cloud.rows.get(row.id)!.trashedAt !== null, phone.engine.problems.size, asked(phone).length]).toEqual([true, 0, 0]);
    const other = third(); await other.sync(null);
    expect(other.engine.problems.size).toBe(0);
    await both();
    expect(mac.disk.text('Notes/New.md')).toBe('brand new');
    expect(phone.disk.text('Notes/New.md')).toBe('brand new');
  });

  it('a file without any copy can be removed, and a device that has one after all puts it back', async () => {
    mac.disk.set('Files/new.png', 'z'.repeat(1_000_000)); tick(); await mac.sync(null);
    const { id } = rowOf('Files/new.png');
    [...cloud.blobs.values()].at(-1)!.delete(0);
    tick(); await phone.sync(null);
    expect(asked(phone)).toMatchObject([{ id, path: 'Files/new.png', mine: null, unknown: false }]);
    await phone.engine.repair(id, 'remove'); tick(); await phone.sync(null);
    expect([cloud.rows.get(id)!.trashedAt !== null, phone.engine.problems.size]).toEqual([true, 0]);
    await both(); await both();
    expect(mac.disk.text('Files/new.png')).toBe('z'.repeat(1_000_000));
    expect(phone.disk.contents()).toEqual(mac.disk.contents());
  });

  it('an older file on this device replaces the damaged one when the person says so', async () => {
    const old = phone.disk.text('Files/photo.png');
    mac.disk.set('Files/photo.png', 'y'.repeat(2_000_000)); tick(); await mac.sync(null);
    const { id } = rowOf('Files/photo.png');
    [...cloud.blobs.values()].at(-1)!.delete(1);
    tick(); await phone.sync(null);
    expect(asked(phone)).toMatchObject([{ id, path: 'Files/photo.png' }]);
    await phone.engine.repair(id, 'mine'); tick(); await phone.sync(null);
    expect(asked(phone)).toEqual([]);
    const other = third(); await other.sync(null);
    expect(other.disk.text('Files/photo.png')).toBe(old);
  });

  it('a known damaged file is not downloaded over and over', async () => {
    mac.disk.set('Files/new.png', 'z'.repeat(1_000_000)); tick(); await mac.sync(null);
    [...cloud.blobs.values()].at(-1)!.delete(0);
    tick(); await phone.sync(null);
    let asks = 0; cloud.fail = () => { asks++; return null; };
    tick(); await phone.sync(null);
    expect(asks).toBe(1);
  });

  it('a damaged folder is put back with its name', async () => {
    mac.disk.moveTo('Notes', 'Papers'); tick(); await mac.sync(null);
    const row = rowOf('Papers'); row.data = flip(row.data);
    await both();
    expect(phone.disk.paths()).toEqual(['Files/', 'Files/photo.png', 'Papers/', 'Papers/Other.md', 'Papers/Plan.md']);
    expect(phone.engine.problems.size).toBe(0);
  });

  it('survives lost answers and restarts at any moment', async () => {
    for (let n = 1; n <= 14; n++) {
      const how = n % 2 ? 'before' : 'after';
      mac.disk.set('Notes/Plan.md', `version ${n}`); mac.disk.set('Files/photo.png', `${n}`.repeat(700_000)); tick(); await mac.sync(null);
      const row = rowOf('Notes/Plan.md'); row.data = flip(row.data);
      [...cloud.blobs.values()].at(-1)!.delete(0);
      let left = n; cloud.fail = () => (--left === 0 ? how : null);
      for (let i = 0; i < 6; i++) for (const d of [phone, mac]) { tick(); try { await d.sync(null); } catch { d.start(); } }
      cloud.fail = () => null;
      await both();
      expect(phone.disk.text('Notes/Plan.md')).toBe(`version ${n}`);
      expect(phone.disk.contents()).toEqual(mac.disk.contents());
      expect((await cloud.website(key)).contents).toEqual(mac.disk.contents());
      expect(phone.engine.problems.size + mac.engine.problems.size).toBe(0);
    }
  });

  it('something only damaged on its way here is not touched on the server', async () => {
    mac.disk.set('Notes/Plan.md', 'fine on the server'); tick(); await mac.sync(null);
    const { rev } = cloud;
    const server = cloud.server(); let first = true;
    const tab = new Device('tablet', { ...server, changes: async (since) => { const page = await server.changes(since); if (first) { first = false; for (const i of page.items) i.data = i.id === rowOf('Notes/Plan.md').id ? flip(i.data) : i.data; } return page; } }, key);
    await tab.sync(null);
    expect(tab.disk.text('Notes/Plan.md')).toBe('fine on the server');
    expect(cloud.rev).toBe(rev);
  });

  it('with a key that opens nothing, nothing is marked', async () => {
    const { rev } = cloud;
    const stranger = new Device('stranger', cloud.server(), await importVaultKey(newVaultKey()));
    await stranger.sync(null);
    expect(cloud.rev).toBe(rev);
  });
});
