import { expect, it } from 'vitest';
import { importVaultKey, newVaultKey } from '@/lib/crypto';
import { Device, FakeCloud, tick } from './world';

it('a vault with 5,000 notes stays quick', async () => {
  const cloud = new FakeCloud();
  const key = await importVaultKey(newVaultKey());
  const [a, b] = [new Device('a', cloud.server(), key), new Device('b', cloud.server(), key)];
  for (let i = 0; i < 5000; i++) a.disk.set(`Folder ${i % 70}/Sub ${i % 7}/Note ${i}.md`, `# Note ${i}\n${'Some invented words. '.repeat(60)}`);
  tick();
  const time = async (work: () => Promise<void>) => { const t = performance.now(); await work(); return Math.round(performance.now() - t); };
  const first = await time(() => a.sync());
  const second = await time(() => b.sync());
  tick(); a.disk.set('Folder 3/Sub 3/Note 3.md', 'edited'); tick();
  const edit = await time(() => a.sync());
  const receive = await time(() => b.sync());
  console.log(`first upload ${first} ms, first download ${second} ms, one edit ${edit} ms, receiving it ${receive} ms`);
  expect(b.disk.text('Folder 3/Sub 3/Note 3.md')).toBe('edited');
  expect(edit + receive).toBeLessThan(1500);
});
