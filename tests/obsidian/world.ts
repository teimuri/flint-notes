/** Invented vaults in memory and a stand-in for the Flint server with the same rules, both able to fail in every way that matters. */
import type { ItemOp, ItemResult, ItemRow } from '@shared/api';
import { utf8, fromUtf8 } from '@/lib/bytes';
import { decryptItem } from '@/lib/crypto';
import { VaultIndex } from '@/vault/linkIndex';
import type { Item } from '@/vault/types';
import { Engine, type EngineOptions } from '../../obsidian-plugin/src/engine/engine';
import { ServerError } from '../../obsidian-plugin/src/engine/server';
import { type Base, ChangedError, type Disk, type Remote, type Sealed, type Server, type Stat, type StateChange, type Store } from '../../obsidian-plugin/src/engine/types';

type Bytes = Uint8Array<ArrayBuffer>;
export type Random = () => number;
export function randomFrom(seed: number): Random {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A clock all devices share, so that "newer" means something. Every look at it is a little later. */
export const clock = { now: 1_800_000_000_000 };
export const tick = (ms = 5000) => { clock.now += ms; };

const key = (p: string) => p.toLowerCase();
const dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));

/** Ignores capitals, like a Mac and a phone. */
export class MemoryDisk implements Disk {
  readonly files = new Map<string, { path: string; folder: boolean; data: Bytes; mtime: number }>();
  readonly recovered: { path: string; text: string }[] = [];
  /** Called before every step; may throw or change the vault, as a person at work would. */
  before: (what: string, path: string) => void = () => {};
  /** Cuts the next write short, as when the app is closed in the middle of it. */
  crash = false;

  get(path: string) { return this.files.get(key(path)); }
  text(path: string) { const f = this.get(path); return f && !f.folder ? fromUtf8(f.data) : undefined; }
  paths() { return [...this.files.values()].map((f) => f.path + (f.folder ? '/' : '')).sort(); }
  contents() { return Object.fromEntries([...this.files.values()].filter((f) => !f.folder).map((f) => [f.path, fromUtf8(f.data)] as const).sort(([a], [b]) => (a < b ? -1 : 1))); }

  /** A file in "Work" is in "Work", even if someone asked for "work". */
  private real(path: string): string { const d = dir(path); return d ? `${this.get(d)?.path ?? d}/${path.slice(d.length + 1)}` : path; }

  /* What a person does. */
  set(path: string, text: string | Bytes, mtime = clock.now) {
    this.folder(dir(path));
    this.files.set(key(path), { path: this.get(path)?.path ?? this.real(path), folder: false, data: typeof text === 'string' ? utf8(text) : text, mtime });
  }
  folder(path: string) {
    if (!path || this.get(path)) return;
    this.folder(dir(path));
    this.files.set(key(path), { path: this.real(path), folder: true, data: new Uint8Array(0), mtime: 0 });
  }
  delete(path: string) { for (const k of [...this.files.keys()]) if (k === key(path) || k.startsWith(`${key(path)}/`)) this.files.delete(k); }
  moveTo(from: string, wanted: string) {
    const to = this.real(wanted);
    const moved = [...this.files.entries()].filter(([k]) => k === key(from) || k.startsWith(`${key(from)}/`));
    for (const [k] of moved) this.files.delete(k);
    for (const [, f] of moved) { const path = to + f.path.slice(from.length); this.files.set(key(path), { ...f, path }); }
  }

