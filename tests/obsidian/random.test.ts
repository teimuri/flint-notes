/** Thousands of random changes on several devices, with lost connections, restarts and interrupted writes. */
import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { importVaultKey, newVaultKey } from '@/lib/crypto';
import { ServerError } from '../../obsidian-plugin/src/engine/server';
import { Crash, Device, FakeCloud, clock, randomFrom, tick } from './world';

const SEEDS = Number(process.env.SEEDS ?? 40);
const FIRST = Number(process.env.SEED ?? 1);
const NAMES = ['Alpha', 'Beta', 'gamma', 'Delta', 'alpha', 'Ünïcode', 'Plan 1'];
const FOLDERS = ['Work', 'Home', 'Old', 'work'];

async function story(seed: number) {
  const random = randomFrom(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const cloud = new FakeCloud();
  const key = await importVaultKey(newVaultKey());
  const devices = [1, 2, 3].slice(0, 2 + (seed % 2)).map((n) => new Device(`device ${n}`, cloud.server(), key));
  let rough = true;
  cloud.fail = () => (rough && random() < 0.04 ? (random() < 0.5 ? 'before' : 'after') : null);
  let serial = 0;
  /** Texts a person replaced or deleted on purpose, on the device that had them. Every other text must still exist somewhere. */
  const written = new Set<string>();
  const discarded = new Set<string>();
  const log: string[] = [];

  const act = (d: Device, live = false) => {
    const all = [...d.disk.files.values()];
    const files = all.filter((f) => !f.folder);
    const folders = ['', ...all.filter((f) => f.folder).map((f) => f.path)];
    const dice = random();
    const say = (what: string) => { log.push(`${d.name}${live ? ' (meanwhile)' : ''}: ${what}`); };
    const discard = (path: string) => { for (const f of d.disk.files.values()) if (!f.folder && (f.path === path || f.path.startsWith(`${path}/`))) discarded.add(d.disk.text(f.path)!); };
    const text = () => { const t = `text ${++serial} by ${d.name}`; written.add(t); return t; };
    if (dice < 0.35 || !files.length) {
      const folder = pick(folders);
      const path = (folder ? `${folder}/` : '') + pick(NAMES) + pick(['.md', '.md', '.md', '.canvas']);
      if (d.disk.get(path)) return;
      const t = text(); d.disk.set(path, t); say(`new ${path} = ${t}`);
    } else if (dice < 0.6) {
      const f = pick(files);
      discard(f.path); const t = text(); d.disk.set(f.path, t); say(`edit ${f.path} = ${t}`);
    } else if (dice < 0.68) {
      const f = pick(files); discard(f.path); d.disk.delete(f.path); say(`delete ${f.path}`);
    } else if (dice < 0.71) {
      const f = pick(all); discard(f.path); d.disk.delete(f.path); say(`delete ${f.path} with all in it`);
    } else if (dice < 0.77) {
      const path = [pick(folders), pick(FOLDERS)].filter(Boolean).join('/');
      if (!d.disk.get(path)) { d.disk.folder(path); say(`new folder ${path}`); }
    } else {
      const f = pick(all);
      const ending = f.folder ? '' : /\.[^.]*$/.exec(f.path)![0];
      const to = [pick(folders), random() < 0.5 ? pick(f.folder ? FOLDERS : NAMES) + ending : f.path.split('/').at(-1)!].filter(Boolean).join('/');
      if (d.disk.get(to) || `${to.toLowerCase()}/`.startsWith(`${f.path.toLowerCase()}/`)) return;
      const told = random() < 0.6;
      d.disk.moveTo(f.path, to); if (told) d.engine.renamed(f.path, to);
      say(`move ${f.path} -> ${to}${told ? '' : ' (not told)'}`);
    }
  };
  for (const d of devices) {
    d.disk.before = (what, path) => {
      if (!rough) return;
      if (random() < 0.01) { log.push(`${d.name}: closed before ${what} ${path}`); throw new Crash(); }
      if (what === 'write' && random() < 0.03) { log.push(`${d.name}: closed while writing ${path}`); d.disk.crash = true; return; }
      if (random() < 0.02) { tick(); act(d, true); }
    };
  }
  const watch = process.env.WATCH;
  const sync = async (d: Device) => {
    try { await d.sync(); } catch (err) {
      if (err instanceof Crash) d.start();
      else if (!(err instanceof ServerError)) throw err;
    }
    log.push(`${d.name}: synced`);
    if (watch) for (const e of devices) for (const [path, t] of Object.entries(e.disk.contents())) if (t === watch) log.push(`   ${e.name} has it at ${path}`);
  };
  try {
    for (let step = 0; step < 60; step++) {
      const d = pick(devices);
      for (let i = Math.floor(random() * 4); i >= 0; i--) { tick(); act(d); }
      if (random() < 0.1) d.start();
      if (random() < 0.7) await (random() < 0.3 ? Promise.all(devices.map(sync)) : sync(d));
    }
    rough = false;
    tick();
    for (let round = 0; round < 8; round++) for (const d of devices) { tick(); await d.sync(); }
    const before = cloud.rev;
    for (const d of devices) await d.sync();
    expect(cloud.rev, 'there is nothing left to do').toBe(before);

    const website = await cloud.website(key);
    for (const d of devices) {
      expect([...d.engine.problems], d.name).toEqual([]);
      expect(d.disk.contents(), `${d.name} has what the website shows`).toEqual(website.contents);
      expect(d.disk.paths(), `${d.name} has the folders of the website`).toEqual(website.paths);
    }
    const everywhere = new Set([...Object.values(website.contents), ...website.trash, ...devices.flatMap((d) => d.disk.recovered.map((r) => r.text))]);
    const lost = [...written].filter((t) => !discarded.has(t) && !everywhere.has(t));
    expect(lost, 'no text is lost').toEqual([]);
    return serial;
  } catch (err) {
    console.log(`seed ${seed}\n${log.slice(-Number(process.env.LINES ?? 25)).join('\n')}`);
    throw err;
  }
}

for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  it(`story ${seed}`, async () => { if (process.env.TRACE) appendFileSync(process.env.TRACE, `${seed}\n`); clock.now += 1; await story(seed); });
}
