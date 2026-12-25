import { unzipSync, zipSync } from 'fflate';
import { beforeEach, expect, it, vi } from 'vitest';

const blobs = new Map<string, Uint8Array>();
let next = 1;
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: {
    createBlob: async () => ({ blob: next++, shard: 1 }),
    putChunk: async (b: number, i: number, d: Uint8Array) => { blobs.set(`${b}/${i}`, d); },
    completeBlob: async () => ({ ok: true }),
    getChunk: async (b: number, i: number) => blobs.get(`${b}/${i}`),
  },
}));
vi.mock('@/vault/sync', () => ({ flush: async () => {} }));

const { exportVault, planImport, runImport } = await import('@/vault/portability');
const { getIndex } = await import('@/vault/linkIndex');
const ops = await import('@/vault/ops');
const { useVault } = await import('@/vault/store');

beforeEach(() => useVault.setState({ entries: new Map() }));
const enc = new TextEncoder();
const opts = { into: '', stripRoot: false, keepOriginalImages: true };
const zipFile = (files: Record<string, Uint8Array>) => new File([zipSync(files) as Uint8Array<ArrayBuffer>], 'v.zip');
const paths = () => { const i = getIndex(); return [...i.notes, ...i.files].map((e) => i.path(e.id)).sort(); };

it('round-trips notes, folders and multi-chunk attachments', async () => {
  const pdf = new Uint8Array(2_000_000).map((_, i) => (i * 31) % 251);
  await runImport(await planImport([zipFile({ 'A/Note.md': enc.encode('# Hi\r\n![[x.pdf]]'), 'Files/x.pdf': pdf, 'Empty/': new Uint8Array(0), 'Root.md': enc.encode('é') })]), opts, () => {});
  expect(paths()).toEqual(['A/Note', 'Files/x.pdf', 'Root']);
  const out = unzipSync(new Uint8Array(await (await exportVault(() => {})).arrayBuffer()));
  expect(Object.keys(out).sort()).toEqual(['A/Note.md', 'Empty/', 'Files/x.pdf', 'Root.md']);
  expect(Buffer.compare(Buffer.from(out['Files/x.pdf']!), Buffer.from(pdf))).toBe(0);
  expect(new TextDecoder().decode(out['A/Note.md'])).toBe('# Hi\n![[x.pdf]]');
});

it('unwraps an Obsidian vault, ignoring its settings and system files', async () => {
  const plan = await planImport([zipFile({ 'My Vault/.obsidian/app.json': enc.encode('{}'), 'My Vault/a.md': enc.encode('a'), '__MACOSX/a.md': enc.encode('x'), 'My Vault/tool.exe': enc.encode('x') })]);
  expect(plan.root).toBe('My Vault');
  expect(plan.skipped).toEqual(['My Vault/tool.exe']);
  await runImport(plan, { ...opts, stripRoot: true }, () => {});
  expect(paths()).toEqual(['a']);
});

it('cannot be tricked into escaping the vault, and never overwrites', async () => {
  ops.createNote({ name: 'a', body: 'mine' });
  const files = [zipFile({ '../../a.md': enc.encode('theirs') }), new File(['mine'], 'a.md')];
  const r = await runImport(await planImport(files), opts, () => {});
  expect(paths()).toEqual(['a', 'a 1']);
  expect(r).toMatchObject({ notes: 1, unchanged: 1 });
});

it('imports thousands of notes quickly', async () => {
  const files: Record<string, Uint8Array> = {};
  for (let i = 0; i < 3000; i++) files[`F${i % 50}/note ${i}.md`] = enc.encode(`[[note ${i + 1}]] #t${i % 9}`);
  const t = performance.now();
  await runImport(await planImport([zipFile(files)]), opts, () => {});
  expect(getIndex().notes.length).toBe(3000);
  expect(performance.now() - t).toBeLessThan(8000);
});