  /* What the plugin does. */
  async list(): Promise<Stat[]> { this.before('list', ''); return [...this.files.values()].map((f) => ({ path: f.path, folder: f.folder, mtime: f.mtime, size: f.data.length })); }
  async stat(path: string) { const f = this.get(path); return f ? { path: f.path, folder: f.folder, mtime: f.mtime, size: f.data.length } : null; }
  async read(path: string) { this.before('read', path); const f = this.get(path); if (!f || f.folder) throw new ChangedError(path); return f.data.slice(); }
  async write(path: string, data: Bytes, expected: Bytes | null, times: { mtime: number }) {
    this.before('write', path);
    const f = this.get(path);
    if (expected ? !f || f.folder || fromUtf8(f.data) !== fromUtf8(expected) : f) throw new ChangedError(path);
    if (dir(path) && !this.get(dir(path))?.folder) throw new Error(`No folder for ${path}`);
    if (this.crash) { this.crash = false; this.files.set(key(path), { path: f?.path ?? this.real(path), folder: false, data: data.slice(0, data.length >> 1), mtime: clock.now }); throw new Crash(); }
    this.files.set(key(path), { path: f?.path ?? this.real(path), folder: false, data: data.slice(), mtime: times.mtime });
  }
  async mkdir(path: string) { this.before('mkdir', path); if (this.get(path)) throw new ChangedError(path); if (dir(path) && !this.get(dir(path))?.folder) throw new Error(`No folder for ${path}`); this.files.set(key(path), { path: this.real(path), folder: true, data: new Uint8Array(0), mtime: 0 }); }
  async rename(from: string, to: string) {
    this.before('rename', from);
    if (!this.get(from)) throw new ChangedError(from);
    if (key(from) !== key(to) && this.get(to)) throw new ChangedError(to);
    if (dir(to) && !this.get(dir(to))?.folder) throw new Error(`No folder for ${to}`);
    if (key(to).startsWith(`${key(from)}/`)) throw new Error('A folder cannot move into itself');
    this.moveTo(from, to);
  }
  async remove(path: string, expected: Bytes) { this.before('remove', path); if (this.text(path) !== fromUtf8(expected)) throw new ChangedError(path); this.files.delete(key(path)); }
  async rmdir(path: string) { if ([...this.files.keys()].some((k) => k.startsWith(`${key(path)}/`))) throw new Error('Not empty'); this.files.delete(key(path)); }
  async keep(path: string, data: Bytes) { this.before('keep', path); this.recovered.push({ path, text: fromUtf8(data) }); }
}
/** The app was closed at this moment. */
export class Crash extends Error {}

/** Survives a restart, like the real one. Everything is copied, so nothing is shared by accident. */
export class MemoryStore implements Store {
  private cursor = 0;
  private readonly remotes = new Map<string, Remote>();
  private readonly bases = new Map<string, Base>();
  private readonly texts = new Map<string, Sealed>();
  async load() { return structuredClone({ cursor: this.cursor, remotes: [...this.remotes.values()], bases: [...this.bases.values()] }); }
  async commit(change: StateChange) {
    const c = structuredClone(change);
    if (c.cursor !== undefined) this.cursor = c.cursor;
    for (const r of c.remotes ?? []) this.remotes.set(r.id, r);
    for (const id of c.goneRemotes ?? []) { this.remotes.delete(id); this.texts.delete(id); }
    for (const b of c.bases ?? []) this.bases.set(b.id, b);
    for (const id of c.goneBases ?? []) this.bases.delete(id);
    for (const s of c.sealed ?? []) this.texts.set(s.id, s);
  }
  async sealed(id: string) { return structuredClone(this.texts.get(id)); }
  async clear() { this.cursor = 0; this.remotes.clear(); this.bases.clear(); this.texts.clear(); }
}

export class FakeCloud {
  readonly rows = new Map<string, ItemRow>();
  readonly blobs = new Map<number, Map<number, Bytes>>();
  /** Set for a server with R2. */
  pieceBytes = 0;
  rev = 0;
  /** 'before': the request never arrives. 'after': it is carried out, but the answer is lost. */
  fail: () => 'before' | 'after' | null = () => null;
  private put(row: Omit<ItemRow, 'rev'>) { this.rows.set(row.id, { ...row, rev: ++this.rev }); return this.rev; }

  server(): Server {
    const reach = async <T>(work: () => T): Promise<T> => {
      await null;
      const how = this.fail();
      if (how === 'before') throw new ServerError(0, 'offline');
      const result = structuredClone(work());
      if (how === 'after') throw new ServerError(0, 'offline');
      return result;
    };
    return {
      changes: (since) => reach(() => {
        const rows = [...this.rows.values()].filter((r) => r.rev > since).sort((a, b) => a.rev - b.rev);
        const items = rows.slice(0, 25);
        return { items, cursor: items.at(-1)?.rev ?? since, more: rows.length > items.length };
      }),
      save: (ops: ItemOp[]) => reach((): ItemResult[] => {
        if (ops.length > 40) throw new ServerError(400, 'Invalid batch');
        return ops.map((op) => {
          if (op.blob !== null && !(op.blob > 0)) throw new ServerError(400, 'Invalid item');
          const cur = this.rows.get(op.id);
          if (op.base === 0 ? cur : !cur || cur.rev !== op.base || cur.deleted) return { id: op.id, ok: false, current: cur ?? null };
          // Like the real one, an update does not change the number of the stored file.
          return { id: op.id, ok: true, rev: this.put({ id: op.id, data: op.data, trashedAt: op.trashedAt, blob: cur ? cur.blob : op.blob, deleted: false }) };
        });
      }),
      createBlob: () => reach(() => { const blob = this.blobs.size + 1; this.blobs.set(blob, new Map()); return { blob, ...(this.pieceBytes ? { pieceBytes: this.pieceBytes } : {}) }; }),
      putChunk: (blob, i, data) => reach(() => { this.blobs.get(blob)!.set(i, data.slice()); }),
      completeBlob: () => reach(() => {}),
      getChunk: (blob, i) => reach(() => { const c = this.blobs.get(blob)?.get(i); if (!c) throw new ServerError(404, 'Attachment not found'); return c; }),
    };
  }
  /** What Flint's own code makes of the server: every path with its text, plus everything in the Trash. */
  async website(vaultKey: CryptoKey) {
    const items = new Map<string, Item>();
    const trash: string[] = [];
    const { download } = await import('../../obsidian-plugin/src/engine/files');
    const calm = this.fail;
    this.fail = () => null;
    const contents: Record<string, string> = {};
    const textOf = async (item: Item): Promise<string> => (item.kind === 'note' ? item.body : item.kind === 'file' ? fromUtf8(await download(this.server(), item as never)) : '');
    for (const row of this.rows.values()) {
      if (row.deleted || row.id === 'config') continue;
      const item = { ...(await decryptItem<Item>(vaultKey, row.id, row.data)), id: row.id, rev: row.rev, trashedAt: row.trashedAt } as Item;
      if (row.trashedAt === null) items.set(row.id, item); else trash.push(await textOf(item).catch(() => 'damaged'));
    }
    const index = new VaultIndex(items);
    for (const e of [...index.notes, ...index.files]) contents[index.path(e.id) + (e.kind === 'note' ? '.md' : '')] = await textOf(e);
    this.fail = calm;
    const paths = [...index.folders.map((f) => `${index.path(f.id)}/`), ...Object.keys(contents)].sort();
    return { paths, contents: Object.fromEntries(Object.entries(contents).sort(([a], [b]) => (a < b ? -1 : 1))), trash, count: items.size };
  }
}

export class Device {
  readonly disk = new MemoryDisk();
  readonly store = new MemoryStore();
  engine!: Engine;
  constructor(readonly name: string, private readonly server: Server, private readonly vaultKey: CryptoKey, private readonly more: Partial<EngineOptions> = {}) { this.start(); }
  /** Closing the app and opening it again. */
  start() { this.engine = new Engine({ disk: this.disk, server: this.server, store: this.store, key: this.vaultKey, now: () => clock.now, settle: 0, fileInterval: 0, keepInterval: 0, ...this.more }); }
  async sync(remove: boolean | null = true) {
    await this.engine.sync();
    for (let i = 0; this.engine.question && remove !== null && i < 5; i++) { await this.engine.answer(remove); await this.engine.sync(); }
  }
}
